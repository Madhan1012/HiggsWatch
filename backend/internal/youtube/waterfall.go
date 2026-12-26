package youtube

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

const (
	WaterfallAutoAttachThreshold = 0.90
	WaterfallCandidateThreshold  = 0.75
)

var reWaterfallSeasonNum = regexp.MustCompile(`(?i)\bseason\s*(\d{1,2})\b`)

// WaterfallPart describes one Anime part's current YouTube linkage state.
type WaterfallPart struct {
	ID                string
	Label             string
	Order             int
	Total             *int
	YouTubePlaylistID string
	YouTubeChannel    string
}

// ScoredCandidate is a local catalog entry pre-scored against an Anime's titles.
type ScoredCandidate struct {
	Item  CatalogPlaylist
	Score float64
}

// WaterfallAttachment is a verified, resolved playlist ready to attach to one or more parts.
type WaterfallAttachment struct {
	PlaylistID  string
	ChannelName string
	ChannelTier int
	Promoted    bool // true if promoting an existing Ani-One Asia part to Muse Asia
	Groups      []PlaylistGroup
}

// WaterfallQueuedCandidate is an ambiguous or asr_pending candidate routed to Review Queue.
type WaterfallQueuedCandidate struct {
	PartID       string
	PlaylistID   string
	ChannelName  string
	ChannelTier  int
	RawTitle     string
	FirstVideoID string
	VideoCount   int
	Score        float64
	Reason       string
}

// WaterfallOutcome is the complete result of strict Tier 1 -> Tier 2 waterfall selection.
type WaterfallOutcome struct {
	Attachments []WaterfallAttachment
	Queued      []WaterfallQueuedCandidate
	// Tier1SkipReasons maps partID -> brief reason Muse Asia was skipped when Ani-One fallback won.
	Tier1SkipReasons map[string]string
	// DebugTrace records concise per-tier decision steps for ?debug=1 diagnostics.
	DebugTrace []string
}

// WaterfallHooks injects pacing, Episode 1 verification, and playlist resolution.
type WaterfallHooks struct {
	Pace            func(ctx context.Context)
	VerifyEpisode1  func(ctx context.Context, videoID string, hasEnTag bool) (VerifyResult, error)
	ResolvePlaylist func(ctx context.Context, playlistID string) (PlaylistResult, error)
}

func waterfallPartSeason(label string) int {
	if m := reWaterfallSeasonNum.FindStringSubmatch(label); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
			return n
		}
	}
	return 1
}

func isAniOneAsiaChannel(ch string) bool {
	return strings.EqualFold(strings.TrimSpace(ch), "Ani-One Asia")
}

func isMuseAsiaChannel(ch string) bool {
	return strings.EqualFold(strings.TrimSpace(ch), "Muse Asia")
}

// IsBurnedInEnSubChannel reports whether a catalog playlist comes from Muse Asia,
// which burns English subtitles into videos by default (no soft EN caption track).
func IsBurnedInEnSubChannel(item CatalogPlaylist) bool {
	return item.ChannelID == "UCGbshtvS9t-8CW11W7TooQg" || isMuseAsiaChannel(item.ChannelName)
}

func traceChannelTag(ch string) string {
	switch strings.ToLower(strings.TrimSpace(ch)) {
	case "muse asia":
		return "muse"
	case "ani-one asia":
		return "anione"
	case "muse india":
		return "muse_in"
	case "ani-one india":
		return "anione_in"
	default:
		if strings.TrimSpace(ch) == "" {
			return "yt"
		}
		return strings.ToLower(strings.TrimSpace(ch))
	}
}

func classifyRejectReason(vr VerifyResult) string {
	r := strings.ToLower(vr.Reason)
	switch {
	case strings.HasPrefix(r, "unplayable:"):
		return "geo-blocked/unplayable"
	case r == "rejected_ep1_title" || r == "non_ja_audio_asr" || r == "unverified_audio_or_sub":
		return "wrong audio/dub"
	default:
		return "failed verification"
	}
}

// RunWaterfall executes strict tier-ordered waterfall selection:
// Tier 1 (Muse Asia) is fully evaluated and attached/queued BEFORE any Tier 2
// (Ani-One Asia) watch pages are fetched.
//   - Verified Tier 1 hits short-circuit Tier 2 for those parts (zero Ani-One watch fetches).
//   - Existing Muse Asia part links are never touched or downgraded.
//   - Existing Ani-One Asia part links are eligible for Tier 1 (Muse Asia) promotion only.
//   - Partial multi-season coverage is supported (e.g. S1 Muse Asia, S2 Ani-One Asia).
func RunWaterfall(
	ctx context.Context,
	parts []WaterfallPart,
	matches []ScoredCandidate,
	hooks WaterfallHooks,
) (WaterfallOutcome, error) {
	out := WaterfallOutcome{
		Tier1SkipReasons: map[string]string{},
	}
	if len(parts) == 0 || len(matches) == 0 {
		return out, nil
	}

	infos := make([]PartInfo, 0, len(parts))
	partByID := make(map[string]WaterfallPart, len(parts))
	// Track per-part state:
	// - unlinked: needs any tier (Tier 1 first, fallback Tier 2)
	// - promotable: currently linked to Ani-One Asia; eligible for Tier 1 promotion ONLY
	// - protected: linked to Muse Asia (or other non-Ani-One); never touched
	unlinked := make(map[string]bool)
	promotable := make(map[string]bool)
	attached := make(map[string]bool)
	tier1Verified := make(map[string]bool) // partID -> true if a Tier 1 candidate passed VerdictVerified
	tier1RejectReason := make(map[string]string)

	for _, p := range parts {
		infos = append(infos, PartInfo{ID: p.ID, Label: p.Label, Order: p.Order, Total: p.Total})
		partByID[p.ID] = p
		if strings.TrimSpace(p.YouTubePlaylistID) == "" {
			unlinked[p.ID] = true
		} else if isAniOneAsiaChannel(p.YouTubeChannel) {
			promotable[p.ID] = true
		} else {
			attached[p.ID] = true
			if isMuseAsiaChannel(p.YouTubeChannel) {
				tier1Verified[p.ID] = true
			}
		}
	}

	if len(unlinked) == 0 && len(promotable) == 0 {
		return out, nil
	}

	// Partition matches by ChannelTier (1=Muse Asia, 2=Ani-One Asia, ...).
	byTier := map[int][]ScoredCandidate{}
	var tiers []int
	for _, m := range matches {
		if m.Score < WaterfallCandidateThreshold {
			continue
		}
		if _, ok := byTier[m.Item.ChannelTier]; !ok {
			tiers = append(tiers, m.Item.ChannelTier)
		}
		byTier[m.Item.ChannelTier] = append(byTier[m.Item.ChannelTier], m)
	}
	sort.Ints(tiers)

	// Helper to map a candidate to an eligible part for the current tier.
	// Tier 1 can target both unlinked and promotable (Ani-One) parts;
	// Tier 2+ can target unlinked parts ONLY (never overwriting Ani-One or Muse).
	eligibleForTier := func(partID string, tier int) bool {
		if attached[partID] {
			return false
		}
		if tier == 1 {
			return unlinked[partID] || promotable[partID]
		}
		return unlinked[partID] && !tier1Verified[partID]
	}

	hasAnyEligible := func(tier int) bool {
		for _, p := range parts {
			if eligibleForTier(p.ID, tier) {
				return true
			}
		}
		return false
	}

	type evaluated struct {
		cand         ScoredCandidate
		targetPartID string // "" for mega-playlist or ambiguous
		ambiguous    bool
		exactSeason  bool
		verdict      VerifyVerdict
		verifyReason string
	}

	var fetchedWatchCount int

	for _, tier := range tiers {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		// Short-circuit: if no parts remain eligible for this tier, do NOT fetch any watch pages!
		if !hasAnyEligible(tier) {
			continue
		}

		// Build season -> eligible parts map for this tier.
		eligBySeason := map[int][]WaterfallPart{}
		for _, p := range parts {
			if eligibleForTier(p.ID, tier) {
				sn := waterfallPartSeason(p.Label)
				eligBySeason[sn] = append(eligBySeason[sn], p)
			}
		}

		tierMatches := byTier[tier]
		cands := make([]evaluated, 0, len(tierMatches))
		for _, m := range tierMatches {
			if strings.TrimSpace(m.Item.FirstVideoID) == "" {
				continue
			}
			ev := evaluated{cand: m}
			switch {
			case m.Item.IsMega:
				ev.targetPartID = ""
			case m.Item.SeasonHint != nil:
				cs := eligBySeason[*m.Item.SeasonHint]
				if len(cs) == 1 {
					ev.targetPartID = cs[0].ID
					ev.exactSeason = true
				} else if len(cs) == 0 {
					// This season is already covered/verified or does not exist in eligible parts -> skip!
					continue
				} else {
					ev.ambiguous = true
				}
			case len(parts) == 1:
				if !eligibleForTier(parts[0].ID, tier) {
					continue
				}
				ev.targetPartID = parts[0].ID
				ev.exactSeason = true
			default:
				if cs := eligBySeason[1]; len(cs) == 1 {
					ev.targetPartID = cs[0].ID
				} else if len(cs) == 0 {
					// Season 1 already covered; if this isn't mega or season-tagged, it might still be a mega-playlist.
					// Keep only if multiple unlinked parts exist and video count > first part total.
					ev.ambiguous = true
				} else {
					ev.ambiguous = true
				}
			}
			cands = append(cands, ev)
		}

		if len(cands) == 0 {
			continue
		}

		// Sort within tier: score DESC, exact season match first, video_count DESC.
		sort.SliceStable(cands, func(i, j int) bool {
			if cands[i].cand.Score != cands[j].cand.Score {
				return cands[i].cand.Score > cands[j].cand.Score
			}
			if cands[i].exactSeason != cands[j].exactSeason {
				return cands[i].exactSeason
			}
			return cands[i].cand.Item.VideoCount > cands[j].cand.Item.VideoCount
		})
		if len(cands) > 6 {
			cands = cands[:6]
		}

		// Verify Episode 1 for candidates in THIS tier only.
		var viable []evaluated
		for _, ev := range cands {
			if ctx.Err() != nil {
				return out, ctx.Err()
			}
			if fetchedWatchCount > 0 && hooks.Pace != nil {
				hooks.Pace(ctx)
			}
			fetchedWatchCount++
			effectiveEnTag := ev.cand.Item.HasEnTag || IsBurnedInEnSubChannel(ev.cand.Item)
			vr, err := hooks.VerifyEpisode1(ctx, ev.cand.Item.FirstVideoID, effectiveEnTag)
			if err != nil {
				if errors.Is(err, ErrRateLimited) {
					return out, err
				}
				out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": error ("+ev.cand.Item.PlaylistID+")")
				continue
			}
			if vr.Verdict == VerdictRejected {
				out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": skipped ("+vr.Reason+")")
				if tier == 1 {
					reason := classifyRejectReason(vr)
					if ev.targetPartID != "" {
						tier1RejectReason[ev.targetPartID] = reason
					} else {
						for _, p := range parts {
							if unlinked[p.ID] && tier1RejectReason[p.ID] == "" {
								tier1RejectReason[p.ID] = reason
							}
						}
					}
				}
				continue
			}
			out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": "+string(vr.Verdict)+" ("+ev.cand.Item.PlaylistID+")")
			ev.verdict = vr.Verdict
			ev.verifyReason = vr.Reason
			if tier == 1 && vr.Verdict == VerdictVerified && ev.targetPartID != "" {
				tier1Verified[ev.targetPartID] = true
			}
			viable = append(viable, ev)
		}

		if len(viable) == 0 {
			continue
		}

		// Count competing verified high-confidence playlists in this tier per target.
		competing := map[string]int{}
		for _, ev := range viable {
			if ev.verdict == VerdictVerified && ev.cand.Score >= WaterfallAutoAttachThreshold && !ev.ambiguous {
				competing[ev.targetPartID]++
			}
		}

		queueItem := func(ev evaluated, reason string) {
			out.Queued = append(out.Queued, WaterfallQueuedCandidate{
				PartID:       ev.targetPartID,
				PlaylistID:   ev.cand.Item.PlaylistID,
				ChannelName:  ev.cand.Item.ChannelName,
				ChannelTier:  ev.cand.Item.ChannelTier,
				RawTitle:     ev.cand.Item.RawTitle,
				FirstVideoID: ev.cand.Item.FirstVideoID,
				VideoCount:   ev.cand.Item.VideoCount,
				Score:        ev.cand.Score,
				Reason:       reason,
			})
		}

		// Attach or queue within this tier before moving to the next tier.
		for _, ev := range viable {
			if ctx.Err() != nil {
				return out, ctx.Err()
			}
			if ev.targetPartID != "" && !eligibleForTier(ev.targetPartID, tier) {
				continue
			}
			if ev.verdict == VerdictASRPending {
				queueItem(ev, "asr_pending")
				continue
			}
			if ev.cand.Score < WaterfallAutoAttachThreshold {
				queueItem(ev, "ambiguous_score")
				continue
			}
			if ev.ambiguous {
				queueItem(ev, "ambiguous_season_mapping")
				continue
			}
			if competing[ev.targetPartID] > 1 {
				queueItem(ev, "competing_playlists")
				continue
			}

			if hooks.Pace != nil {
				hooks.Pace(ctx)
			}
			plRes, err := hooks.ResolvePlaylist(ctx, ev.cand.Item.PlaylistID)
			if err != nil || len(plRes.Episodes) == 0 {
				continue
			}
			channelName := strings.TrimSpace(plRes.Channel)
			if channelName == "" {
				channelName = ev.cand.Item.ChannelName
			}

			if ev.cand.Item.IsMega || (len(parts) > 1 && IsMegaPlaylist(plRes.Episodes, infos)) {
				groups := DistributeEpisodes(plRes.Episodes, infos)
				kept := make([]PlaylistGroup, 0, len(groups))
				promotedAny := false
				for _, g := range groups {
					if !eligibleForTier(g.PartID, tier) || len(g.Episodes) == 0 {
						continue
					}
					kept = append(kept, g)
					if tier == 1 && promotable[g.PartID] {
						promotedAny = true
					}
				}
				if len(kept) == 0 {
					if len(groups) == 0 {
						queueItem(ev, "ambiguous_season_mapping")
					}
					continue
				}
				out.Attachments = append(out.Attachments, WaterfallAttachment{
					PlaylistID:  ev.cand.Item.PlaylistID,
					ChannelName: channelName,
					ChannelTier: tier,
					Promoted:    promotedAny,
					Groups:      kept,
				})
				for _, g := range kept {
					attached[g.PartID] = true
					delete(unlinked, g.PartID)
					delete(promotable, g.PartID)
					if tier == 1 {
						tier1Verified[g.PartID] = true
					} else {
						out.Tier1SkipReasons[g.PartID] = tier1FallbackReason(g.PartID, tier1RejectReason, byTier[1])
					}
				}
				continue
			}

			part, ok := partByID[ev.targetPartID]
			if !ok {
				queueItem(ev, "ambiguous_season_mapping")
				continue
			}
			eps := plRes.Episodes
			if part.Total != nil && *part.Total > 0 {
				filtered := make([]Episode, 0, len(eps))
				for _, ep := range eps {
					if ep.EpisodeNum <= *part.Total {
						filtered = append(filtered, ep)
					}
				}
				if len(filtered) == 0 {
					queueItem(ev, "ambiguous_season_mapping")
					continue
				}
				eps = filtered
			}
			wasPromoted := tier == 1 && promotable[part.ID]
			out.Attachments = append(out.Attachments, WaterfallAttachment{
				PlaylistID:  ev.cand.Item.PlaylistID,
				ChannelName: channelName,
				ChannelTier: tier,
				Promoted:    wasPromoted,
				Groups:      []PlaylistGroup{{PartID: part.ID, Episodes: eps}},
			})
			attached[part.ID] = true
			delete(unlinked, part.ID)
			delete(promotable, part.ID)
			if tier == 1 {
				tier1Verified[part.ID] = true
			} else {
				out.Tier1SkipReasons[part.ID] = tier1FallbackReason(part.ID, tier1RejectReason, byTier[1])
			}
		}
	}

	return out, nil
}

func tier1FallbackReason(partID string, rejectReasons map[string]string, tier1Matches []ScoredCandidate) string {
	if r := rejectReasons[partID]; r != "" {
		return r
	}
	if len(tier1Matches) == 0 {
		return "not in catalog"
	}
	return "missing season"
}
