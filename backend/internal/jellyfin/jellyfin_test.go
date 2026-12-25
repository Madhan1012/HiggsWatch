package jellyfin

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const wantAuth = `MediaBrowser Token="test-key-1234", Client="HiggsWatch", Device="Server", DeviceId="higgswatch-local", Version="1.2"`

func TestAuthHeaderExact(t *testing.T) {
	if got := AuthHeader("test-key-1234"); got != wantAuth {
		t.Errorf("AuthHeader=%q want %q", got, wantAuth)
	}
}

func TestTestConnectionAndSearch(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		switch {
		case r.URL.Path == "/System/Info/Public":
			if gotAuth != "" {
				t.Errorf("public info must be unauthenticated, got %q", gotAuth)
			}
			w.Write([]byte(`{"Id":"server-abc","ServerName":"Zenbook"} `))
		case r.URL.Path == "/Library/VirtualFolders":
			w.Write([]byte(`[{"Name":"Shows"},{"Name":"Movies"}]`))
		case r.URL.Path == "/Items" && strings.Contains(r.URL.RawQuery, "SearchTerm="):
			w.Write([]byte(`{"Items":[{"Id":"jf1","Name":"Frieren","Type":"Series","ProductionYear":2023,"ProviderIds":{"Tmdb":"222222","AniList":"12345"}}]}`))
		case strings.HasPrefix(r.URL.Path, "/Shows/") && strings.HasSuffix(r.URL.Path, "/Episodes"):
			w.Write([]byte(`{"Items":[{"Id":"ep1","Name":"Ep 1","Type":"Episode","IndexNumber":1,"ParentIndexNumber":1,"SeasonId":"season1","RunTimeTicks":14000000000}]}`))
		default:
			w.Write([]byte(`{"Items":[]}`))
		}
	}))
	defer srv.Close()
	c := NewClient()
	cfg := Config{InternalURL: srv.URL, APIKey: "test-key-1234"}

	res := c.TestConnection(context.Background(), cfg)
	if !res.OK || res.ServerID != "server-abc" || res.LibrariesCount != 2 {
		t.Fatalf("test=%+v", res)
	}
	cands, err := c.Search(context.Background(), cfg, "Frieren", "anime")
	if err != nil || len(cands) != 1 || cands[0].TMDBID != "222222" || cands[0].AniListID != "12345" {
		t.Fatalf("search=%+v err=%v", cands, err)
	}
	if gotAuth != wantAuth {
		t.Errorf("search auth header=%q want %q (deprecated key headers must not be used)", gotAuth, wantAuth)
	}
	eps, err := c.GetEpisodes(context.Background(), cfg, "jf1")
	if err != nil || len(eps) != 1 || eps[0].SeasonNum != 1 || eps[0].EpisodeNum != 1 {
		t.Fatalf("episodes=%+v err=%v", eps, err)
	}
	if eps[0].DurationSec == nil || *eps[0].DurationSec != 1400 {
		t.Errorf("duration=%v want 1400", eps[0].DurationSec)
	}
}

func TestTestConnectionOffline(t *testing.T) {
	c := NewClient()
	cfg := Config{InternalURL: "http://127.0.0.1:1", APIKey: "k"}
	res := c.TestConnection(context.Background(), cfg)
	if res.OK || res.Error == "" {
		t.Fatalf("offline test=%+v want ok=false with error", res)
	}
}

func TestMatchItem(t *testing.T) {
	tmdb := 222222
	ani := 999
	entries := []EntryCandidate{
		{ID: "e1", Title: "Frieren Beyond Journey's End", TMDBID: &tmdb},
		{ID: "e2", Title: "Other Show", AniListID: &ani},
	}
	// Exact TMDB beats name similarity.
	got, ok := MatchItem(Item{Name: "Something Else", ProviderIDs: map[string]string{"Tmdb": "222222"}}, entries)
	if !ok || got != "e1" {
		t.Errorf("tmdb match=%q,%v", got, ok)
	}
	// Exact AniList.
	got, ok = MatchItem(Item{Name: "Nope", ProviderIDs: map[string]string{"AniList": "999"}}, entries)
	if !ok || got != "e2" {
		t.Errorf("anilist match=%q,%v", got, ok)
	}
	// Title similarity >=0.85.
	got, ok = MatchItem(Item{Name: "Frieren Beyond Journeys End"}, entries)
	if !ok || got != "e1" {
		t.Errorf("title match=%q,%v", got, ok)
	}
	// No match.
	if _, ok = MatchItem(Item{Name: "Completely Different Title XYZ"}, entries); ok {
		t.Errorf("unexpected match for unrelated title")
	}
}
