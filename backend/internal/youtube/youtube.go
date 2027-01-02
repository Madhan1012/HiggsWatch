// Package youtube resolves official YouTube playlist episodes without API keys,
// yt-dlp, or external binaries. Primary source is ytInitialData embedded in the
// playlist page HTML; fallback is YouTube's official keyless Atom feed.
package youtube

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"time"
)

const (
	defaultBaseURL = "https://www.youtube.com"
	maxBodyBytes   = 4 << 20 // 4 MiB hard cap per HTML response (spec Phase 2)
	maxFeedBytes   = 1 << 20
	userAgent      = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

var (
	videoIDRe    = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
	playlistIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{12,64}$`)
	clipRe       = regexp.MustCompile(`(?i)\b(PV|Trailer|Teaser|Preview|OP|ED|Opening|Ending|Recap|CM|Promo)\b`)
)

// Episode is one resolved playlist entry mapped to an episode number.
type Episode struct {
	EpisodeNum  int
	VideoID     string
	Title       string
	DurationSec *int
	// SeasonNum/SeasonEpNum come from an explicit S#E# tag in the title (0 if none).
	SeasonNum   int
	SeasonEpNum int
	// OverallNum is the absolute "Episode N" number when present (0 if none).
	OverallNum int
}

// PlaylistResult is the outcome of resolving a playlist.
type PlaylistResult struct {
	PlaylistID string
	Channel    string
	Episodes   []Episode
}

// Options customizes a Client (used by tests to point at httptest servers).
type Options struct {
	HTTPClient      *http.Client
	BaseURL         string
	CatalogPace     time.Duration
	CatalogMaxPages int
	DisablePacing   bool
}

// Client fetches playlist pages with a bounded HTTP client.
type Client struct {
	http            *http.Client
	base            string
	catalogPace     time.Duration
	catalogMaxPages int
}

// NewClient constructs a Client with a 12s timeout by default.
func NewClient(opts Options) *Client {
	h := opts.HTTPClient
	if h == nil {
		h = &http.Client{Timeout: 12 * time.Second}
	}
	base := strings.TrimRight(opts.BaseURL, "/")
	if base == "" {
		base = defaultBaseURL
	}
	pace := opts.CatalogPace
	if pace == 0 && !opts.DisablePacing {
		pace = defaultCatalogPace
	}
	maxPages := opts.CatalogMaxPages
	if maxPages <= 0 {
		maxPages = defaultCatalogMaxPages
	}
	return &Client{http: h, base: base, catalogPace: pace, catalogMaxPages: maxPages}
}

func validVideoID(s string) bool    { return videoIDRe.MatchString(s) }
func validPlaylistID(s string) bool { return playlistIDRe.MatchString(s) }

// ParsePlaylistID accepts playlist/watch URLs (incl. m.youtube.com), raw IDs.
func ParsePlaylistID(input string) (string, error) {
	s := strings.TrimSpace(input)
	if s == "" {
		return "", fmt.Errorf("empty playlist URL or ID")
	}
	if validPlaylistID(s) {
		return s, nil
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("invalid playlist URL %q", input)
	}
	if lst := u.Query().Get("list"); lst != "" {
		if !validPlaylistID(lst) {
			return "", fmt.Errorf("invalid playlist ID %q", lst)
		}
		return lst, nil
	}
	return "", fmt.Errorf("no list= parameter in URL %q", input)
}

// ParseVideoID accepts watch/youtu.be/shorts URLs or a raw 11-char ID.
func ParseVideoID(input string) (string, error) {
	s := strings.TrimSpace(input)
	if s == "" {
		return "", fmt.Errorf("empty video URL or ID")
	}
	if validVideoID(s) {
		return s, nil
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("invalid video URL %q", input)
	}
	switch {
	case u.Query().Get("v") != "":
		v := u.Query().Get("v")
		if !validVideoID(v) {
			return "", fmt.Errorf("invalid video ID %q", v)
		}
		return v, nil
	case strings.Contains(strings.ToLower(u.Host), "youtu.be"):
		v := strings.Trim(strings.TrimPrefix(u.Path, "/"), "/")
		if !validVideoID(v) {
			return "", fmt.Errorf("invalid video ID %q", v)
		}
		return v, nil
	case strings.HasPrefix(u.Path, "/shorts/"):
		v := strings.Trim(strings.TrimPrefix(u.Path, "/shorts/"), "/")
		if !validVideoID(v) {
			return "", fmt.Errorf("invalid video ID %q", v)
		}
		return v, nil
	}
	return "", fmt.Errorf("no video ID in URL %q", input)
}

func (c *Client) fetch(ctx context.Context, url string, limit int64, consent bool) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	if consent {
		req.Header.Set("Cookie", "CONSENT=YES+cb; SOCS=CAI")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, fmt.Errorf("youtube fetch %s: HTTP %d", url, resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, limit))
}

// ResolvePlaylist fetches a playlist by ID, trying ytInitialData then Atom RSS.
func (c *Client) ResolvePlaylist(ctx context.Context, playlistID string) (PlaylistResult, error) {
	if !validPlaylistID(playlistID) {
		return PlaylistResult{}, fmt.Errorf("invalid playlist ID %q", playlistID)
	}
	pageURL := c.base + "/playlist?list=" + url.QueryEscape(playlistID)
	if body, err := c.fetch(ctx, pageURL, maxBodyBytes, true); err == nil {
		r, perr := ParseYtInitialData(body)
		if perr == nil && len(r.Episodes) > 0 {
			r.PlaylistID = playlistID
			return r, nil
		}
	}
	// Atom RSS fallback (official, keyless; up to 15 entries).
	feedURL := c.base + "/feeds/videos.xml?playlist_id=" + url.QueryEscape(playlistID)
	body, err := c.fetch(ctx, feedURL, maxFeedBytes, false)
	if err != nil {
		return PlaylistResult{}, fmt.Errorf("playlist resolve failed (ytInitialData and Atom RSS): %w", err)
	}
	r, err := ParseAtomFeed(body)
	if err != nil {
		return PlaylistResult{}, err
	}
	r.PlaylistID = playlistID
	return r, nil
}

// --- ytInitialData parsing -------------------------------------------------

type rawVideo struct {
	VideoID       string
	Title         string
	DurationSec   *int
	Channel       string
	IsShorts      bool `json:"-"`
	order         int
	episodeNum    int
	hasEpisodeNum bool
	seasonNum     int
	seasonEpNum   int
}

// ExtractYtInitialJSON returns the balanced JSON object after ytInitialData =.
func ExtractYtInitialJSON(html []byte) ([]byte, error) {
	return extractBalancedJSON(html, []byte("var ytInitialData ="), []byte("ytInitialData ="))
}

func extractBalancedJSON(html []byte, markers ...[]byte) ([]byte, error) {
	idx := -1
	for _, m := range markers {
		if pos := bytes.Index(html, m); pos >= 0 {
			idx = pos
			break
		}
	}
	if idx < 0 {
		return nil, fmt.Errorf("%s not found", string(markers[0]))
	}
	start := bytes.IndexByte(html[idx:], '{')
	if start < 0 {
		return nil, fmt.Errorf("JSON object not found")
	}
	start += idx
	depth := 0
	inStr := false
	esc := false
	for i := start; i < len(html); i++ {
		ch := html[i]
		if inStr {
			if esc {
				esc = false
			} else if ch == '\\' {
				esc = true
			} else if ch == '"' {
				inStr = false
			}
			continue
		}
		switch ch {
		case '"':
			inStr = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return html[start : i+1], nil
			}
		}
	}
	return nil, fmt.Errorf("unterminated JSON object")
}

func runsText(v any) string {
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	if s, ok := m["simpleText"].(string); ok {
		return s
	}
	var b strings.Builder
	if runs, ok := m["runs"].([]any); ok {
		for _, r := range runs {
			if rm, ok := r.(map[string]any); ok {
				if t, ok := rm["text"].(string); ok {
					b.WriteString(t)
				}
			}
		}
	}
	return b.String()
}

// walkPanelVideos extracts primaryPlaylistPanelVideoRenderer entries found in
// watch-page playlist panels (alternate renderer layout).
func walkPanelVideos(node any, out *[]rawVideo) {
	switch n := node.(type) {
	case map[string]any:
		for key, val := range n {
			if key == "primaryPlaylistPanelVideoRenderer" {
				m := asMap(val)
				vid, _ := m["videoId"].(string)
				title := runsText(m["title"])
				if validVideoID(vid) && strings.TrimSpace(title) != "" {
					rv := rawVideo{VideoID: vid, Title: strings.TrimSpace(title), order: len(*out)}
					if lt := contentString(asMap(m["lengthText"])); lt != "" {
						if d := parseDurationBadge(lt); d != nil {
							rv.DurationSec = d
						}
					}
					if rv.DurationSec == nil {
						rv.DurationSec = findDurationBadge(m)
					}
					*out = append(*out, rv)
				}
				continue
			}
			walkPanelVideos(val, out)
		}
	case []any:
		for _, v := range n {
			walkPanelVideos(v, out)
		}
	}
}

func walkPlaylistVideos(node any, out *[]rawVideo) {
	switch n := node.(type) {
	case map[string]any:
		for key, val := range n {
			if key == "playlistPanelVideoRenderer" {
				walkPanelVideos(val, out)
				continue
			}
			if key == "playlistVideoListRenderer" {
				if rm, ok := val.(map[string]any); ok {
					if contents, ok := rm["contents"].([]any); ok {
						for _, item := range contents {
							im, ok := item.(map[string]any)
							if !ok {
								continue
							}
							rend, ok := im["playlistVideoRenderer"].(map[string]any)
							if !ok {
								continue
							}
							rv := rawVideo{order: len(*out)}
							if s, ok := rend["videoId"].(string); ok {
								rv.VideoID = s
							}
							rv.Title = runsText(rend["title"])
							if ls, ok := rend["lengthSeconds"]; ok {
								var secs int64
								switch v := ls.(type) {
								case float64:
									secs = int64(v)
								case string:
									secs, _ = strconv.ParseInt(v, 10, 64)
								}
								if secs > 0 {
									iv := int(secs)
									rv.DurationSec = &iv
								}
							}
							if bl, ok := rend["shortBylineText"]; ok {
								rv.Channel = runsText(bl)
							}
							if _, isShort := im["reelWatchEndpoint"]; isShort {
								rv.IsShorts = true
							}
							if _, isShort := rend["reelWatchEndpoint"]; isShort {
								rv.IsShorts = true
							}
							for k := range rend {
								if strings.Contains(k, "reel") {
									rv.IsShorts = true
								}
							}
							*out = append(*out, rv)
						}
					}
				}
				continue
			}
			walkPlaylistVideos(val, out)
		}
	case []any:
		for _, v := range n {
			walkPlaylistVideos(v, out)
		}
	}
}

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func contentString(v any) string {
	m := asMap(v)
	if m == nil {
		return ""
	}
	if s, ok := m["content"].(string); ok {
		return s
	}
	return runsText(m)
}

func parseDurationBadge(s string) *int {
	parts := strings.Split(strings.TrimSpace(s), ":")
	if len(parts) < 2 || len(parts) > 3 {
		return nil
	}
	total := 0
	for _, part := range parts {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return nil
		}
		if part == parts[len(parts)-1] && n >= 60 {
			return nil
		}
		total = total*60 + n
	}
	if total <= 0 {
		return nil
	}
	return &total
}

func findDurationBadge(node any) *int {
	switch n := node.(type) {
	case map[string]any:
		for key, val := range n {
			if key == "thumbnailBadgeViewModel" {
				if txt := contentString(asMap(val)["text"]); txt != "" {
					if d := parseDurationBadge(txt); d != nil {
						return d
					}
				}
				if m := asMap(val); m != nil {
					if s, ok := m["text"].(string); ok {
						if d := parseDurationBadge(s); d != nil {
							return d
						}
					}
				}
			}
			if d := findDurationBadge(val); d != nil {
				return d
			}
		}
	case []any:
		for _, v := range n {
			if d := findDurationBadge(v); d != nil {
				return d
			}
		}
	}
	return nil
}

func findChannelLabel(node any) string {
	switch n := node.(type) {
	case map[string]any:
		if s, ok := n["a11yLabel"].(string); ok && strings.HasPrefix(s, "Go to channel ") {
			return strings.TrimSpace(strings.TrimPrefix(s, "Go to channel "))
		}
		for _, v := range n {
			if c := findChannelLabel(v); c != "" {
				return c
			}
		}
	case []any:
		for _, v := range n {
			if c := findChannelLabel(v); c != "" {
				return c
			}
		}
	}
	return ""
}

func lockupToRaw(lv map[string]any, order int) (rawVideo, bool) {
	if lv == nil {
		return rawVideo{}, false
	}
	if ct, _ := lv["contentType"].(string); ct != "" && !strings.Contains(ct, "VIDEO") {
		return rawVideo{}, false
	}
	videoID, _ := lv["contentId"].(string)
	if !validVideoID(videoID) {
		return rawVideo{}, false
	}
	meta := asMap(lv["metadata"])
	lockupMeta := asMap(meta["lockupMetadataViewModel"])
	title := contentString(asMap(lockupMeta["title"]))
	if strings.TrimSpace(title) == "" {
		return rawVideo{}, false
	}
	rv := rawVideo{VideoID: videoID, Title: strings.TrimSpace(title), order: order}
	// Channel: first metadata row text, else avatar a11y label.
	if rows, ok := asMap(asMap(meta["metadata"])["contentMetadataViewModel"])["metadataRows"].([]any); ok {
		for _, row := range rows {
			parts, _ := asMap(row)["metadataParts"].([]any)
			for _, part := range parts {
				if txt := contentString(asMap(asMap(part)["text"])); txt != "" {
					rv.Channel = txt
					break
				}
			}
			if rv.Channel != "" {
				break
			}
		}
	}
	if rv.Channel == "" {
		rv.Channel = findChannelLabel(lv)
	}
	rv.DurationSec = findDurationBadge(lv)
	return rv, true
}

// walkLockupVideos extracts lockupViewModel videos. When scoped is true, only
// lockups inside itemSectionRenderer contents are collected (playlist body);
// otherwise any lockupViewModel in the tree is collected as a fallback.
func walkLockupVideos(node any, out *[]rawVideo, scoped bool) {
	switch n := node.(type) {
	case map[string]any:
		for key, val := range n {
			if key == "itemSectionRenderer" && scoped {
				if contents, ok := asMap(val)["contents"].([]any); ok {
					for _, item := range contents {
						if lv := asMap(asMap(item)["lockupViewModel"]); lv != nil {
							if rv, ok := lockupToRaw(lv, len(*out)); ok {
								*out = append(*out, rv)
							}
						}
					}
				}
				continue
			}
			if key == "lockupViewModel" && !scoped {
				if rv, ok := lockupToRaw(asMap(val), len(*out)); ok {
					*out = append(*out, rv)
				}
				continue
			}
			walkLockupVideos(val, out, scoped)
		}
	case []any:
		for _, v := range n {
			walkLockupVideos(v, out, scoped)
		}
	}
}

// ParseYtInitialData extracts and maps episodes from a playlist page body.
func ParseYtInitialData(body []byte) (PlaylistResult, error) {
	js, err := ExtractYtInitialJSON(body)
	if err != nil {
		return PlaylistResult{}, err
	}
	var root any
	if err := json.Unmarshal(js, &root); err != nil {
		return PlaylistResult{}, fmt.Errorf("ytInitialData JSON: %w", err)
	}
	var raws []rawVideo
	walkPlaylistVideos(root, &raws)
	if len(raws) == 0 {
		// YouTube's current playlist layout: itemSectionRenderer -> lockupViewModel.
		walkLockupVideos(root, &raws, true)
	}
	if len(raws) == 0 {
		walkLockupVideos(root, &raws, false)
	}
	result := PlaylistResult{Episodes: MapEpisodes(rawsToInternal(raws)), Channel: firstChannel(raws)}
	// The generic ytInitialData tree is large; return free heap pages to the OS
	// so live RSS stays within the 20-40 MB budget after a sync.
	root = nil
	debug.FreeOSMemory()
	return result, nil
}

type internalVideo struct {
	VideoID       string
	Title         string
	DurationSec   *int
	Channel       string
	IsShorts      bool
	order         int
	episodeNum    int
	hasEpisodeNum bool
	seasonNum     int
	seasonEpNum   int
	overallNum    int
}

func rawsToInternal(in []rawVideo) []internalVideo {
	out := make([]internalVideo, 0, len(in))
	for _, r := range in {
		out = append(out, internalVideo{VideoID: r.VideoID, Title: r.Title, DurationSec: r.DurationSec, Channel: r.Channel, IsShorts: r.IsShorts, order: r.order})
	}
	return out
}

func firstChannel(in []rawVideo) string {
	for _, r := range in {
		if strings.TrimSpace(r.Channel) != "" {
			return strings.TrimSpace(r.Channel)
		}
	}
	return ""
}

// MapEpisodes assigns episode numbers: explicit numbers win; sequential order otherwise.
func MapEpisodes(in []internalVideo) []Episode {
	var kept []internalVideo
	anyNumbered := false
	for _, v := range in {
		if !validVideoID(v.VideoID) || v.IsShorts {
			continue
		}
		title := strings.TrimSpace(v.Title)
		if title == "[Private video]" || title == "[Deleted video]" || title == "" {
			continue
		}
		v.Title = title
		if season, ep, ok := ExtractSeasonTag(title); ok {
			v.seasonNum, v.seasonEpNum = season, ep
		}
		if n, ok := ExtractEpisodeNum(title); ok {
			v.episodeNum, v.hasEpisodeNum, v.overallNum, anyNumbered = n, true, n, true
		}
		kept = append(kept, v)
	}
	var final []internalVideo
	if anyNumbered {
		for _, v := range kept {
			if !v.hasEpisodeNum {
				continue // unnumbered clips (PV/OP/extras) dropped when numbered exist
			}
			if IsNonEpisodeClip(v.Title) && !v.hasEpisodeNum {
				continue
			}
			final = append(final, v)
		}
	} else {
		for _, v := range kept {
			if IsNonEpisodeClip(v.Title) {
				continue
			}
			final = append(final, v)
		}
		if len(final) == 0 {
			final = kept // last resort: sequential order for everything playable
		}
	}
	seen := map[int]bool{}
	var eps []Episode
	for i, v := range final {
		num := v.episodeNum
		if !v.hasEpisodeNum {
			num = i + 1
		}
		if num <= 0 || seen[num] {
			continue
		}
		seen[num] = true
		eps = append(eps, Episode{EpisodeNum: num, VideoID: v.VideoID, Title: v.Title, DurationSec: v.DurationSec, SeasonNum: v.seasonNum, SeasonEpNum: v.seasonEpNum, OverallNum: v.overallNum})
	}
	// Stable sort by episode number.
	for i := 1; i < len(eps); i++ {
		for j := i; j > 0 && eps[j].EpisodeNum < eps[j-1].EpisodeNum; j-- {
			eps[j], eps[j-1] = eps[j-1], eps[j]
		}
	}
	return eps
}

// IsNonEpisodeClip reports PV/Trailer/OP-style titles.
func IsNonEpisodeClip(title string) bool { return clipRe.MatchString(title) }

// --- Atom RSS fallback -----------------------------------------------------

type atomFeed struct {
	XMLName xml.Name `xml:"feed"`
	Entries []struct {
		ID      string `xml:"id"`
		VideoID string `xml:"videoId"`
		Title   string `xml:"title"`
		Author  struct {
			Name string `xml:"name"`
		} `xml:"author"`
	} `xml:"entry"`
}

// ParseAtomFeed parses YouTube's official keyless playlist Atom feed.
func ParseAtomFeed(body []byte) (PlaylistResult, error) {
	var feed atomFeed
	if err := xml.Unmarshal(body, &feed); err != nil {
		return PlaylistResult{}, fmt.Errorf("atom feed: %w", err)
	}
	var raws []rawVideo
	channel := ""
	for i, e := range feed.Entries {
		vid := strings.TrimSpace(e.VideoID)
		if !validVideoID(vid) {
			vid = strings.TrimPrefix(strings.TrimSpace(e.ID), "yt:video:")
		}
		if !validVideoID(vid) {
			parsed, err := ParseVideoID(strings.TrimSpace(e.ID))
			if err != nil {
				continue
			}
			vid = parsed
		}
		if channel == "" {
			channel = strings.TrimSpace(e.Author.Name)
		}
		raws = append(raws, rawVideo{VideoID: vid, Title: strings.TrimSpace(e.Title), Channel: channel, order: i})
	}
	return PlaylistResult{Channel: channel, Episodes: MapEpisodes(rawsToInternal(raws))}, nil
}

// --- Episode number extraction ---------------------------------------------

var (
	reSeasonEpisode = regexp.MustCompile(`(?i)\bS(?:eason)?\s*\d{1,2}\s*E(\d{1,4})\b`)
	reEpisodeWord   = regexp.MustCompile(`(?i)\b(?:episode|ep\.?)\s*\.?\s*#?\s*(\d{1,4})\b`)
	reHash          = regexp.MustCompile(`#(\d{1,4})\b`)
	reBracket       = regexp.MustCompile(`\[\s*(\d{1,4})\s*\]`)
	reDashNum       = regexp.MustCompile(`\s-\s(\d{1,4})\b`)
	reTrailingNum   = regexp.MustCompile(`(\d{1,4})\s*(?:\[|\()]?\s*$`)
	reExplicitE     = regexp.MustCompile(`(?i)(?:^|[\s\-\[])E(\d{1,4})\b`)
)

func plausibleEpisode(n int, token string) (int, bool) {
	if n <= 0 {
		return 0, false
	}
	// Reject years and common resolutions masquerading as episode numbers.
	switch n {
	case 480, 720, 1080, 2160, 4320:
		return 0, false
	}
	if len(token) == 4 && (strings.HasPrefix(token, "19") || strings.HasPrefix(token, "20")) && n >= 1900 && n <= 2100 {
		return 0, false
	}
	return n, true
}

// ExtractEpisodeNum extracts an episode number from a Muse/Ani-One style title.
func ExtractEpisodeNum(title string) (int, bool) {
	// Reject pure resolution/year tokens early for the loose patterns, but
	// strong patterns (Episode N / S2E03) may still legitimately match.
	patterns := []*regexp.Regexp{reEpisodeWord, reSeasonEpisode, reHash, reBracket, reDashNum, reExplicitE, reTrailingNum}
	for idx, re := range patterns {
		m := re.FindStringSubmatch(title)
		if m == nil {
			continue
		}
		n, err := strconv.Atoi(m[1])
		if err != nil {
			continue
		}
		// For loose patterns, skip if the captured token is part of "1080p" etc.
		if idx >= 2 {
			loc := re.FindStringSubmatchIndex(title)
			if loc != nil && loc[3] < len(title) && (title[loc[3]] == 'p' || title[loc[3]] == 'P') {
				continue
			}
		}
		if v, ok := plausibleEpisode(n, m[1]); ok {
			return v, true
		}
	}
	return 0, false
}

var reSeasonTag = regexp.MustCompile(`(?i)\bS(\d{1,2})E(\d{1,4})\b`)

// ExtractSeasonTag returns the explicit S#E# season/episode from a title.
func ExtractSeasonTag(title string) (season int, episode int, ok bool) {
	m := reSeasonTag.FindStringSubmatch(title)
	if m == nil {
		return 0, 0, false
	}
	season, err1 := strconv.Atoi(m[1])
	episode, err2 := strconv.Atoi(m[2])
	if err1 != nil || err2 != nil || season <= 0 || episode <= 0 {
		return 0, 0, false
	}
	return season, episode, true
}
