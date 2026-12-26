package youtube

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIsRejectedTitle(t *testing.T) {
	rejected := []string{
		"[Hindi Dub] That Time I Got Reincarnated as a Slime",
		"[Tamil Dub] SPY×FAMILY | Muse IN",
		"[Telugu Dub] HUNTER×HUNTER | Muse IN",
		"Fairy Tail [English Dub]",
		"⟪HINDI DUB⟫ ⟪MY HERO ACADEMIA⟫ | S4",
		"Anime Series (ULTRA Members Only)",
		"Some Show Official PV Trailer",
		"Best Fight Clips Compilation",
		"Hyouka Episodes Explained",
		"Show Opening OP Theme OST",
		"Anime Series [Malayalam Dub]",
		"Anime Series (Bahasa Indonesia)",
		"Show [Dub]",
	}
	for _, s := range rejected {
		if !IsRejectedTitle(s) {
			t.Errorf("expected rejected: %q", s)
		}
	}

	allowed := []string{
		"(Full Series) That Time I Got Reincarnated as a Slime [English Sub]",
		"SPY×FAMILY Season2 [English Sub]",
		"《BLUE LOCK VS. U-20 JAPAN》|《藍色監獄 VS. U-20 日本代表隊》【Ani-One Asia】",
		"⟪MY HERO ACADEMIA⟫ | Season 4",
		"⟪BLEACH: Thousand-Year Blood War⟫ (EN Sub / JP Dub)【Ani-One India】",
		"Show Name (Japanese Dub / EN Sub)",
		"School Babysitters (Gakuen Babysitters) [English Sub]",
	}
	for _, s := range allowed {
		if IsRejectedTitle(s) {
			t.Errorf("expected allowed: %q", s)
		}
	}
}

func TestNormalizePlaylistTitle(t *testing.T) {
	cases := []struct {
		raw      string
		clean    string
		alt      string
		season   int
		isMega   bool
		hasEnTag bool
	}{
		{
			raw:      "(Full Series) That Time I Got Reincarnated as a Slime [English Sub]",
			clean:    "That Time I Got Reincarnated as a Slime",
			isMega:   true,
			hasEnTag: true,
		},
		{
			raw:      "SPY×FAMILY Season2 [English Sub]",
			clean:    "SPY x FAMILY",
			season:   2,
			hasEnTag: true,
		},
		{
			raw:      "School Babysitters (Gakuen Babysitters)  [English Sub]",
			clean:    "School Babysitters",
			alt:      "Gakuen Babysitters",
			hasEnTag: true,
		},
		{
			raw:      "《BLUE LOCK VS. U-20 JAPAN》|《藍色監獄 VS. U-20 日本代表隊》【Ani-One Asia】",
			clean:    "BLUE LOCK VS. U-20 JAPAN",
			hasEnTag: false,
		},
		{
			raw:      "⟪MY HERO ACADEMIA⟫ | Season 4",
			clean:    "MY HERO ACADEMIA",
			season:   4,
			hasEnTag: false,
		},
		{
			raw:      "[2026 Oct] The Detective Is Already Dead Season 2 [English Sub]",
			clean:    "The Detective Is Already Dead",
			season:   2,
			hasEnTag: true,
		},
		{
			raw:      "SELECTION PROJECT [EN Sub] | Muse IN",
			clean:    "SELECTION PROJECT",
			hasEnTag: true,
		},
		{
			raw:      "Overlord III [English Sub]",
			clean:    "Overlord",
			season:   3,
			hasEnTag: true,
		},
		{
			raw:      "My Next Life as a Villainess X [English Sub]",
			clean:    "My Next Life as a Villainess",
			season:   2,
			hasEnTag: true,
		},
		{
			raw:      "Mushoku Tensei Cour 2 [English Sub]",
			clean:    "Mushoku Tensei",
			season:   2,
			hasEnTag: true,
		},
		{
			raw:      "Mob Psycho 100 II [English Sub]",
			clean:    "Mob Psycho 100",
			season:   2,
			hasEnTag: true,
		},
	}

	for _, tc := range cases {
		got := NormalizePlaylistTitle(tc.raw)
		if got.CleanTitle != tc.clean {
			t.Errorf("%q: clean=%q want %q", tc.raw, got.CleanTitle, tc.clean)
		}
		if got.AltTitle != tc.alt {
			t.Errorf("%q: alt=%q want %q", tc.raw, got.AltTitle, tc.alt)
		}
		gotSeason := 0
		if got.SeasonHint != nil {
			gotSeason = *got.SeasonHint
		}
		if gotSeason != tc.season {
			t.Errorf("%q: season=%d want %d", tc.raw, gotSeason, tc.season)
		}
		if got.IsMega != tc.isMega {
			t.Errorf("%q: isMega=%v want %v", tc.raw, got.IsMega, tc.isMega)
		}
		if got.HasEnTag != tc.hasEnTag {
			t.Errorf("%q: hasEnTag=%v want %v", tc.raw, got.HasEnTag, tc.hasEnTag)
		}
	}
}

func TestFetchChannelCatalogPaginationAndFilters(t *testing.T) {
	page1HTML := `<html><script>"INNERTUBE_API_KEY":"TESTKEY123","INNERTUBE_CLIENT_VERSION":"2.20260101.00.00"; var ytInitialData = {
		"contents": {"items": [
			{"lockupViewModel": {
				"contentId": "PLK-sf0Pda5IM",
				"contentType": "LOCKUP_CONTENT_TYPE_PLAYLIST",
				"metadata": {"lockupMetadataViewModel": {"title": {"content": "Hyouka [English Sub]"}}},
				"rendererContext": {"commandContext": {"onTap": {"innertubeCommand": {"watchEndpoint": {"videoId": "8tPsZYr2HTI"}}}}},
				"contentImage": {"collectionThumbnailViewModel": {"primaryThumbnail": {"thumbnailViewModel": {"overlays": [
					{"thumbnailOverlayBadgeViewModel": {"thumbnailBadges": [{"thumbnailBadgeViewModel": {"text": "22 videos"}}]}}
				]}}}}
			}},
			{"lockupViewModel": {
				"contentId": "PLBtNPN3i_Uug",
				"contentType": "LOCKUP_CONTENT_TYPE_PLAYLIST",
				"metadata": {"lockupMetadataViewModel": {"title": {"content": "Fairy Tail [English Dub]"}}},
				"rendererContext": {"commandContext": {"onTap": {"innertubeCommand": {"watchEndpoint": {"videoId": "BTTWQXIb7mI"}}}}}
			}},
			{"continuationItemRenderer": {"continuationEndpoint": {"continuationCommand": {"token": "CONT_PAGE_2"}}}}
		]}
	};</script></html>`

	page2JSON := `{
		"onResponseReceivedActions": [{"appendContinuationItemsAction": {"continuationItems": [
			{"gridPlaylistRenderer": {
				"playlistId": "PLwLSw1_eDZl2a-5raJohuneXVt2b6m5lg",
				"title": {"simpleText": "SCHOOL BABYSITTERS [English Sub]"},
				"videoCountShortText": {"simpleText": "12"},
				"navigationEndpoint": {"watchEndpoint": {"videoId": "mM3Vx73C9gY"}}
			}}
		]}}]
	}`

	var browseCalled bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/channel/UCGbshtvS9t-8CW11W7TooQg/playlists"):
			if !strings.Contains(r.Header.Get("Cookie"), "SOCS=CAI") {
				t.Errorf("expected SOCS=CAI cookie, got %q", r.Header.Get("Cookie"))
			}
			_, _ = w.Write([]byte(page1HTML))
		case r.Method == http.MethodPost && r.URL.Path == "/youtubei/v1/browse":
			browseCalled = true
			var body struct {
				Continuation string `json:"continuation"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.Continuation != "CONT_PAGE_2" {
				t.Errorf("unexpected continuation %q", body.Continuation)
			}
			_, _ = w.Write([]byte(page2JSON))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	c := NewClient(Options{BaseURL: srv.URL, DisablePacing: true})
	list, err := c.FetchChannelCatalog(context.Background(), VerifiedOfficialChannels[0])
	if err != nil {
		t.Fatalf("FetchChannelCatalog: %v", err)
	}
	if !browseCalled {
		t.Fatalf("expected /youtubei/v1/browse continuation to be called")
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 non-dub playlists, got %d: %+v", len(list), list)
	}
	if list[0].PlaylistID != "PLK-sf0Pda5IM" || list[0].CleanTitle != "Hyouka" || list[0].FirstVideoID != "8tPsZYr2HTI" || list[0].VideoCount != 22 {
		t.Errorf("unexpected item 0: %+v", list[0])
	}
	if list[1].PlaylistID != "PLwLSw1_eDZl2a-5raJohuneXVt2b6m5lg" || list[1].CleanTitle != "SCHOOL BABYSITTERS" || list[1].VideoCount != 12 {
		t.Errorf("unexpected item 1: %+v", list[1])
	}
}

func TestFetchChannelCatalogAniOneFlatViewFallback(t *testing.T) {
	var hitView1, hitDefault bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("view") == "1" {
			hitView1 = true
			// Return < 10 playlists so fallback triggers.
			_, _ = w.Write([]byte(`<script>"INNERTUBE_API_KEY":"K"; var ytInitialData = {"lockupViewModel":{"contentId":"PLX7YGNPZPsBk","contentType":"PLAYLIST","metadata":{"lockupMetadataViewModel":{"title":{"content":"《BLUE LOCK》|《藍色監獄》【Ani-One Asia】"}}}}};</script>`))
			return
		}
		hitDefault = true
		_, _ = w.Write([]byte(`<script>"INNERTUBE_API_KEY":"K"; var ytInitialData = {"lockupViewModel":{"contentId":"PLbtsMntmNR4c","contentType":"PLAYLIST","metadata":{"lockupMetadataViewModel":{"title":{"content":"《BLEACH: Thousand-Year Blood War》|《死神》【Ani-One Asia】"}}}}};</script>`))
	}))
	defer srv.Close()

	c := NewClient(Options{BaseURL: srv.URL, DisablePacing: true})
	list, err := c.FetchChannelCatalog(context.Background(), VerifiedOfficialChannels[1])
	if err != nil {
		t.Fatalf("FetchChannelCatalog Ani-One: %v", err)
	}
	if !hitView1 || !hitDefault {
		t.Fatalf("expected both ?view=1 (%v) and fallback (%v)", hitView1, hitDefault)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 merged playlists, got %d", len(list))
	}
}

func TestFetchChannelCatalogRateLimitAbort(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer srv.Close()

	c := NewClient(Options{BaseURL: srv.URL, DisablePacing: true})
	_, err := c.FetchChannelCatalog(context.Background(), VerifiedOfficialChannels[0])
	if err != ErrRateLimited {
		t.Fatalf("expected ErrRateLimited, got %v", err)
	}
}
