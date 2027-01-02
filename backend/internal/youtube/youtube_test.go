package youtube

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParsePlaylistAndVideoIDs(t *testing.T) {
	cases := []struct {
		in      string
		wantP   string
		wantErr bool
	}{
		{"https://www.youtube.com/playlist?list=PL1234567890abc", "PL1234567890abc", false},
		{"https://www.youtube.com/watch?v=abcdefghijk&list=PL1234567890abc", "PL1234567890abc", false},
		{"https://m.youtube.com/playlist?list=UU1234567890abc", "UU1234567890abc", false},
		{"PL1234567890abc", "PL1234567890abc", false},
		{"not a url", "", true},
		{"https://www.youtube.com/playlist", "", true},
	}
	for _, c := range cases {
		got, err := ParsePlaylistID(c.in)
		if c.wantErr && err == nil {
			t.Errorf("ParsePlaylistID(%q) expected error", c.in)
		}
		if !c.wantErr && (err != nil || got != c.wantP) {
			t.Errorf("ParsePlaylistID(%q) = %q, %v want %q", c.in, got, err, c.wantP)
		}
	}
	vids := []string{
		"https://www.youtube.com/watch?v=abcdefghijk",
		"https://youtu.be/abcdefghijk",
		"https://www.youtube.com/shorts/abcdefghijk",
		"abcdefghijk",
	}
	for _, in := range vids {
		got, err := ParseVideoID(in)
		if err != nil || got != "abcdefghijk" {
			t.Errorf("ParseVideoID(%q) = %q, %v", in, got, err)
		}
	}
}

const fixturePage = `<html><script>var ytInitialData = {"contents":{"x":{"playlistVideoListRenderer":{"contents":[
{"playlistVideoRenderer":{"videoId":"aaaaaaaaaaa","title":{"runs":[{"text":"Frieren Episode 01 - The Journey Begins"}]},"lengthSeconds":"1400","shortBylineText":{"runs":[{"text":"Muse Asia"}]}}},
{"playlistVideoRenderer":{"videoId":"bbbbbbbbbbb","title":{"runs":[{"text":"Frieren EP 2 [English Sub]"}]},"lengthSeconds":"1420","shortBylineText":{"runs":[{"text":"Muse Asia"}]}}},
{"playlistVideoRenderer":{"videoId":"ccccccccccc","title":{"runs":[{"text":"Frieren PV Trailer"}]},"lengthSeconds":"90"}},
{"playlistVideoRenderer":{"videoId":"ddddddddddd","title":{"runs":[{"text":"[Private video]"}]}}},
{"playlistVideoRenderer":{"videoId":"eeeeeeeeeee","title":{"runs":[{"text":"Frieren - 03 1080p"}]},"lengthSeconds":"1410"}}
]}}}};</script></html>`

func TestParseYtInitialData(t *testing.T) {
	res, err := ParseYtInitialData([]byte(fixturePage))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if res.Channel != "Muse Asia" {
		t.Errorf("channel=%q want Muse Asia", res.Channel)
	}
	if len(res.Episodes) != 3 {
		t.Fatalf("episodes=%d want 3: %+v", len(res.Episodes), res.Episodes)
	}
	if res.Episodes[0].EpisodeNum != 1 || res.Episodes[0].VideoID != "aaaaaaaaaaa" {
		t.Errorf("ep1=%+v", res.Episodes[0])
	}
	if res.Episodes[1].EpisodeNum != 2 || res.Episodes[2].EpisodeNum != 3 {
		t.Errorf("eps 2/3=%+v", res.Episodes)
	}
	if res.Episodes[0].DurationSec == nil || *res.Episodes[0].DurationSec != 1400 {
		t.Errorf("duration=%v", res.Episodes[0].DurationSec)
	}
}

const fixtureAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
<entry><id>https://www.youtube.com/watch?v=aaaaaaaaaaa</id><title>Show Episode 01</title><author><name>Muse India</name></author></entry>
<entry><id>https://www.youtube.com/watch?v=bbbbbbbbbbb</id><title>Show EP 12</title><author><name>Muse India</name></author></entry>
<entry><id>https://www.youtube.com/watch?v=ccccccccccc</id><title>Show OP Opening</title><author><name>Muse India</name></author></entry>
</feed>`

func TestParseAtomFeed(t *testing.T) {
	res, err := ParseAtomFeed([]byte(fixtureAtom))
	if err != nil {
		t.Fatalf("atom: %v", err)
	}
	if res.Channel != "Muse India" {
		t.Errorf("channel=%q", res.Channel)
	}
	if len(res.Episodes) != 2 || res.Episodes[1].EpisodeNum != 12 {
		t.Fatalf("eps=%+v want ep1+ep12 (OP skipped)", res.Episodes)
	}
}

func TestResolvePlaylistAtomFallback(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/feeds/videos.xml" {
			w.Write([]byte(fixtureAtom))
			return
		}
		w.Write([]byte("<html>no ytInitialData here</html>"))
	}))
	defer srv.Close()
	client := NewClient(Options{BaseURL: srv.URL})
	res, err := client.ResolvePlaylist(context.Background(), "PL1234567890abc")
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if len(res.Episodes) != 2 {
		t.Fatalf("eps=%+v", res.Episodes)
	}
}

func TestExtractEpisodeNum(t *testing.T) {
	cases := []struct {
		title string
		want  int
		ok    bool
	}{
		{"Frieren Episode 01 - x", 1, true},
		{"Show EP 12", 12, true},
		{"Show Ep. 4", 4, true},
		{"Show #07", 7, true},
		{"Show - 05 [English Sub]", 5, true},
		{"Show S2E03", 3, true},
		{"Show [01]", 1, true},
		{"Show (2024) Episode 3", 3, true},
		{"Show - 1080p", 0, false},
		{"Show Trailer PV", 0, false},
		{"Show 2026", 0, false},
	}
	for _, c := range cases {
		got, ok := ExtractEpisodeNum(c.title)
		if ok != c.ok || (ok && got != c.want) {
			t.Errorf("ExtractEpisodeNum(%q)=%d,%v want %d,%v", c.title, got, ok, c.want, c.ok)
		}
	}
}

func TestSequentialMappingWithoutNumbers(t *testing.T) {
	eps := MapEpisodes([]internalVideo{
		{VideoID: "aaaaaaaaaaa", Title: "First video", order: 0},
		{VideoID: "bbbbbbbbbbb", Title: "Second video", order: 1},
	})
	if len(eps) != 2 || eps[0].EpisodeNum != 1 || eps[1].EpisodeNum != 2 {
		t.Fatalf("eps=%+v", eps)
	}
}

const fixtureLockupPage = `<html><script>var ytInitialData = {"contents":{"itemSectionRenderer":{"contents":[{"lockupViewModel":{"contentId":"RoAPuxzfad4","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"That Time I Got Reincarnated as a Slime - Episode 01 [English Sub]"}},"metadata":{"contentMetadataViewModel":{"metadataRows":[{"metadataParts":[{"text":{"content":"Muse Asia"}}]}]}}},"contentImage":{"thumbnailViewModel":{"overlays":[{"thumbnailBottomOverlayViewModel":{"badges":[{"thumbnailBadgeViewModel":{"text":"23:41"}}]}}]}}}},{"lockupViewModel":{"contentId":"cXUGI0CVG4c","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"That Time I Got Reincarnated as a Slime - Episode 02 [English Sub]"}},"metadata":{"contentMetadataViewModel":{"metadataRows":[{"metadataParts":[{"text":{"content":"Muse Asia"}}]}]}}},"contentImage":{"thumbnailViewModel":{"overlays":[{"thumbnailBottomOverlayViewModel":{"badges":[{"thumbnailBadgeViewModel":{"text":"23:41"}}]}}]}}}},{"lockupViewModel":{"contentId":"zzzzzzzzzzz","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"Slime PV Trailer"}},"metadata":{"contentMetadataViewModel":{"metadataRows":[{"metadataParts":[{"text":{"content":"Muse Asia"}}]}]}}},"contentImage":{"thumbnailViewModel":{"overlays":[{"thumbnailBottomOverlayViewModel":{"badges":[{"thumbnailBadgeViewModel":{"text":"23:41"}}]}}]}}}}]}}};</script></html>`

func TestParseLockupViewModelPlaylist(t *testing.T) {
	res, err := ParseYtInitialData([]byte(fixtureLockupPage))
	if err != nil {
		t.Fatalf("parse lockup: %v", err)
	}
	if res.Channel != "Muse Asia" {
		t.Errorf("channel=%q want Muse Asia", res.Channel)
	}
	if len(res.Episodes) != 2 {
		t.Fatalf("episodes=%d want 2 (PV skipped): %+v", len(res.Episodes), res.Episodes)
	}
	if res.Episodes[0].VideoID != "RoAPuxzfad4" || res.Episodes[0].EpisodeNum != 1 {
		t.Errorf("ep1=%+v", res.Episodes[0])
	}
	if res.Episodes[0].DurationSec == nil || *res.Episodes[0].DurationSec != 1421 {
		t.Errorf("duration=%v want 1421 (23:41)", *res.Episodes[0].DurationSec)
	}
}

func TestExtractEpisodeNumOverallBeatsSeasonTag(t *testing.T) {
	if n, ok := ExtractEpisodeNum("Show - Episode 49 (S3E01) [English Sub]"); !ok || n != 49 {
		t.Errorf("got %d,%v want 49,true", n, ok)
	}
	if s, e, ok := ExtractSeasonTag("Show - Episode 49 (S3E01) [English Sub]"); !ok || s != 3 || e != 1 {
		t.Errorf("tag=%d,%d,%v want 3,1,true", s, e, ok)
	}
}

func TestDistributeMegaPlaylistSlimeLike(t *testing.T) {
	tot := func(n int) *int { return &n }
	parts := []PartInfo{
		{ID: "s1", Label: "Season 1", Order: 0, Total: tot(24)},
		{ID: "s2p1", Label: "Season 2 Part 1", Order: 1, Total: tot(12)},
		{ID: "s2p2", Label: "Season 2 Part 2", Order: 2, Total: tot(12)},
		{ID: "s3", Label: "Season 3", Order: 3, Total: tot(24)},
		{ID: "s4", Label: "Season 4", Order: 4, Total: tot(24)},
	}
	mk := func(id, title string) Episode {
		ep := Episode{VideoID: id, Title: title}
		if n, ok := ExtractEpisodeNum(title); ok {
			ep.EpisodeNum, ep.OverallNum = n, n
		}
		if s, e, ok := ExtractSeasonTag(title); ok {
			ep.SeasonNum, ep.SeasonEpNum = s, e
		}
		return ep
	}
	eps := []Episode{
		mk("aaaaaaaaaaa", "That Time I Got Reincarnated as a Slime - Episode 01 [English Sub]"),
		mk("bbbbbbbbbbb", "That Time I Got Reincarnated as a Slime - Episode 25 [English Sub]"),
		mk("ccccccccccc", "That Time I Got Reincarnated as a Slime - Episode 37 [English Sub]"),
		mk("ddddddddddd", "That Time I Got Reincarnated as a Slime - Episode 49 (S3E01) [English Sub]"),
		mk("eeeeeeeeeee", "That Time I Got Reincarnated as a Slime - Episode 73 (S4E01) [English Sub]"),
		mk("fffffffffff", "That Time I Got Reincarnated as a Slime - OAD 01 [English Sub]"),
		mk("ggggggggggg", "That Time I Got Reincarnated as a Slime: The Slime Diaries - Episode 01 [English Sub]"),
		mk("hhhhhhhhhhh", "That Time I Got Reincarnated as a Slime the Movie: Scarlet Bond [English Sub]"),
	}
	groups := DistributeEpisodes(eps, parts)
	byPart := map[string][]int{}
	for _, g := range groups {
		for _, e := range g.Episodes {
			byPart[g.PartID] = append(byPart[g.PartID], e.EpisodeNum)
		}
	}
	want := map[string][]int{"s1": {1}, "s2p1": {1}, "s2p2": {1}, "s3": {1}, "s4": {1}}
	for pid, w := range want {
		got := byPart[pid]
		if len(got) != 1 || got[0] != w[0] {
			t.Errorf("part %s eps=%v want %v (all groups=%+v)", pid, got, w, groups)
		}
	}
	if len(byPart) != 5 {
		t.Errorf("groups=%v want exactly 5 parts (OAD/spinoff/movie skipped)", byPart)
	}
	if !IsMegaPlaylist(eps, parts) {
		t.Errorf("expected mega playlist detection")
	}
}

func TestParseLockupMissingNestedMetadataNoPanic(t *testing.T) {
	page := `<html><script>var ytInitialData = {"contents":{"itemSectionRenderer":{"contents":[{"lockupViewModel":{"contentId":"RoAPuxzfad4","contentType":"LOCKUP_CONTENT_TYPE_VIDEO","metadata":{"lockupMetadataViewModel":{"title":{"content":"Show Episode 01"}}}}}]}}};</script></html>`
	res, err := ParseYtInitialData([]byte(page))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(res.Episodes) != 1 {
		t.Fatalf("eps=%+v want 1", res.Episodes)
	}
}

func TestParsePlaylistIDFormats(t *testing.T) {
	long := "PL1234567890abcdefghijklmnopqrstuv" // 34 chars
	cases := map[string]string{
		"https://youtube.com/playlist?list=PLTvwl-EW8KqM&si=vmLDsU3-PfXwUCyM": "PLTvwl-EW8KqM",
		"https://www.youtube.com/playlist?list=" + long:                       long,
		"https://m.youtube.com/playlist?list=" + long:                         long,
		"https://music.youtube.com/playlist?list=" + long:                     long,
		"https://www.youtube.com/watch?v=abcdefghijk&list=" + long:            long,
		"  https://www.youtube.com/playlist?list=" + long + "  ":              long,
		long:            long,
		"PLTvwl-EW8KqM": "PLTvwl-EW8KqM",
	}
	for in, want := range cases {
		got, err := ParsePlaylistID(in)
		if err != nil || got != want {
			t.Errorf("ParsePlaylistID(%q)=%q,%v want %q", in, got, err, want)
		}
	}
	// Single-video forms.
	for _, in := range []string{
		"https://youtu.be/abcdefghijk?si=xyz",
		"https://www.youtube.com/watch?v=abcdefghijk",
		"https://music.youtube.com/watch?v=abcdefghijk",
		"abcdefghijk",
	} {
		got, err := ParseVideoID(in)
		if err != nil || got != "abcdefghijk" {
			t.Errorf("ParseVideoID(%q)=%q,%v", in, got, err)
		}
	}
}

func TestParsePlaylistIDRejectsInvalid(t *testing.T) {
	bad := []string{
		"",
		"   ",
		"https://www.youtube.com/playlist?list=PL1234567890abc%22;DROP",
		"https://www.youtube.com/playlist?list=<script>alert(1)</script>",
		"https://www.youtube.com/watch?v=abcdefghijk",
		"javascript:alert(1)",
		"https://www.youtube.com/playlist?list=short",
		"https://www.youtube.com/playlist?list=PL1234567890abc def",
		"PL1234567890abc\" onclick=\"x",
	}
	for _, in := range bad {
		if got, err := ParsePlaylistID(in); err == nil {
			t.Errorf("ParsePlaylistID(%q)=%q expected error", in, got)
		}
	}
}

const fixturePanelPage = `<html><script>var ytInitialData = {"contents":{"playlistPanelVideoRenderer":{"contents":[
{"playlistPanelVideoWrapperRenderer":{"primarySlot":{"primarySlotRenderer":{"primaryPlaylistPanelVideoRenderer":{"videoId":"aaaaaaaaaaa","title":{"runs":[{"text":"Show Episode 01"}]},"lengthText":{"simpleText":"23:41"}}}}}},
{"playlistPanelVideoWrapperRenderer":{"primarySlot":{"primarySlotRenderer":{"primaryPlaylistPanelVideoRenderer":{"videoId":"bbbbbbbbbbb","title":{"runs":[{"text":"Show Episode 02"}]},"lengthText":{"simpleText":"23:42"}}}}}}
]}}};</script></html>`

func TestParsePanelRendererPlaylist(t *testing.T) {
	res, err := ParseYtInitialData([]byte(fixturePanelPage))
	if err != nil {
		t.Fatalf("panel parse: %v", err)
	}
	if len(res.Episodes) != 2 || res.Episodes[1].EpisodeNum != 2 {
		t.Fatalf("panel eps=%+v want 2", res.Episodes)
	}
	if res.Episodes[0].DurationSec == nil || *res.Episodes[0].DurationSec != 1421 {
		t.Errorf("panel duration=%v want 1421", res.Episodes[0].DurationSec)
	}
}

func TestResolvePlaylistFeedFallbackWhenHTMLHuge(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/feeds/videos.xml" {
			w.Write([]byte(fixtureAtom))
			return
		}
		// >4MiB of junk first: the valid page beyond the cap must not be read,
		// and resolution must fall back to Atom instead of failing/hanging.
		w.Write([]byte(strings.Repeat("x", (4<<20)+1024)))
		w.Write([]byte(fixturePage))
	}))
	defer srv.Close()
	client := NewClient(Options{BaseURL: srv.URL})
	res, err := client.ResolvePlaylist(context.Background(), "PL1234567890abc")
	if err != nil {
		t.Fatalf("resolve over-cap: %v", err)
	}
	if len(res.Episodes) != 2 {
		t.Fatalf("fallback eps=%+v want 2 from Atom", res.Episodes)
	}
}

func TestParseAtomFeedRealYouTubeFormat(t *testing.T) {
	const realAtom = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
  <title>Ani-One Asia</title>
  <entry>
    <id>yt:video:aaaaaaaaaaa</id>
    <yt:videoId>aaaaaaaaaaa</yt:videoId>
    <title>Show #1 (ENG sub | JP dub)</title>
    <author><name>Ani-One Asia</name></author>
  </entry>
  <entry>
    <id>yt:video:bbbbbbbbbbb</id>
    <yt:videoId>bbbbbbbbbbb</yt:videoId>
    <title>Show #2 (ENG sub | JP dub)</title>
    <author><name>Ani-One Asia</name></author>
  </entry>
</feed>`
	res, err := ParseAtomFeed([]byte(realAtom))
	if err != nil {
		t.Fatalf("ParseAtomFeed: %v", err)
	}
	if len(res.Episodes) != 2 {
		t.Fatalf("len(Episodes)=%d want 2 (%+v)", len(res.Episodes), res.Episodes)
	}
	if res.Episodes[0].VideoID != "aaaaaaaaaaa" || res.Episodes[0].EpisodeNum != 1 {
		t.Errorf("ep0=%+v want id=aaaaaaaaaaa num=1", res.Episodes[0])
	}
	if res.Episodes[1].VideoID != "bbbbbbbbbbb" || res.Episodes[1].EpisodeNum != 2 {
		t.Errorf("ep1=%+v want id=bbbbbbbbbbb num=2", res.Episodes[1])
	}
	if res.Channel != "Ani-One Asia" {
		t.Errorf("channel=%q want Ani-One Asia", res.Channel)
	}
}
