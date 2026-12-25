package scanner

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/youtube"
)

const (
	ytAutoAttachThreshold = 0.90
	ytCandidateThreshold  = 0.75
	ytCatalogStaleAfter   = 7 * 24 * time.Hour
)

var rePartSeasonNum = regexp.MustCompile(`(?i)\bseason\s*(\d{1,2})\b`)

// YouTubeCatalogStatusPayload is returned by GET /api/v1/youtube/catalog/status.
type YouTubeCatalogStatusPayload struct {
	Enabled              bool                          `json:"enabled"`
	IncludeIndiaChannels bool                          `json:"includeIndiaChannels"`
	LastSyncAt           string                        `json:"lastSyncAt"`
	Running              bool                          `json:"running"`
	LastError            string                        `json:"lastError,omitempty"`
	Channels             []service.ChannelCatalogCount `json:"channels"`
}

// DiscoverMediaResult summarizes Stage 2 YouTube discovery for one Anime entry.
type DiscoverMediaResult struct {
	MediaID     string `json:"mediaId"`
	LinkedParts int    `json:"linkedParts"`
	LinkedEps   int    `json:"linkedEps"`
	QueuedCount int    `json:"queuedCount"`
	Skipped     string `json:"skipped,omitempty"`
}

func (s *Scanner) ytDiscoveryEnabled() bool {
	return s.prefGet("yt_discovery_enabled", "true") == "true"
}

func (s *Scanner) ytIncludeIndia() bool {
	return s.prefGet("yt_include_india_channels", "false") == "true"
}

// UpdateYouTubeConfig persists YouTube auto-discovery settings.
func (s *Scanner) UpdateYouTubeConfig(enabled, includeIndia *bool) (YouTubeCatalogStatusPayload, error) {
	if enabled != nil {
		if err := s.prefSet("yt_discovery_enabled", fmt.Sprintf("%t", *enabled)); err != nil {
			return YouTubeCatalogStatusPayload{}, err
		}
	}
	if includeIndia != nil {
		if err := s.prefSet("yt_include_india_channels", fmt.Sprintf("%t", *includeIndia)); err != nil {
			return YouTubeCatalogStatusPayload{}, err
		}
	}
	return s.YouTubeCatalogStatus()
}

// YouTubeCatalogStatus reports current catalog sync state and per-channel counts.
func (s *Scanner) YouTubeCatalogStatus() (YouTubeCatalogStatusPayload, error) {
	counts, err := s.svc.YouTubeCatalogCounts()
	if err != nil {
		return YouTubeCatalogStatusPayload{}, err
	}
	s.ytMu.Lock()
	running := s.ytSyncRunning
	lastErr := s.ytSyncLastErr
	s.ytMu.Unlock()
	return YouTubeCatalogStatusPayload{
		Enabled:              s.ytDiscoveryEnabled(),
		IncludeIndiaChannels: s.ytIncludeIndia(),
		LastSyncAt:           s.prefGet("yt_catalog_last_sync_at", ""),
		Running:              running,
		LastError:            lastErr,
		Channels:             counts,
	}, nil
}

// StartYouTubeCatalogSync launches a single-flight background catalog sync.
func (s *Scanner) StartYouTubeCatalogSync() (bool, error) {
	s.ytMu.Lock()
	if s.ytSyncRunning {
		s.ytMu.Unlock()
		return false, nil
	}
	s.ytSyncRunning = true
	s.ytSyncLastErr = ""
	s.ytMu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		err := s.syncYouTubeCatalogInternal(ctx)
		s.ytMu.Lock()
		s.ytSyncRunning = false
		if err != nil {
			s.ytSyncLastErr = err.Error()
		}
		s.ytMu.Unlock()
	}()
	return true, nil
}

// SyncYouTubeCatalog runs a synchronous single-flight catalog sync (used by tests and routine scans).
func (s *Scanner) SyncYouTubeCatalog(ctx context.Context) error {
	s.ytMu.Lock()
	if s.ytSyncRunning {
		s.ytMu.Unlock()
		return nil
	}
	s.ytSyncRunning = true
	s.ytSyncLastErr = ""
	s.ytMu.Unlock()
	defer func() {
		s.ytMu.Lock()
		s.ytSyncRunning = false
		s.ytMu.Unlock()
	}()
	err := s.syncYouTubeCatalogInternal(ctx)
	if err != nil {
		s.ytMu.Lock()
		s.ytSyncLastErr = err.Error()
		s.ytMu.Unlock()
	}
	return err
}

func (s *Scanner) syncYouTubeCatalogInternal(ctx context.Context) error {
	if s.yt == nil || s.svc == nil {
		return nil
	}
	channels := youtube.ActiveChannels(s.ytIncludeIndia())
	var anySuccess bool
	var firstErr error
	for idx, ch := range channels {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if idx > 0 && !s.disablePacing {
			s.paceYouTube(ctx)
		}
		items, err := s.yt.FetchChannelCatalog(ctx, ch)
		if err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("%s: %w", ch.Name, err)
			}
			// Preserve existing cached rows on error/429.
			if errors.Is(err, youtube.ErrRateLimited) {
				break
			}
			continue
		}
		if len(items) > 0 {
			if err := s.svc.UpsertYouTubeCatalogChannel(ch.ID, items); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			anySuccess = true
		}
	}
	if anySuccess {
		_ = s.prefSet("yt_catalog_last_sync_at", models.NowISO())
	}
	return firstErr
}

func (s *Scanner) paceYouTube(ctx context.Context) {
	if s.disablePacing {
		return
	}
	t := time.NewTimer(1500 * time.Millisecond)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

func (s *Scanner) catalogIsStale() bool {
	raw := strings.TrimSpace(s.prefGet("yt_catalog_last_sync_at", ""))
	if raw == "" {
		return true
	}
	ts, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		ts, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			return true
		}
	}
	return time.Since(ts) > ytCatalogStaleAfter
}

func partSeasonNum(label string) int {
	if m := rePartSeasonNum.FindStringSubmatch(label); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
			return n
		}
	}
	return 1
}

func catalogMatchScore(queryTitles []string, item youtube.CatalogPlaylist) float64 {
	targets := []string{item.CleanTitle}
	if item.AltTitle != "" {
		targets = append(targets, item.AltTitle)
	}
	best := 0.0
	for _, q := range queryTitles {
		if strings.TrimSpace(q) == "" {
			continue
		}
		sc := SimilarityScore(q, targets...)
		if sc > best {
			best = sc
		}
	}
	return best
}

type scoredCatalogMatch struct {
	item         youtube.CatalogPlaylist
	score        float64
	verdict      youtube.VerifyVerdict
	verifyReason string
	targetPartID string // "" when targeting multi-part mega-playlist or ambiguous
	ambiguous    bool
}

// DiscoverYouTubeForMedia executes Stage 2 local catalog matching + Ep 1
// verification + two-tier auto-attach / Review Queue routing for one Anime.
func (s *Scanner) DiscoverYouTubeForMedia(ctx context.Context, mediaID string) (DiscoverMediaResult, error) {
	res := DiscoverMediaResult{MediaID: mediaID}
	if s.yt == nil || s.svc == nil {
		res.Skipped = "youtube_unavailable"
		return res, nil
	}
	entry, err := s.svc.GetMedia(mediaID)
	if err != nil {
		return res, err
	}
	if entry.Category != models.CategoryAnime {
		res.Skipped = "not_anime"
		return res, nil
	}
	if len(entry.Parts) == 0 {
		res.Skipped = "no_parts"
		return res, nil
	}

	unlinkedParts := make([]models.MediaPart, 0, len(entry.Parts))
	for _, p := range entry.Parts {
		if strings.TrimSpace(p.YouTubePlaylistID) == "" {
			unlinkedParts = append(unlinkedParts, p)
		}
	}
	if len(unlinkedParts) == 0 {
		res.Skipped = "already_linked"
		return res, nil
	}

	catalog, err := s.svc.ListYouTubeCatalog(s.ytIncludeIndia())
	if err != nil {
		return res, err
	}
	if len(catalog) == 0 {
		res.Skipped = "empty_catalog"
		return res, nil
	}

	dismissed, err := s.svc.DismissedYouTubePlaylistIDs(mediaID)
	if err != nil {
		return res, err
	}

	queryTitles := make([]string, 0, 1+len(entry.AltTitles))
	queryTitles = append(queryTitles, entry.Title)
	queryTitles = append(queryTitles, entry.AltTitles...)

	// 1. Local in-memory similarity match (< 50 ms, zero network).
	var matches []scoredCatalogMatch
	for _, item := range catalog {
		if dismissed[item.PlaylistID] {
			continue
		}
		sc := catalogMatchScore(queryTitles, item)
		if sc >= ytCandidateThreshold {
			matches = append(matches, scoredCatalogMatch{item: item, score: sc})
		}
	}
	if len(matches) == 0 {
		return res, nil
	}

	// Sort by channel priority tier ASC, then score DESC, then video count DESC.
	sort.SliceStable(matches, func(i, j int) bool {
		if matches[i].item.ChannelTier != matches[j].item.ChannelTier {
			return matches[i].item.ChannelTier < matches[j].item.ChannelTier
		}
		if matches[i].score != matches[j].score {
			return matches[i].score > matches[j].score
		}
		return matches[i].item.VideoCount > matches[j].item.VideoCount
	})
	// Cap watch-page verifications per anime to keep latency & outbound calls bounded.
	if len(matches) > 8 {
		matches = matches[:8]
	}

	// 2. Verify Episode 1 for each matched candidate (paced 1.5s).
	var viable []scoredCatalogMatch
	for idx, m := range matches {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		if strings.TrimSpace(m.item.FirstVideoID) == "" {
			continue
		}
		if idx > 0 {
			s.paceYouTube(ctx)
		}
		vr, err := s.yt.VerifyFirstEpisode(ctx, m.item.FirstVideoID, m.item.HasEnTag)
		if err != nil {
			if errors.Is(err, youtube.ErrRateLimited) {
				return res, err
			}
			continue
		}
		if vr.Verdict == youtube.VerdictRejected {
			continue
		}
		m.verdict = vr.Verdict
		m.verifyReason = vr.Reason
		viable = append(viable, m)
	}
	if len(viable) == 0 {
		return res, nil
	}

	// Build season -> unlinked parts map for target assignment.
	unlinkedBySeason := map[int][]models.MediaPart{}
	for _, p := range unlinkedParts {
		sn := partSeasonNum(p.Label)
		unlinkedBySeason[sn] = append(unlinkedBySeason[sn], p)
	}

	for i := range viable {
		m := &viable[i]
		switch {
		case m.item.IsMega:
			m.targetPartID = "" // mega-playlist spans entry parts
		case m.item.SeasonHint != nil:
			cands := unlinkedBySeason[*m.item.SeasonHint]
			if len(cands) == 1 {
				m.targetPartID = cands[0].ID
			} else {
				m.ambiguous = true
			}
		case len(entry.Parts) == 1:
			m.targetPartID = entry.Parts[0].ID
		default:
			// Multi-part anime without explicit SeasonHint or Full Series tag:
			// could be Season 1 or a mega-playlist.
			if cands := unlinkedBySeason[1]; len(cands) == 1 {
				m.targetPartID = cands[0].ID
			} else {
				m.ambiguous = true
			}
		}
	}

	// Detect competing verified playlists in the SAME channel_tier for the same target.
	type tierTarget struct {
		tier   int
		target string
	}
	verifiedCount := map[tierTarget]int{}
	for _, m := range viable {
		if m.verdict == youtube.VerdictVerified && m.score >= ytAutoAttachThreshold && !m.ambiguous {
			verifiedCount[tierTarget{tier: m.item.ChannelTier, target: m.targetPartID}]++
		}
	}

	infos := make([]youtube.PartInfo, 0, len(entry.Parts))
	partByID := map[string]models.MediaPart{}
	for _, p := range entry.Parts {
		infos = append(infos, youtube.PartInfo{ID: p.ID, Label: p.Label, Order: p.Order, Total: p.Total})
		partByID[p.ID] = p
	}
	attachedParts := map[string]bool{}
	for _, p := range entry.Parts {
		if strings.TrimSpace(p.YouTubePlaylistID) != "" {
			attachedParts[p.ID] = true
		}
	}

	queueCandidate := func(m scoredCatalogMatch, reason string) {
		_ = s.svc.UpsertYouTubeCandidate(service.YouTubeCandidate{
			MediaID:      entry.ID,
			PartID:       m.targetPartID,
			PlaylistID:   m.item.PlaylistID,
			ChannelName:  m.item.ChannelName,
			RawTitle:     m.item.RawTitle,
			FirstVideoID: m.item.FirstVideoID,
			VideoCount:   m.item.VideoCount,
			Score:        m.score,
			Reason:       reason,
		})
		res.QueuedCount++
	}

	// 3. Two-tier routing: Auto-Attach vs Review Queue.
	for _, m := range viable {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		if m.targetPartID != "" && attachedParts[m.targetPartID] {
			continue
		}
		if m.verdict == youtube.VerdictASRPending {
			queueCandidate(m, "asr_pending")
			continue
		}
		if m.score < ytAutoAttachThreshold {
			queueCandidate(m, "ambiguous_score")
			continue
		}
		if m.ambiguous {
			queueCandidate(m, "ambiguous_season_mapping")
			continue
		}
		if verifiedCount[tierTarget{tier: m.item.ChannelTier, target: m.targetPartID}] > 1 {
			queueCandidate(m, "competing_playlists")
			continue
		}

		// High-confidence, verified, unambiguous -> resolve full playlist & attach.
		s.paceYouTube(ctx)
		plRes, err := s.yt.ResolvePlaylist(ctx, m.item.PlaylistID)
		if err != nil || len(plRes.Episodes) == 0 {
			continue
		}
		channelName := plRes.Channel
		if strings.TrimSpace(channelName) == "" {
			channelName = m.item.ChannelName
		}

		convertEps := func(eps []youtube.Episode) []models.PartEpisode {
			out := make([]models.PartEpisode, 0, len(eps))
			for _, ep := range eps {
				out = append(out, models.PartEpisode{
					EpisodeNum:     ep.EpisodeNum,
					Title:          ep.Title,
					YouTubeVideoID: ep.VideoID,
					DurationSec:    ep.DurationSec,
				})
			}
			return out
		}

		if m.item.IsMega || (len(entry.Parts) > 1 && youtube.IsMegaPlaylist(plRes.Episodes, infos)) {
			groups := youtube.DistributeEpisodes(plRes.Episodes, infos)
			if len(groups) == 0 {
				queueCandidate(m, "ambiguous_season_mapping")
				continue
			}
			linkedAny := false
			for _, g := range groups {
				if attachedParts[g.PartID] || len(g.Episodes) == 0 {
					continue
				}
				if _, err := s.svc.UpsertYouTubeEpisodes(g.PartID, m.item.PlaylistID, channelName, convertEps(g.Episodes)); err != nil {
					continue
				}
				attachedParts[g.PartID] = true
				res.LinkedParts++
				res.LinkedEps += len(g.Episodes)
				linkedAny = true
			}
			if linkedAny {
				s.svc.ApproveYouTubeCandidateByPlaylist(entry.ID, m.item.PlaylistID)
			}
			continue
		}

		// Single-part or single-season match.
		part, ok := partByID[m.targetPartID]
		if !ok {
			queueCandidate(m, "ambiguous_season_mapping")
			continue
		}
		// Guard against season numbering mismatch (e.g., "Episode 26 (S2E01)" into a 12-ep part).
		eps := convertEps(plRes.Episodes)
		if part.Total != nil && *part.Total > 0 {
			filtered := make([]models.PartEpisode, 0, len(eps))
			for _, ep := range eps {
				if ep.EpisodeNum <= *part.Total {
					filtered = append(filtered, ep)
				}
			}
			if len(filtered) == 0 {
				queueCandidate(m, "ambiguous_season_mapping")
				continue
			}
			eps = filtered
		}
		if _, err := s.svc.UpsertYouTubeEpisodes(part.ID, m.item.PlaylistID, channelName, eps); err != nil {
			continue
		}
		attachedParts[part.ID] = true
		res.LinkedParts++
		res.LinkedEps += len(eps)
		s.svc.ApproveYouTubeCandidateByPlaylist(entry.ID, m.item.PlaylistID)
	}

	return res, nil
}

// runYouTubeDiscoveryStage2 runs after Stage 1 metadata scanning completes.
func (s *Scanner) runYouTubeDiscoveryStage2(ctx context.Context) {
	if s.yt == nil || s.svc == nil || !s.ytDiscoveryEnabled() {
		return
	}
	if s.catalogIsStale() {
		if err := s.SyncYouTubeCatalog(ctx); err != nil {
			if errors.Is(err, youtube.ErrRateLimited) {
				return
			}
		}
	}
	boot, err := s.svc.Bootstrap()
	if err != nil {
		return
	}
	for _, e := range boot.Entries {
		if ctx.Err() != nil {
			return
		}
		if e.Category != models.CategoryAnime || !isActiveSectionForSmartScan(e.SectionID, e.IsRewatch) {
			continue
		}
		hasUnlinked := false
		for _, p := range e.Parts {
			if strings.TrimSpace(p.YouTubePlaylistID) == "" {
				hasUnlinked = true
				break
			}
		}
		if !hasUnlinked {
			continue
		}
		r, err := s.DiscoverYouTubeForMedia(ctx, e.ID)
		if err != nil {
			if errors.Is(err, youtube.ErrRateLimited) {
				return
			}
			continue
		}
		if r.LinkedParts > 0 {
			s.addChangeLog(fmt.Sprintf("%s: auto-linked %d YouTube part(s) (%d eps)", e.Title, r.LinkedParts, r.LinkedEps))
		} else if r.QueuedCount > 0 {
			s.addChangeLog(fmt.Sprintf("%s: queued %d YouTube match(es) for review", e.Title, r.QueuedCount))
		}
	}
}
