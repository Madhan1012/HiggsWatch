package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"higgswatch/internal/db"
	"higgswatch/internal/jellyfin"
	"higgswatch/internal/service"
)

func TestJellyfinProxyManifestRewriteAndRange(t *testing.T) {
	const secretKey = "SUPER_SECRET_JF_KEY_999"

	var gotRange string
	var gotAuth string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("X-Emby-Token")
		switch {
		case r.URL.Path == "/Videos/item123/master.m3u8":
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			w.Write([]byte("#EXTM3U\n" +
				`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a1",NAME="Japanese",URI="main.m3u8?api_key=` + secretKey + `&AudioStreamIndex=1"` + "\n" +
				"#EXT-X-STREAM-INF:BANDWIDTH=4000000\n" +
				"hls1/main.m3u8?MediaSourceId=item123&api_key=" + secretKey + "\n"))
		case r.URL.Path == "/Videos/item123/hls1/seg0.ts":
			w.Header().Set("Content-Type", "video/mp2t")
			w.Write([]byte("TSDATA"))
		case r.URL.Path == "/Audio/track42/stream":
			gotRange = r.Header.Get("Range")
			w.Header().Set("Content-Type", "audio/mpeg")
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Range", "bytes 0-3/10")
			w.WriteHeader(http.StatusPartialContent)
			w.Write([]byte("ABCD"))
		case r.URL.Path == "/Items/alb1/Images/Primary":
			w.Header().Set("Content-Type", "image/jpeg")
			w.Write([]byte("JPEGDATA"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)
	enabled := true
	urlStr := upstream.URL
	key := secretKey
	if _, err := svc.UpdateJellyfinConfig(service.JellyfinConfigPatch{
		Enabled:     &enabled,
		InternalURL: &urlStr,
		APIKey:      &key,
	}); err != nil {
		t.Fatalf("UpdateJellyfinConfig: %v", err)
	}
	zeroBr := 0
	if _, err := svc.UpdatePreferences(service.UpdatePreferencesInput{MusicDefaultBitrate: &zeroBr}); err != nil {
		t.Fatalf("UpdatePreferences: %v", err)
	}

	h := New(svc)
	mux := http.NewServeMux()
	h.Register(mux)

	// 1. Master HLS manifest must rewrite URIs to proxy and NEVER leak API key.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/video/item123/master.m3u8?subtitleStreamIndex=2", nil)
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("master.m3u8 status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if strings.Contains(body, secretKey) || strings.Contains(strings.ToLower(body), "api_key") {
		t.Fatalf("API key leaked in rewritten manifest:\n%s", body)
	}
	if !strings.Contains(body, "/api/v1/jellyfin/video/item123/hls/hls1/main.m3u8") {
		t.Fatalf("expected rewritten proxy path in manifest:\n%s", body)
	}
	if gotAuth != secretKey {
		t.Fatalf("expected server-side X-Emby-Token, got %q", gotAuth)
	}

	// 2. Path traversal must be rejected.
	recTrav := httptest.NewRecorder()
	mux.ServeHTTP(recTrav, httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/video/item123/hls/..%2F..%2FUsers", nil))
	if recTrav.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on path traversal, got %d", recTrav.Code)
	}

	// 3. Segment proxy returns 200 streaming bytes.
	recSeg := httptest.NewRecorder()
	mux.ServeHTTP(recSeg, httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/video/item123/hls/hls1/seg0.ts", nil))
	if recSeg.Code != http.StatusOK || recSeg.Body.String() != "TSDATA" {
		t.Fatalf("segment status=%d body=%q", recSeg.Code, recSeg.Body.String())
	}

	// 4. Audio proxy preserves Range header and 206 Partial Content.
	recAudio := httptest.NewRecorder()
	reqAudio := httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/audio/track42/stream", nil)
	reqAudio.Header.Set("Range", "bytes=0-3")
	mux.ServeHTTP(recAudio, reqAudio)
	if recAudio.Code != http.StatusPartialContent || gotRange != "bytes=0-3" || recAudio.Header().Get("Content-Range") != "bytes 0-3/10" {
		t.Fatalf("audio range status=%d gotRange=%q cr=%q", recAudio.Code, gotRange, recAudio.Header().Get("Content-Range"))
	}

	// 5. Music artwork proxy returns image with Cache-Control.
	recImg := httptest.NewRecorder()
	mux.ServeHTTP(recImg, httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/music/image/alb1", nil))
	if recImg.Code != http.StatusOK || recImg.Body.String() != "JPEGDATA" || !strings.Contains(recImg.Header().Get("Cache-Control"), "max-age=86400") {
		t.Fatalf("music image status=%d cc=%q", recImg.Code, recImg.Header().Get("Cache-Control"))
	}

	// 6. jellyfinBaseURL falls back to PublicURL when InternalURL is empty.
	if got := jellyfinBaseURL(jellyfin.Config{PublicURL: "https://example.ts.net:8096/"}); got != "https://example.ts.net:8096" {
		t.Fatalf("jellyfinBaseURL PublicURL fallback = %q", got)
	}
}

func TestJellyfinHLSMasterQualityParams(t *testing.T) {
	var captured []string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/Videos/item123/master.m3u8" {
			captured = append(captured, r.URL.RawQuery)
			w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
			w.Write([]byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=10000000,RESOLUTION=1920x1080\nhls1/main.m3u8\n"))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer upstream.Close()

	conn, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	defer conn.Close()
	svc := service.New(conn)
	enabled := true
	urlStr := upstream.URL
	key := "test-key"
	if _, err := svc.UpdateJellyfinConfig(service.JellyfinConfigPatch{
		Enabled:     &enabled,
		InternalURL: &urlStr,
		APIKey:      &key,
	}); err != nil {
		t.Fatalf("UpdateJellyfinConfig: %v", err)
	}

	h := New(svc)
	mux := http.NewServeMux()
	h.Register(mux)

	// 1. Default (original): must send high VideoBitrate/AudioBitrate and allow stream copy.
	rec1 := httptest.NewRecorder()
	mux.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/video/item123/master.m3u8", nil))
	if rec1.Code != http.StatusOK {
		t.Fatalf("default master status=%d", rec1.Code)
	}
	q1 := captured[len(captured)-1]
	if !strings.Contains(q1, "VideoBitrate=120000000") || !strings.Contains(q1, "AudioBitrate=384000") || !strings.Contains(q1, "AllowVideoStreamCopy=true") {
		t.Fatalf("expected high-bitrate original params, got: %s", q1)
	}

	// 2. 720p preset: must cap width/height/bitrate and disable video stream copy.
	rec2 := httptest.NewRecorder()
	mux.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/video/item123/master.m3u8?quality=720p", nil))
	if rec2.Code != http.StatusOK {
		t.Fatalf("720p master status=%d", rec2.Code)
	}
	q2 := captured[len(captured)-1]
	if !strings.Contains(q2, "VideoBitrate=4000000") || !strings.Contains(q2, "MaxWidth=1280") || !strings.Contains(q2, "MaxHeight=720") || !strings.Contains(q2, "AllowVideoStreamCopy=false") {
		t.Fatalf("expected 720p params, got: %s", q2)
	}
	if strings.Contains(q1, "PlaySessionId=hw-item123-720p") || !strings.Contains(q2, "PlaySessionId=hw-item123-720p") {
		t.Fatalf("expected distinct PlaySessionId per quality preset: q1=%s q2=%s", q1, q2)
	}

	// 3. Subtitle burn-in disables video stream copy even on original quality.
	rec3 := httptest.NewRecorder()
	mux.ServeHTTP(rec3, httptest.NewRequest(http.MethodGet, "/api/v1/jellyfin/video/item123/master.m3u8?quality=original&subtitleStreamIndex=3", nil))
	if rec3.Code != http.StatusOK {
		t.Fatalf("sub master status=%d", rec3.Code)
	}
	q3 := captured[len(captured)-1]
	if !strings.Contains(q3, "SubtitleMethod=Encode") || !strings.Contains(q3, "AllowVideoStreamCopy=false") || !strings.Contains(q3, "VideoBitrate=120000000") {
		t.Fatalf("expected subtitle burn-in with full bitrate, got: %s", q3)
	}
}
