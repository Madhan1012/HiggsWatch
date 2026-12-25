package youtube

import (
	"context"
	"net/http"
	"net/http/httptest"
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
