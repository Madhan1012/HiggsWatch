package youtube

import (
	"context"
	"errors"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	WaterfallAutoAttachThreshold = 0.90
	WaterfallCandidateThreshold  = 0.75
	verifyCacheTTL               = 21 * 24 * time.Hour
)

var reWaterfallSeasonNum = regexp.MustCompile(`(?i)\bseason\s*(\d{1,2})\b`)

// WaterfallPart describes one Anime part's current YouTube linkage state.
type WaterfallPart struct {
	ID                  string
	Label               string
	Order               int
	Total               *int
	YouTubePlaylistID   string
	YouTubeChannel      string
	YouTubeSourceLocked bool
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

// WaterfallHooks injects pacing, Episode 1/2 verification, playlist resolution, and cache callbacks.
type WaterfallHooks struct {
	Pace                   func(ctx context.Context)
	VerifyEpisode1         func(ctx context.Context, videoID string, hasEnTag bool) (VerifyResult, error)
	VerifyEpisode2Playable func(ctx context.Context, videoID string) (PlayabilityCheckResult, error)
	ResolvePlaylist        func(ctx context.Context, playlistID string) (PlaylistResult, error)
	OnVerifyOutcome        func(playlistID, ep1Status string)
}

func isCachedDeadStatus(status, verifiedAt string) bool {
	switch status {
	case "unplayable", "members_only", "dub_rejected":
	default:
		return false
	}
	if strings.TrimSpace(verifiedAt) == "" {
		return false
	}
	ts, err := time.Parse(time.RFC3339Nano, verifiedAt)
	if err != nil {
		ts, err = time.Parse(time.RFC3339, verifiedAt)
		if err != nil {
			return false
		}
	}
	return time.Since(ts) < verifyCacheTTL
}

func classifyCacheStatus(vr VerifyResult) string {
	if vr.Verdict == VerdictVerified {
		return "ok"
	}
	r := strings.ToLower(vr.Reason)
	switch {
	case strings.Contains(r, "member") || strings.Contains(r, "ultra") || strings.Contains(r, "login_required"):
		return "members_only"
	case strings.HasPrefix(r, "unplayable:"):
		return "unplayable"
	case r == "rejected_ep1_title" || r == "non_ja_audio_asr" || r == "unverified_audio_or_sub":
		return "dub_rejected"
	default:
		return ""
	}
}

// CheckCoverageFloor evaluates whether a playlist's mapped episode count meets
// the minimum coverage floor for auto-attaching to a part.
//   - 1-episode samplers (when part total is unknown or > 1) are dropped completely.
//   - When partTotal >= 6, requires at least max(3, ceil(25% of partTotal)) episodes;
//     otherwise returns (false, false) so callers queue it as sparse_coverage.
func CheckCoverageFloor(mappedCount int, partTotal *int) (meetsFloor bool, dropSampler bool) {
	if mappedCount <= 1 && (partTotal == nil || *partTotal > 1) {
		return false, true
	}
	if partTotal != nil && *partTotal >= 6 {
		floor := int(math.Ceil(float64(*partTotal) * 0.25))
		if floor < 3 {
			floor = 3
		}
		if mappedCount < floor {
			return false, false
		}
	}
	return true, false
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
		if p.YouTubeSourceLocked && strings.TrimSpace(p.YouTubePlaylistID) != "" {
			attached[p.ID] = true
			continue
		}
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
			// Honor 21-day negative verification cache to skip dead/members-only watch fetches.
			if isCachedDeadStatus(ev.cand.Item.Ep1Status, ev.cand.Item.VerifiedAt) {
				out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": skipped (cached_"+ev.cand.Item.Ep1Status+")")
				if tier == 1 {
					if ev.targetPartID != "" {
						tier1RejectReason[ev.targetPartID] = ev.cand.Item.Ep1Status
					} else {
						for _, p := range parts {
							if unlinked[p.ID] && tier1RejectReason[p.ID] == "" {
								tier1RejectReason[p.ID] = ev.cand.Item.Ep1Status
							}
						}
					}
				}
				continue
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
			if hooks.OnVerifyOutcome != nil {
				if st := classifyCacheStatus(vr); st != "" {
					hooks.OnVerifyOutcome(ev.cand.Item.PlaylistID, st)
				}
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

			// Episode 2 spot-check probe: catch free-Ep-1 / paywalled-Ep-2+ (ULTRA / members-only) playlists.
			if len(plRes.Episodes) > 1 && hooks.VerifyEpisode2Playable != nil {
				ep2ID := plRes.Episodes[1].VideoID
				if validVideoID(ep2ID) {
					if hooks.Pace != nil {
						hooks.Pace(ctx)
					}
					pRes, perr := hooks.VerifyEpisode2Playable(ctx, ep2ID)
					if perr != nil {
						if errors.Is(perr, ErrRateLimited) {
							return out, perr
						}
					} else if !pRes.Playable {
						reasonTag := "ep2_unplayable"
						cacheStatus := "unplayable"
						if pRes.IsMembersOnly {
							reasonTag = "ep2_members_only"
							cacheStatus = "members_only"
						}
						if hooks.OnVerifyOutcome != nil {
							hooks.OnVerifyOutcome(ev.cand.Item.PlaylistID, cacheStatus)
						}
						out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": skipped ("+reasonTag+")")
						if tier == 1 {
							if ev.targetPartID != "" {
								tier1RejectReason[ev.targetPartID] = reasonTag
								delete(tier1Verified, ev.targetPartID)
							} else {
								for _, p := range parts {
									if unlinked[p.ID] {
										tier1RejectReason[p.ID] = reasonTag
										delete(tier1Verified, p.ID)
									}
								}
							}
						}
						continue
					}
				}
			}

			channelName := strings.TrimSpace(plRes.Channel)
			if channelName == "" {
				channelName = ev.cand.Item.ChannelName
			}

			if ev.cand.Item.IsMega || (len(parts) > 1 && IsMegaPlaylist(plRes.Episodes, infos)) {
				groups := DistributeEpisodes(plRes.Episodes, infos)
				kept := make([]PlaylistGroup, 0, len(groups))
				promotedAny := false
				hadSparse := false
				for _, g := range groups {
					if !eligibleForTier(g.PartID, tier) || len(g.Episodes) == 0 {
						continue
					}
					part := partByID[g.PartID]
					okFloor, dropSampler := CheckCoverageFloor(len(g.Episodes), part.Total)
					if dropSampler {
						out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": skipped (1ep_sampler)")
						continue
					}
					if !okFloor {
						hadSparse = true
						continue
					}
					kept = append(kept, g)
					if tier == 1 && promotable[g.PartID] {
						promotedAny = true
					}
				}
				if len(kept) == 0 {
					if hadSparse {
						out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": queued (sparse_coverage)")
						queueItem(ev, "sparse_coverage")
					} else if len(groups) == 0 {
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
			okFloor, dropSampler := CheckCoverageFloor(len(eps), part.Total)
			if dropSampler {
				out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": skipped (1ep_sampler)")
				if tier == 1 {
					delete(tier1Verified, part.ID)
					tier1RejectReason[part.ID] = "1ep_sampler"
				}
				continue
			}
			if !okFloor {
				out.DebugTrace = append(out.DebugTrace, traceChannelTag(ev.cand.Item.ChannelName)+": queued (sparse_coverage)")
				if tier == 1 {
					delete(tier1Verified, part.ID)
					tier1RejectReason[part.ID] = "sparse_coverage"
				}
				queueItem(ev, "sparse_coverage")
				continue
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
