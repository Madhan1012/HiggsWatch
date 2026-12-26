package youtube

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func intPtr(n int) *int { return &n }

func mockEps(n int, prefix string) []Episode {
	out := make([]Episode, 0, n)
	for i := 1; i <= n; i++ {
		out = append(out, Episode{
			EpisodeNum: i,
			VideoID:    fmt.Sprintf("%s%03d", prefix, i)[:11],
			Title:      fmt.Sprintf("Show - Episode %02d", i),
		})
	}
	return out
}

func TestWaterfall_MusePrimaryShortCircuitsAniOne(t *testing.T) {
	parts := []WaterfallPart{
		{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(12)},
	}
	matches := []ScoredCandidate{
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID:   "PLMuseShow0001",
				ChannelID:    "UCGbshtvS9t-8CW11W7TooQg",
				ChannelName:  "Muse Asia",
				ChannelTier:  1,
				RawTitle:     "Test Show [English Sub]",
				CleanTitle:   "Test Show",
				FirstVideoID: "museVid0001",
				VideoCount:   12,
				HasEnTag:     true,
			},
		},
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID:   "PLAniOneShow01",
				ChannelID:    "UC0wNSTMWIL3qaorLx0jie6A",
				ChannelName:  "Ani-One Asia",
				ChannelTier:  2,
				RawTitle:     "《Test Show》|《測試》【Ani-One Asia】",
				CleanTitle:   "Test Show",
				FirstVideoID: "anioneVid01",
				VideoCount:   12,
				HasEnTag:     false,
			},
		},
	}

	aniOneWatchFetched := false
	outcome, err := RunWaterfall(context.Background(), parts, matches, WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, videoID string, _ bool) (VerifyResult, error) {
			if videoID == "anioneVid01" {
				aniOneWatchFetched = true
			}
			return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasJPSubTag: true}, nil
		},
		ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
			return PlaylistResult{
				PlaylistID: playlistID,
				Channel:    "Muse Asia",
				Episodes:   mockEps(4, "museVid0"),
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall: %v", err)
	}
	if aniOneWatchFetched {
		t.Fatalf("Ani-One Asia watch page MUST NOT be fetched when Muse Asia verifies and attaches")
	}
	if len(outcome.Attachments) != 1 || outcome.Attachments[0].ChannelName != "Muse Asia" || outcome.Attachments[0].PlaylistID != "PLMuseShow0001" {
		t.Fatalf("expected Muse Asia attachment, got %+v", outcome.Attachments)
	}
	if len(outcome.Queued) != 0 {
		t.Fatalf("expected 0 queued candidates (no Ani-One rows), got %+v", outcome.Queued)
	}
}

func TestWaterfall_MuseFailsVerificationFallsBackToAniOne(t *testing.T) {
	cases := []struct {
		name         string
		museReason   string
		wantSkipHint string
	}{
		{"UNPLAYABLE geo-blocked", "unplayable:not available in your country", "geo-blocked/unplayable"},
		{"LOGIN_REQUIRED ULTRA", "unplayable:LOGIN_REQUIRED", "geo-blocked/unplayable"},
		{"English Dub ep1 title", "rejected_ep1_title", "wrong audio/dub"},
		{"Missing ja ASR", "non_ja_audio_asr", "wrong audio/dub"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			parts := []WaterfallPart{{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(12)}}
			matches := []ScoredCandidate{
				{
					Score: 1.0,
					Item: CatalogPlaylist{
						PlaylistID:   "PLMuseBad00001",
						ChannelName:  "Muse Asia",
						ChannelTier:  1,
						RawTitle:     "Fallback Show [English Sub]",
						CleanTitle:   "Fallback Show",
						FirstVideoID: "museBadVid1",
						VideoCount:   12,
						HasEnTag:     true,
					},
				},
				{
					Score: 1.0,
					Item: CatalogPlaylist{
						PlaylistID:   "PLAniOneGood01",
						ChannelName:  "Ani-One Asia",
						ChannelTier:  2,
						RawTitle:     "《Fallback Show》|《中文》【Ani-One Asia】",
						CleanTitle:   "Fallback Show",
						FirstVideoID: "anioneGood1",
						VideoCount:   12,
					},
				},
			}

			outcome, err := RunWaterfall(context.Background(), parts, matches, WaterfallHooks{
				VerifyEpisode1: func(_ context.Context, videoID string, _ bool) (VerifyResult, error) {
					if videoID == "museBadVid1" {
						return VerifyResult{Verdict: VerdictRejected, Reason: tc.museReason}, nil
					}
					return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasManualEnSub: true}, nil
				},
				ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
					return PlaylistResult{
						PlaylistID: playlistID,
						Channel:    "Ani-One Asia",
						Episodes:   mockEps(4, "anioneGd"),
					}, nil
				},
			})
			if err != nil {
				t.Fatalf("RunWaterfall: %v", err)
			}
			if len(outcome.Attachments) != 1 || outcome.Attachments[0].ChannelName != "Ani-One Asia" || outcome.Attachments[0].PlaylistID != "PLAniOneGood01" {
				t.Fatalf("expected Ani-One Asia fallback attachment, got %+v", outcome.Attachments)
			}
			if outcome.Tier1SkipReasons["p1"] != tc.wantSkipHint {
				t.Errorf("skipReason=%q, want %q", outcome.Tier1SkipReasons["p1"], tc.wantSkipHint)
			}
		})
	}
}

func TestWaterfall_MixedMultiSeasonCoverage(t *testing.T) {
	parts := []WaterfallPart{
		{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(12)},
		{ID: "p2", Label: "Season 2", Order: 1, Total: intPtr(12)},
	}
	matches := []ScoredCandidate{
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID:   "PLMuseSeason01",
				ChannelName:  "Muse Asia",
				ChannelTier:  1,
				RawTitle:     "Mixed Show Season 1 [English Sub]",
				CleanTitle:   "Mixed Show",
				SeasonHint:   intPtr(1),
				FirstVideoID: "museS1Ep001",
				VideoCount:   12,
				HasEnTag:     true,
			},
		},
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID:   "PLAniOneS00001",
				ChannelName:  "Ani-One Asia",
				ChannelTier:  2,
				RawTitle:     "《Mixed Show Season 1》【Ani-One Asia】",
				CleanTitle:   "Mixed Show",
				SeasonHint:   intPtr(1),
				FirstVideoID: "aniS1Ep0001",
				VideoCount:   12,
			},
		},
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID:   "PLAniOneS00002",
				ChannelName:  "Ani-One Asia",
				ChannelTier:  2,
				RawTitle:     "《Mixed Show Season 2》【Ani-One Asia】",
				CleanTitle:   "Mixed Show",
				SeasonHint:   intPtr(2),
				FirstVideoID: "aniS2Ep0001",
				VideoCount:   12,
			},
		},
	}

	fetchedAniS1 := false
	outcome, err := RunWaterfall(context.Background(), parts, matches, WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, videoID string, _ bool) (VerifyResult, error) {
			if videoID == "aniS1Ep0001" {
				fetchedAniS1 = true
			}
			return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasManualEnSub: true}, nil
		},
		ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
			ch := "Muse Asia"
			prefix := "museS1Ep"
			if playlistID == "PLAniOneS00002" {
				ch = "Ani-One Asia"
				prefix = "aniS2Ep0"
			}
			return PlaylistResult{
				PlaylistID: playlistID,
				Channel:    ch,
				Episodes:   mockEps(4, prefix),
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall: %v", err)
	}
	if fetchedAniS1 {
		t.Fatalf("Ani-One Season 1 watch page should NOT be fetched since Muse Asia already covered Season 1")
	}
	if len(outcome.Attachments) != 2 {
		t.Fatalf("expected 2 attachments (S1 Muse, S2 Ani-One), got %+v", outcome.Attachments)
	}
	gotByPart := map[string]string{}
	for _, att := range outcome.Attachments {
		for _, g := range att.Groups {
			gotByPart[g.PartID] = att.ChannelName
		}
	}
	if gotByPart["p1"] != "Muse Asia" || gotByPart["p2"] != "Ani-One Asia" {
		t.Fatalf("unexpected mixed mapping: %+v", gotByPart)
	}
	if outcome.Tier1SkipReasons["p2"] != "missing season" {
		t.Errorf("expected p2 skip reason 'missing season', got %q", outcome.Tier1SkipReasons["p2"])
	}
}

func TestWaterfall_ExistingSlimeMuseUntouchedAndAniOnePromotion(t *testing.T) {
	// 1. Existing Slime Muse Asia linkage (PLTvwl-EW8KqM) must remain completely untouched.
	slimeParts := []WaterfallPart{
		{ID: "s1", Label: "Season 1", Order: 0, Total: intPtr(24), YouTubePlaylistID: "PLTvwl-EW8KqM", YouTubeChannel: "Muse Asia"},
		{ID: "s2", Label: "Season 2 Part 1", Order: 1, Total: intPtr(12), YouTubePlaylistID: "PLTvwl-EW8KqM", YouTubeChannel: "Muse Asia"},
	}
	slimeMatches := []ScoredCandidate{
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID:   "PLAniOneSlime1",
				ChannelName:  "Ani-One Asia",
				ChannelTier:  2,
				RawTitle:     "That Time I Got Reincarnated as a Slime",
				CleanTitle:   "That Time I Got Reincarnated as a Slime",
				IsMega:       true,
				FirstVideoID: "aniSlime001",
			},
		},
	}
	verifyCalls := 0
	slimeOut, err := RunWaterfall(context.Background(), slimeParts, slimeMatches, WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, _ string, _ bool) (VerifyResult, error) {
			verifyCalls++
			return VerifyResult{Verdict: VerdictVerified}, nil
		},
		ResolvePlaylist: func(_ context.Context, _ string) (PlaylistResult, error) {
			return PlaylistResult{}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall slime: %v", err)
	}
	if verifyCalls != 0 || len(slimeOut.Attachments) != 0 || len(slimeOut.Queued) != 0 {
		t.Fatalf("existing Muse Asia Slime linkage must remain untouched: calls=%d out=%+v", verifyCalls, slimeOut)
	}

	// 2. Re-scan promotion rule: existing Ani-One Asia part promotes to Muse Asia when verified Muse playlist exists.
	promoParts := []WaterfallPart{
		{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(12), YouTubePlaylistID: "PLAniOneOld001", YouTubeChannel: "Ani-One Asia"},
	}
	promoMatches := []ScoredCandidate{
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID:   "PLMusePromo001",
				ChannelName:  "Muse Asia",
				ChannelTier:  1,
				RawTitle:     "Promoted Show [English Sub]",
				CleanTitle:   "Promoted Show",
				FirstVideoID: "musePromo01",
				VideoCount:   12,
				HasEnTag:     true,
			},
		},
	}
	promoOut, err := RunWaterfall(context.Background(), promoParts, promoMatches, WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, _ string, _ bool) (VerifyResult, error) {
			return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasJPSubTag: true}, nil
		},
		ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
			return PlaylistResult{
				PlaylistID: playlistID,
				Channel:    "Muse Asia",
				Episodes:   mockEps(4, "musePrm0"),
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall promotion: %v", err)
	}
	if len(promoOut.Attachments) != 1 || !promoOut.Attachments[0].Promoted || promoOut.Attachments[0].ChannelName != "Muse Asia" {
		t.Fatalf("expected Ani-One -> Muse Asia promotion, got %+v", promoOut.Attachments)
	}
}

func TestWaterfall_Episode2PaywallProbeAndCoverageFloor(t *testing.T) {
	// 1. Ep 1 OK on Muse, Ep 2 members-only (ULTRA paywall) -> skipped, falls back to Ani-One.
	parts := []WaterfallPart{{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(12)}}
	matches := []ScoredCandidate{
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID: "PLMusePaywall1", ChannelName: "Muse Asia", ChannelTier: 1,
				RawTitle: "Paywall Show", CleanTitle: "Paywall Show", FirstVideoID: "musePay0001", VideoCount: 12,
			},
		},
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID: "PLAniOneFree01", ChannelName: "Ani-One Asia", ChannelTier: 2,
				RawTitle: "Paywall Show [English Sub]", CleanTitle: "Paywall Show", FirstVideoID: "aniFree0001", VideoCount: 12, HasEnTag: true,
			},
		},
	}
	out, err := RunWaterfall(context.Background(), parts, matches, WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, _ string, _ bool) (VerifyResult, error) {
			return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasJPSubTag: true}, nil
		},
		VerifyEpisode2Playable: func(_ context.Context, videoID string) (PlayabilityCheckResult, error) {
			if videoID == "musePay0002" {
				return PlayabilityCheckResult{Playable: false, Status: "LOGIN_REQUIRED", Reason: "Join this channel to get access to members-only content", IsMembersOnly: true}, nil
			}
			return PlayabilityCheckResult{Playable: true, Status: "OK"}, nil
		},
		ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
			if playlistID == "PLMusePaywall1" {
				return PlaylistResult{PlaylistID: playlistID, Channel: "Muse Asia", Episodes: mockEps(4, "musePay0")}, nil
			}
			return PlaylistResult{PlaylistID: playlistID, Channel: "Ani-One Asia", Episodes: mockEps(4, "aniFree0")}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall paywall: %v", err)
	}
	if len(out.Attachments) != 1 || out.Attachments[0].ChannelName != "Ani-One Asia" {
		t.Fatalf("expected fallback to Ani-One after Muse ep2 paywall, got %+v", out.Attachments)
	}
	if out.Tier1SkipReasons["p1"] != "ep2_members_only" {
		t.Errorf("expected ep2_members_only skip reason, got %q", out.Tier1SkipReasons["p1"])
	}

	// 2. 1-episode teaser for 12-ep season -> dropped completely (not attached, not queued).
	teaserOut, err := RunWaterfall(context.Background(), parts, matches[:1], WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, _ string, _ bool) (VerifyResult, error) {
			return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasJPSubTag: true}, nil
		},
		ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
			return PlaylistResult{PlaylistID: playlistID, Channel: "Muse Asia", Episodes: mockEps(1, "musePay0")}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall teaser: %v", err)
	}
	if len(teaserOut.Attachments) != 0 || len(teaserOut.Queued) != 0 {
		t.Fatalf("1-ep teaser must be dropped completely, got att=%+v q=%+v", teaserOut.Attachments, teaserOut.Queued)
	}

	// 3. 2-episode partial match on 12-ep season (< 25% = 3) -> queued as sparse_coverage, NOT attached.
	sparseOut, err := RunWaterfall(context.Background(), parts, matches[:1], WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, _ string, _ bool) (VerifyResult, error) {
			return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasJPSubTag: true}, nil
		},
		ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
			return PlaylistResult{PlaylistID: playlistID, Channel: "Muse Asia", Episodes: mockEps(2, "musePay0")}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall sparse: %v", err)
	}
	if len(sparseOut.Attachments) != 0 {
		t.Fatalf("sparse playlist must not auto-attach, got %+v", sparseOut.Attachments)
	}
	if len(sparseOut.Queued) != 1 || sparseOut.Queued[0].Reason != "sparse_coverage" {
		t.Fatalf("expected 1 sparse_coverage candidate, got %+v", sparseOut.Queued)
	}
}

func TestWaterfall_CachedDeadVerificationSkipsWatchFetch(t *testing.T) {
	parts := []WaterfallPart{{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(12)}}
	recent := time.Now().UTC().Add(-2 * 24 * time.Hour).Format(time.RFC3339)
	matches := []ScoredCandidate{
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID: "PLMuseDead0001", ChannelName: "Muse Asia", ChannelTier: 1,
				RawTitle: "Cached Show", CleanTitle: "Cached Show", FirstVideoID: "museDead001",
				VideoCount: 12, Ep1Status: "members_only", VerifiedAt: recent,
			},
		},
		{
			Score: 1.0,
			Item: CatalogPlaylist{
				PlaylistID: "PLAniOneOk0001", ChannelName: "Ani-One Asia", ChannelTier: 2,
				RawTitle: "Cached Show [English Sub]", CleanTitle: "Cached Show", FirstVideoID: "aniOkVid001",
				VideoCount: 12, HasEnTag: true,
			},
		},
	}

	museFetched := false
	cachedOut := map[string]string{}
	out, err := RunWaterfall(context.Background(), parts, matches, WaterfallHooks{
		VerifyEpisode1: func(_ context.Context, videoID string, _ bool) (VerifyResult, error) {
			if videoID == "museDead001" {
				museFetched = true
			}
			return VerifyResult{Verdict: VerdictVerified, PlayabilityStatus: "OK", HasJaASR: true, HasJPSubTag: true}, nil
		},
		ResolvePlaylist: func(_ context.Context, playlistID string) (PlaylistResult, error) {
			return PlaylistResult{PlaylistID: playlistID, Channel: "Ani-One Asia", Episodes: mockEps(4, "aniOkVid")}, nil
		},
		OnVerifyOutcome: func(playlistID, ep1Status string) {
			cachedOut[playlistID] = ep1Status
		},
	})
	if err != nil {
		t.Fatalf("RunWaterfall cached: %v", err)
	}
	if museFetched {
		t.Fatalf("cached members_only Muse playlist must skip watch-page fetch")
	}
	if len(out.Attachments) != 1 || out.Attachments[0].ChannelName != "Ani-One Asia" {
		t.Fatalf("expected Ani-One attachment, got %+v", out.Attachments)
	}
	if cachedOut["PLAniOneOk0001"] != "ok" {
		t.Errorf("expected OnVerifyOutcome ok for Ani-One, got %+v", cachedOut)
	}
}
