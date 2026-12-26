package youtube

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestVerifyFirstEpisodeMatrix(t *testing.T) {
	cases := []struct {
		name        string
		playerJSON  string
		plHasEnTag  bool
		wantVerdict VerifyVerdict
	}{
		{
			name: "Ani-One Asia: ja ASR + manual en CC",
			playerJSON: `{
				"playabilityStatus": {"status": "OK"},
				"videoDetails": {"title": "《BLEACH 死神 千年血戰篇》#1 (繁中字幕 | 日語原聲)【Ani-One Asia】"},
				"captions": {"playerCaptionsTracklistRenderer": {"captionTracks": [
					{"languageCode": "en", "vssId": ".en"},
					{"languageCode": "ja", "kind": "asr", "vssId": "a.ja"}
				]}}
			}`,
			plHasEnTag:  false,
			wantVerdict: VerdictVerified,
		},
		{
			name: "Muse Asia: ja ASR + playlist has_en_tag (hardcoded subs)",
			playerJSON: `{
				"playabilityStatus": {"status": "OK"},
				"videoDetails": {"title": "Hyouka - Episode 01 [English Sub]"},
				"captions": {"playerCaptionsTracklistRenderer": {"captionTracks": [
					{"languageCode": "ja", "kind": "asr", "vssId": "a.ja"}
				]}}
			}`,
			plHasEnTag:  true,
			wantVerdict: VerdictVerified,
		},
		{
			name: "English Dub: en ASR without ja ASR rejected",
			playerJSON: `{
				"playabilityStatus": {"status": "OK"},
				"videoDetails": {"title": "Some Anime - Episode 01"},
				"captions": {"playerCaptionsTracklistRenderer": {"captionTracks": [
					{"languageCode": "en", "kind": "asr", "vssId": "a.en"}
				]}}
			}`,
			plHasEnTag:  true,
			wantVerdict: VerdictRejected,
		},
		{
			name: "Hindi Dub: hi ASR without ja ASR rejected",
			playerJSON: `{
				"playabilityStatus": {"status": "OK"},
				"videoDetails": {"title": "Some Anime - Episode 01"},
				"captions": {"playerCaptionsTracklistRenderer": {"captionTracks": [
					{"languageCode": "hi", "kind": "asr", "vssId": "a.hi"}
				]}}
			}`,
			plHasEnTag:  true,
			wantVerdict: VerdictRejected,
		},
		{
			name: "UNPLAYABLE geo-blocked rejected",
			playerJSON: `{
				"playabilityStatus": {"status": "UNPLAYABLE", "reason": "The uploader has not made this video available in your country"},
				"videoDetails": {"title": "Blocked Show - Episode 01 [English Sub]"}
			}`,
			plHasEnTag:  true,
			wantVerdict: VerdictRejected,
		},
		{
			name: "LOGIN_REQUIRED ULTRA members-only rejected",
			playerJSON: `{
				"playabilityStatus": {"status": "LOGIN_REQUIRED", "reason": "Join this channel to get access to members-only content"},
				"videoDetails": {"title": "ULTRA Show - Episode 01"}
			}`,
			plHasEnTag:  true,
			wantVerdict: VerdictRejected,
		},
		{
			name: "Empty captionTracks + has_en_tag -> asr_pending",
			playerJSON: `{
				"playabilityStatus": {"status": "OK"},
				"videoDetails": {"title": "Brand New Show - Episode 01 [English Sub]"},
				"captions": {"playerCaptionsTracklistRenderer": {"captionTracks": []}}
			}`,
			plHasEnTag:  true,
			wantVerdict: VerdictASRPending,
		},
		{
			name: "Ep 1 title reveals Hindi Dub -> rejected",
			playerJSON: `{
				"playabilityStatus": {"status": "OK"},
				"videoDetails": {"title": "Show Name - Episode 01 [Hindi Dub]"},
				"captions": {"playerCaptionsTracklistRenderer": {"captionTracks": [
					{"languageCode": "ja", "kind": "asr"}
				]}}
			}`,
			plHasEnTag:  true,
			wantVerdict: VerdictRejected,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte("<html><script>var ytInitialPlayerResponse = " + tc.playerJSON + ";</script></html>"))
			}))
			defer srv.Close()

			c := NewClient(Options{BaseURL: srv.URL, DisablePacing: true})
			res, err := c.VerifyFirstEpisode(context.Background(), "8tPsZYr2HTI", tc.plHasEnTag)
			if err != nil {
				t.Fatalf("VerifyFirstEpisode error: %v", err)
			}
			if res.Verdict != tc.wantVerdict {
				t.Errorf("verdict=%q (reason=%q), want %q", res.Verdict, res.Reason, tc.wantVerdict)
			}
		})
	}
}

func TestVerifyBurnedInEnSubMuseAsia(t *testing.T) {
	body := []byte(`<html><script>var ytInitialPlayerResponse = {
		"playabilityStatus": {"status": "OK"},
		"videoDetails": {"title": "Frieren: Beyond Journey's End - Episode 01"},
		"captions": {"playerCaptionsTracklistRenderer": {"captionTracks": [
			{"languageCode": "ja", "kind": "asr"}
		]}}
	};</script></html>`)

	// Without burnedInEnSub or EN tag, rejected.
	r1, err := ParsePlayerResponseForVerifyWithOpts(body, false, false)
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if r1.Verdict != VerdictRejected {
		t.Errorf("expected rejected without burnedInEnSub, got %q", r1.Verdict)
	}

	// With burnedInEnSub (Muse Asia default), ja ASR + OK + clean denylist -> verified.
	r2, err := ParsePlayerResponseForVerifyWithOpts(body, false, true)
	if err != nil {
		t.Fatalf("err: %v", err)
	}
	if r2.Verdict != VerdictVerified {
		t.Errorf("expected verified with burnedInEnSub=true, got %q (%s)", r2.Verdict, r2.Reason)
	}
}
