package api

import (
	"bufio"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"higgswatch/internal/jellyfin"
	"higgswatch/internal/models"
)

const (
	maxManifestBytes = 2 << 20 // 2 MiB cap for HLS manifests
	maxImageBytes    = 4 << 20 // 4 MiB cap for proxied Music artwork

	defaultOriginalVideoBitrate = 120_000_000 // 120 Mbps ceiling so Jellyfin never downscales to 256kbps/234p
	defaultOriginalAudioBitrate = 384_000
)

// clearWriteDeadline disables the http.Server WriteTimeout for the current
// long-lived media stream response while preserving WriteTimeout globally for
// normal JSON API endpoints. Client disconnects still cancel r.Context().
func clearWriteDeadline(w http.ResponseWriter) {
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})
}

type hlsQualityPreset struct {
	key            string
	videoBitrate   int
	audioBitrate   int
	maxWidth       int
	maxHeight      int
	allowVideoCopy bool
}

func resolveHLSQualityPreset(raw string) hlsQualityPreset {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1080p":
		return hlsQualityPreset{
			key:            "1080p",
			videoBitrate:   12_000_000,
			audioBitrate:   320_000,
			maxWidth:       1920,
			maxHeight:      1080,
			allowVideoCopy: true,
		}
	case "720p":
		return hlsQualityPreset{
			key:            "720p",
			videoBitrate:   4_000_000,
			audioBitrate:   192_000,
			maxWidth:       1280,
			maxHeight:      720,
			allowVideoCopy: false,
		}
	case "480p":
		return hlsQualityPreset{
			key:            "480p",
			videoBitrate:   1_500_000,
			audioBitrate:   128_000,
			maxWidth:       854,
			maxHeight:      480,
			allowVideoCopy: false,
		}
	default:
		return hlsQualityPreset{
			key:            "original",
			videoBitrate:   defaultOriginalVideoBitrate,
			audioBitrate:   defaultOriginalAudioBitrate,
			allowVideoCopy: true,
		}
	}
}

// streamingHTTPClient has no overall Request Timeout so long HLS segments and
// audio streams never terminate mid-transfer, while bounding dial/header waits.
var streamingHTTPClient = &http.Client{
	Transport: &http.Transport{
		ResponseHeaderTimeout: 30 * time.Second,
		IdleConnTimeout:       60 * time.Second,
		MaxIdleConnsPerHost:   8,
	},
}

var uriAttrRe = regexp.MustCompile(`URI="([^"]+)"`)

func (h *Handler) requireJellyfinStreamConfig(w http.ResponseWriter) (jellyfin.Config, bool) {
	cfg := h.jellyCfg()
	if strings.TrimSpace(cfg.APIKey) == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Jellyfin API key not configured"})
		return jellyfin.Config{}, false
	}
	return cfg, true
}

func jellyfinBaseURL(cfg jellyfin.Config) string {
	if u := strings.TrimRight(strings.TrimSpace(cfg.InternalURL), "/"); u != "" {
		return u
	}
	if u := strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/"); u != "" {
		return u
	}
	return "http://127.0.0.1:8096"
}

func attachJellyfinAuth(req *http.Request, apiKey string) {
	req.Header.Set("Authorization", jellyfin.AuthHeader(apiKey))
	req.Header.Set("X-Emby-Token", apiKey)
	req.Header.Set("User-Agent", "HiggsWatch/2.0")
}

// sanitizeJellyfinSubpath rejects path traversal and control chars.
func sanitizeJellyfinSubpath(raw string) (string, bool) {
	if raw == "" || strings.Contains(raw, "\\") || strings.Contains(raw, "\x00") {
		return "", false
	}
	for _, seg := range strings.Split(raw, "/") {
		if seg == ".." {
			return "", false
		}
	}
	cleaned := strings.TrimPrefix(path.Clean("/"+raw), "/")
	if cleaned == "" || cleaned == "." || strings.HasPrefix(cleaned, "..") {
		return "", false
	}
	return cleaned, true
}

// stripAPIKeyParams removes any api_key / ApiKey query parameters so secrets
// are never forwarded to or accepted from browsers.
func stripAPIKeyParams(q url.Values) url.Values {
	out := url.Values{}
	for k, vals := range q {
		lk := strings.ToLower(k)
		if lk == "api_key" || lk == "apikey" || lk == "token" || lk == "x-emby-token" {
			continue
		}
		for _, v := range vals {
			out.Add(k, v)
		}
	}
	return out
}

// rewriteManifestURI converts a Jellyfin manifest URI (relative or absolute)
// into a safe local Go proxy path under /api/v1/jellyfin/video/{itemId}/hls/
// with all API key query parameters stripped.
func rewriteManifestURI(rawURI, itemID, baseDir string) string {
	trimmed := strings.TrimSpace(rawURI)
	if trimmed == "" {
		return trimmed
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return trimmed
	}
	p := u.Path
	// Strip /Videos/{itemId}/ prefix if Jellyfin emitted an absolute/root path.
	videosPrefix := "/Videos/" + itemID + "/"
	if idx := strings.Index(strings.ToLower(p), strings.ToLower(videosPrefix)); idx >= 0 {
		p = p[idx+len(videosPrefix):]
	} else if strings.HasPrefix(p, "/") {
		p = strings.TrimPrefix(p, "/")
	} else if baseDir != "" {
		p = path.Join(baseDir, p)
	}
	p = strings.TrimPrefix(path.Clean("/"+p), "/")
	q := stripAPIKeyParams(u.Query())
	proxyPath := "/api/v1/jellyfin/video/" + url.PathEscape(itemID) + "/hls/" + p
	if encoded := q.Encode(); encoded != "" {
		proxyPath += "?" + encoded
	}
	return proxyPath
}

// rewriteHLSManifest rewrites all segment/variant URIs in an M3U8 playlist
// to route through the authenticated Go proxy without leaking API keys.
func rewriteHLSManifest(body, itemID, baseDir string) string {
	var out strings.Builder
	out.Grow(len(body) + 256)
	scanner := bufio.NewScanner(strings.NewReader(body))
	buf := make([]byte, 0, 64*1024)
	scanner.Buffer(buf, 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			out.WriteString("\n")
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			if strings.Contains(trimmed, `URI="`) {
				line = uriAttrRe.ReplaceAllStringFunc(line, func(m string) string {
					sub := uriAttrRe.FindStringSubmatch(m)
					if len(sub) < 2 {
						return m
					}
					return fmt.Sprintf(`URI="%s"`, rewriteManifestURI(sub[1], itemID, baseDir))
				})
			}
			out.WriteString(line)
			out.WriteByte('\n')
			continue
		}
		out.WriteString(rewriteManifestURI(trimmed, itemID, baseDir))
		out.WriteByte('\n')
	}
	return out.String()
}

func (h *Handler) handleJellyfinVideoInfo(w http.ResponseWriter, r *http.Request) {
	itemID, err := models.ValidateJellyfinID(r.PathValue("itemId"))
	if err != nil || itemID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid itemId"})
		return
	}
	cfg, ok := h.requireJellyfinStreamConfig(w)
	if !ok {
		return
	}
	info, err := h.jellyClient().GetPlaybackInfo(r.Context(), cfg, itemID)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (h *Handler) handleJellyfinHLSMaster(w http.ResponseWriter, r *http.Request) {
	itemID, err := models.ValidateJellyfinID(r.PathValue("itemId"))
	if err != nil || itemID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid itemId"})
		return
	}
	cfg, ok := h.requireJellyfinStreamConfig(w)
	if !ok {
		return
	}

	preset := resolveHLSQualityPreset(r.URL.Query().Get("quality"))
	videoBitrate := preset.videoBitrate
	if raw := strings.TrimSpace(r.URL.Query().Get("videoBitrate")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 250_000 && n <= 200_000_000 {
			videoBitrate = n
		}
	}
	maxWidth := preset.maxWidth
	if raw := strings.TrimSpace(r.URL.Query().Get("maxWidth")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 320 && n <= 7680 {
			maxWidth = n
		}
	}
	maxHeight := preset.maxHeight
	if raw := strings.TrimSpace(r.URL.Query().Get("maxHeight")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 180 && n <= 4320 {
			maxHeight = n
		}
	}

	allowVideoCopy := preset.allowVideoCopy
	audioTag := "def"
	subTag := "off"

	q := url.Values{}
	mediaSourceID := strings.TrimSpace(r.URL.Query().Get("mediaSourceId"))
	if mediaSourceID != "" {
		if valid, err := models.ValidateJellyfinID(mediaSourceID); err == nil && valid != "" {
			q.Set("MediaSourceId", valid)
		}
	} else {
		q.Set("MediaSourceId", itemID)
	}
	q.Set("VideoCodec", "h264")
	q.Set("AudioCodec", "aac,mp3")
	q.Set("VideoBitrate", strconv.Itoa(videoBitrate))
	q.Set("AudioBitrate", strconv.Itoa(preset.audioBitrate))
	q.Set("MaxStreamingBitrate", strconv.Itoa(videoBitrate+preset.audioBitrate))
	if maxWidth > 0 {
		q.Set("MaxWidth", strconv.Itoa(maxWidth))
	}
	if maxHeight > 0 {
		q.Set("MaxHeight", strconv.Itoa(maxHeight))
	}
	q.Set("TranscodingMaxAudioChannels", "2")
	q.Set("SegmentContainer", "ts")
	q.Set("DeviceId", "higgswatch-web")

	if audioIdx := strings.TrimSpace(r.URL.Query().Get("audioStreamIndex")); audioIdx != "" {
		if n, err := strconv.Atoi(audioIdx); err == nil && n >= 0 {
			q.Set("AudioStreamIndex", strconv.Itoa(n))
			audioTag = strconv.Itoa(n)
		}
	}
	if subIdx := strings.TrimSpace(r.URL.Query().Get("subtitleStreamIndex")); subIdx != "" {
		if n, err := strconv.Atoi(subIdx); err == nil && n >= 0 {
			q.Set("SubtitleStreamIndex", strconv.Itoa(n))
			q.Set("SubtitleMethod", "Encode")
			// Burned-in subtitles require video transcode rather than stream copy.
			allowVideoCopy = false
			subTag = strconv.Itoa(n)
		}
	}
	q.Set("AllowVideoStreamCopy", strconv.FormatBool(allowVideoCopy))
	q.Set("AllowAudioStreamCopy", "true")
	q.Set("PlaySessionId", fmt.Sprintf("hw-%s-%s-a%s-s%s", itemID, preset.key, audioTag, subTag))

	upstreamURL := jellyfinBaseURL(cfg) + "/Videos/" + url.PathEscape(itemID) + "/master.m3u8?" + q.Encode()
	h.proxyHLSManifest(w, r, cfg, upstreamURL, itemID, "")
}

func (h *Handler) handleJellyfinHLSSubpath(w http.ResponseWriter, r *http.Request) {
	itemID, err := models.ValidateJellyfinID(r.PathValue("itemId"))
	if err != nil || itemID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid itemId"})
		return
	}
	subpath, valid := sanitizeJellyfinSubpath(r.PathValue("subpath"))
	if !valid {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid HLS path"})
		return
	}
	cfg, ok := h.requireJellyfinStreamConfig(w)
	if !ok {
		return
	}

	q := stripAPIKeyParams(r.URL.Query())
	upstreamURL := jellyfinBaseURL(cfg) + "/Videos/" + url.PathEscape(itemID) + "/" + subpath
	if encoded := q.Encode(); encoded != "" {
		upstreamURL += "?" + encoded
	}

	if strings.HasSuffix(strings.ToLower(subpath), ".m3u8") {
		baseDir := path.Dir(subpath)
		if baseDir == "." {
			baseDir = ""
		}
		h.proxyHLSManifest(w, r, cfg, upstreamURL, itemID, baseDir)
		return
	}

	// Stream binary segment (.ts / .m4s / etc.) directly with zero RAM buffering.
	// Clear server WriteTimeout so large/transcoded HLS segments never abort mid-transfer.
	clearWriteDeadline(w)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstreamURL, nil)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	attachJellyfinAuth(req, cfg.APIKey)
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}
	resp, err := streamingHTTPClient.Do(req)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "upstream segment error"})
		return
	}
	defer resp.Body.Close()

	copyStreamHeaders(w, resp)
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}

func (h *Handler) proxyHLSManifest(w http.ResponseWriter, r *http.Request, cfg jellyfin.Config, upstreamURL, itemID, baseDir string) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstreamURL, nil)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	attachJellyfinAuth(req, cfg.APIKey)
	resp, err := streamingHTTPClient.Do(req)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Jellyfin HLS unreachable"})
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 32<<10))
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": fmt.Sprintf("Jellyfin HLS HTTP %d", resp.StatusCode)})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxManifestBytes))
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "failed reading HLS manifest"})
		return
	}
	rewritten := rewriteHLSManifest(string(raw), itemID, baseDir)
	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, rewritten)
}

func (h *Handler) handleJellyfinAudioStream(w http.ResponseWriter, r *http.Request) {
	itemID, err := models.ValidateJellyfinID(r.PathValue("itemId"))
	if err != nil || itemID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid itemId"})
		return
	}
	cfg, ok := h.requireJellyfinStreamConfig(w)
	if !ok {
		return
	}

	bitrate := 192000
	if prefs, err := h.svc.GetPreferences(); err == nil {
		bitrate = prefs.MusicDefaultBitrate
	}
	if rawBr := strings.TrimSpace(r.URL.Query().Get("bitrate")); rawBr != "" {
		if n, err := strconv.Atoi(rawBr); err == nil && n >= 0 {
			bitrate = n
		}
	}

	var upstreamURL string
	if bitrate == 0 {
		// Original direct stream preserving full HTTP Range seeking.
		upstreamURL = jellyfinBaseURL(cfg) + "/Audio/" + url.PathEscape(itemID) + "/stream?Static=true"
	} else {
		q := url.Values{}
		if cfg.UserID != "" {
			q.Set("UserId", cfg.UserID)
		}
		q.Set("DeviceId", "higgswatch-music")
		q.Set("AudioCodec", "aac")
		q.Set("Container", "opus,webm|opus,mp3,aac,m4a|aac,m4b|aac,flac,webma,webm|webma,wav,ogg")
		q.Set("TranscodingContainer", "mp3")
		q.Set("TranscodingProtocol", "http")
		q.Set("MaxStreamingBitrate", strconv.Itoa(bitrate))
		upstreamURL = jellyfinBaseURL(cfg) + "/Audio/" + url.PathEscape(itemID) + "/universal?" + q.Encode()
	}

	// Clear server WriteTimeout so long-lived audio streams aren't killed after 30s.
	clearWriteDeadline(w)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstreamURL, nil)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	attachJellyfinAuth(req, cfg.APIKey)
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}
	resp, err := streamingHTTPClient.Do(req)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Jellyfin audio unreachable"})
		return
	}
	defer resp.Body.Close()

	copyStreamHeaders(w, resp)
	w.WriteHeader(resp.StatusCode)
	_, _ = io.Copy(w, resp.Body)
}

func (h *Handler) handleJellyfinMusicImage(w http.ResponseWriter, r *http.Request) {
	itemID, err := models.ValidateJellyfinID(r.PathValue("itemId"))
	if err != nil || itemID == "" {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	cfg, ok := h.requireJellyfinStreamConfig(w)
	if !ok {
		return
	}
	if h.isJellyfinKnownOffline() {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	upstreamURL := jellyfinBaseURL(cfg) + "/Items/" + url.PathEscape(itemID) + "/Images/Primary?maxWidth=500&quality=85"
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstreamURL, nil)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	attachJellyfinAuth(req, cfg.APIKey)
	resp, err := streamingHTTPClient.Do(req)
	if err != nil {
		h.reachability().markJellyfin(jellyfinBaseURL(cfg), false, err)
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
		w.WriteHeader(resp.StatusCode)
		return
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, io.LimitReader(resp.Body, maxImageBytes))
}

func copyStreamHeaders(w http.ResponseWriter, resp *http.Response) {
	for _, hdr := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Cache-Control"} {
		if v := resp.Header.Get(hdr); v != "" {
			w.Header().Set(hdr, v)
		}
	}
}
