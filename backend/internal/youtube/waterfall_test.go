package youtube

import (
	"context"
	"testing"
)

func intPtr(n int) *int { return &n }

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
				Episodes:   []Episode{{EpisodeNum: 1, VideoID: "museVid0001", Title: "Test Show - Episode 01"}},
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
						Episodes:   []Episode{{EpisodeNum: 1, VideoID: "anioneGood1", Title: "Fallback Show #1"}},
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
			vid := "museS1Ep001"
			if playlistID == "PLAniOneS00002" {
				ch = "Ani-One Asia"
				vid = "aniS2Ep0001"
			}
			return PlaylistResult{
				PlaylistID: playlistID,
				Channel:    ch,
				Episodes:   []Episode{{EpisodeNum: 1, VideoID: vid, Title: "Episode 01"}},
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
				Episodes:   []Episode{{EpisodeNum: 1, VideoID: "musePromo01", Title: "Promoted Show - Episode 01"}},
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
