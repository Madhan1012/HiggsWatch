package artwork

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func makePNGBytes(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	img.Set(0, 0, color.RGBA{R: 20, G: 20, B: 20, A: 255})
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func TestValidateURLAllowListAndForbiddenSources(t *testing.T) {
	// Approved hosts pass.
	okURLs := []string{
		"https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.png",
		"https://uploads.mangadex.org/covers/abc123/vol1.512.jpg",
		"https://image.tmdb.org/t/p/w780/poster.jpg",
		"https://assets.fanart.tv/fanart/tv/123/tvposter/poster.jpg",
	}
	for _, u := range okURLs {
		if _, err := ValidateURL(u, nil); err != nil {
			t.Errorf("expected allowed URL %s, got err: %v", u, err)
		}
	}

	// Non-allow-listed hosts rejected (including mzstatic.com & youtube.com).
	badHosts := []string{
		"https://is1-ssl.mzstatic.com/image/thumb/1200x1200bb.jpg",
		"https://i.ytimg.com/vi/abc/maxresdefault.jpg",
		"https://example.com/poster.jpg",
		"http://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.png",
	}
	for _, u := range badHosts {
		if _, err := ValidateURL(u, nil); err == nil {
			t.Errorf("expected rejection for %s", u)
		}
	}

	// MangaDex @home chapter image URLs rejected.
	if _, err := ValidateURL("https://uploads.mangadex.org/data/hash/page1.png", nil); !errors.Is(err, ErrForbiddenSource) {
		t.Errorf("expected ErrForbiddenSource for mangadex /data/, got %v", err)
	}
	if _, err := ValidateURL("https://uploads.mangadex.org/data-saver/hash/page1.jpg", nil); !errors.Is(err, ErrForbiddenSource) {
		t.Errorf("expected ErrForbiddenSource for mangadex /data-saver/, got %v", err)
	}

	// Forbidden thumb/still paths rejected.
	if _, err := ValidateURL("https://assets.fanart.tv/fanart/tv/123/tvthumb/thumb.jpg", nil); !errors.Is(err, ErrForbiddenSource) {
		t.Errorf("expected ErrForbiddenSource for tvthumb, got %v", err)
	}
	if _, err := ValidateURL("https://assets.fanart.tv/fanart/tv/123/seasonthumb/thumb.jpg", nil); !errors.Is(err, ErrForbiddenSource) {
		t.Errorf("expected ErrForbiddenSource for seasonthumb, got %v", err)
	}
	if !IsForbiddenFanartField("tvthumb") || !IsForbiddenFanartField("seasonthumb") {
		t.Errorf("expected tvthumb/seasonthumb to be marked forbidden")
	}
}

func TestValidateDimensionsRules(t *testing.T) {
	// Valid portrait cover (2:3, 400x600).
	if err := ValidateDimensions(400, 600, KindPortraitCover); err != nil {
		t.Errorf("expected valid portrait cover, got %v", err)
	}
	// Reject landscape 16:9 for portrait cover.
	if err := ValidateDimensions(1280, 720, KindPortraitCover); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("expected landscape rejection for portrait cover, got %v", err)
	}
	// Reject tiny < 300px portrait cover.
	if err := ValidateDimensions(200, 300, KindPortraitCover); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("expected <300px rejection for portrait cover, got %v", err)
	}

	// Valid hero banner (1920x1080).
	if err := ValidateDimensions(1920, 1080, KindHeroBanner); err != nil {
		t.Errorf("expected valid hero banner, got %v", err)
	}
	// Reject portrait for hero banner.
	if err := ValidateDimensions(600, 900, KindHeroBanner); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("expected portrait rejection for hero banner, got %v", err)
	}
	// Reject narrow < 1000px banner.
	if err := ValidateDimensions(800, 450, KindHeroBanner); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("expected <1000px rejection for hero banner, got %v", err)
	}
}

func TestValidatorRemoteRangeHeaderProbe(t *testing.T) {
	portraitPNG := makePNGBytes(400, 600)
	landscapePNG := makePNGBytes(1280, 720)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		if r.URL.Path == "/portrait.png" {
			_, _ = w.Write(portraitPNG)
		} else {
			_, _ = w.Write(landscapePNG)
		}
	}))
	defer srv.Close()

	u, _ := url.Parse(srv.URL)
	v := &Validator{
		Client:         srv.Client(),
		AllowTestHosts: map[string]bool{u.Hostname(): true},
	}

	if w, h, err := v.ValidateCandidate(context.Background(), srv.URL+"/portrait.png", KindPortraitCover, 0, 0); err != nil || w != 400 || h != 600 {
		t.Errorf("expected 400x600 valid portrait, got %dx%d err=%v", w, h, err)
	}
	if _, _, err := v.ValidateCandidate(context.Background(), srv.URL+"/landscape.png", KindPortraitCover, 0, 0); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("expected landscape rejected as portrait cover, got %v", err)
	}
	if w, h, err := v.ValidateCandidate(context.Background(), srv.URL+"/landscape.png", KindHeroBanner, 0, 0); err != nil || w != 1280 || h != 720 {
		t.Errorf("expected 1280x720 valid banner, got %dx%d err=%v", w, h, err)
	}
}

func TestValidateURLRejectsYouTubeThumbnailHosts(t *testing.T) {
	for _, u := range []string{
		"https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg",
		"https://yt3.ggpht.com/ytc/AIdro_example=s68-c-k-c0x00ffffff-no-rj",
		"https://yt4.ggpht.com/ytc/example=s176-c-k-c0x00ffffff-no-rj",
	} {
		if _, err := ValidateURL(u, nil); err == nil {
			t.Errorf("expected rejection for YouTube thumbnail %s", u)
		}
	}
}
