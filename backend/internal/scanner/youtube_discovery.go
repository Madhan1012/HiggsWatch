package scanner

import (
	"context"
	"errors"
	"fmt"
	"runtime/debug"
	"strings"
	"time"

	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/youtube"
)

const (
	ytCandidateThreshold = 0.75
	ytCatalogStaleAfter  = 7 * 24 * time.Hour
)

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
	MediaID     string   `json:"mediaId"`
	LinkedParts int      `json:"linkedParts"`
	LinkedEps   int      `json:"linkedEps"`
	QueuedCount int      `json:"queuedCount"`
	Skipped     string   `json:"skipped,omitempty"`
	DebugTrace  []string `json:"debugTrace,omitempty"`
}

// YouTubeCatalogPreviewMatch is one local catalog hit returned by POST /api/v1/youtube/catalog/preview.
type YouTubeCatalogPreviewMatch struct {
	PlaylistID  string  `json:"playlistId"`
	ChannelName string  `json:"channelName"`
	ChannelTier int     `json:"channelTier"`
	RawTitle    string  `json:"rawTitle"`
	SeasonHint  *int    `json:"seasonHint,omitempty"`
	IsMega      bool    `json:"isMega,omitempty"`
	VideoCount  int     `json:"videoCount"`
	Score       float64 `json:"score"`
}

// YouTubeCatalogPreviewResult is a zero-network local catalog preview for the Add Entry modal.
type YouTubeCatalogPreviewResult struct {
	PrimaryChannel string                       `json:"primaryChannel,omitempty"`
	MatchedSeasons int                          `json:"matchedSeasons"`
	Matches        []YouTubeCatalogPreviewMatch `json:"matches"`
}

// PreviewYouTubeCatalog performs an instant (0 ms, zero-network) SQLite catalog
// lookup for a candidate title + altTitles during Add Entry creation.
func (s *Scanner) PreviewYouTubeCatalog(title string, altTitles []string, partsCount int) (YouTubeCatalogPreviewResult, error) {
	out := YouTubeCatalogPreviewResult{Matches: []YouTubeCatalogPreviewMatch{}}
	if s.svc == nil {
		return out, nil
	}
	queryTitles := make([]string, 0, 1+len(altTitles))
	if t := strings.TrimSpace(title); t != "" {
		queryTitles = append(queryTitles, t)
	}
	for _, a := range altTitles {
		if t := strings.TrimSpace(a); t != "" {
			queryTitles = append(queryTitles, t)
		}
	}
	if len(queryTitles) == 0 {
		return out, nil
	}
	catalog, err := s.svc.ListYouTubeCatalog(s.ytIncludeIndia())
	if err != nil {
		return out, err
	}
	bestTier := 99
	seasons := map[int]bool{}
	hasMega := false
	for _, item := range catalog {
		if item.Ep1Status == "unplayable" || item.Ep1Status == "members_only" || item.Ep1Status == "dub_rejected" {
			continue
		}
		sc := catalogMatchScore(queryTitles, item)
		if sc < ytCandidateThreshold {
			continue
		}
		if item.ChannelTier < bestTier {
			bestTier = item.ChannelTier
			out.PrimaryChannel = item.ChannelName
		}
		out.Matches = append(out.Matches, YouTubeCatalogPreviewMatch{
			PlaylistID:  item.PlaylistID,
			ChannelName: item.ChannelName,
			ChannelTier: item.ChannelTier,
			RawTitle:    item.RawTitle,
			SeasonHint:  item.SeasonHint,
			IsMega:      item.IsMega,
			VideoCount:  item.VideoCount,
			Score:       sc,
		})
		if item.IsMega {
			hasMega = true
		} else if item.SeasonHint != nil && *item.SeasonHint > 0 {
			seasons[*item.SeasonHint] = true
		} else {
			seasons[1] = true
		}
		if len(out.Matches) >= 8 {
			break
		}
	}
	if len(out.Matches) > 0 {
		if hasMega && partsCount > 1 {
			out.MatchedSeasons = partsCount
		} else if len(seasons) > 0 {
			out.MatchedSeasons = len(seasons)
		} else {
			out.MatchedSeasons = 1
		}
	}
	return out, nil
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

// StartYouTubeCatalogSync launches a single-flight incremental background catalog sync.
func (s *Scanner) StartYouTubeCatalogSync() (bool, error) {
	return s.StartYouTubeCatalogSyncWithMode(false)
}

// StartYouTubeCatalogSyncWithMode launches a single-flight background catalog sync.
// When full is true, every channel is paginated deeply and stale rows are pruned.
func (s *Scanner) StartYouTubeCatalogSyncWithMode(full bool) (bool, error) {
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
		err := s.syncYouTubeCatalogInternal(ctx, full)
		s.ytMu.Lock()
		s.ytSyncRunning = false
		if err != nil {
			s.ytSyncLastErr = err.Error()
		}
		s.ytMu.Unlock()
	}()
	return true, nil
}

// SyncYouTubeCatalog runs a synchronous single-flight catalog sync (incremental when cached).
func (s *Scanner) SyncYouTubeCatalog(ctx context.Context) error {
	return s.SyncYouTubeCatalogWithMode(ctx, false)
}

// SyncYouTubeCatalogWithMode runs a synchronous single-flight catalog sync.
func (s *Scanner) SyncYouTubeCatalogWithMode(ctx context.Context, full bool) error {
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
	err := s.syncYouTubeCatalogInternal(ctx, full)
	if err != nil {
		s.ytMu.Lock()
		s.ytSyncLastErr = err.Error()
		s.ytMu.Unlock()
	}
	return err
}

func (s *Scanner) syncYouTubeCatalogInternal(ctx context.Context, full bool) error {
	if s.yt == nil || s.svc == nil {
		return nil
	}
	if inCD, until := s.IsProviderInCooldown("youtube"); inCD {
		return fmt.Errorf("youtube paused until %s", until.Format("15:04 UTC"))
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
		var syncOpts youtube.CatalogSyncOptions
		pruneMissing := true
		if !full {
			if existing, err := s.svc.ExistingYouTubeCatalogIDs(ch.ID); err == nil && len(existing) > 0 {
				syncOpts = youtube.CatalogSyncOptions{
					Incremental: true,
					ExistingIDs: existing,
				}
				pruneMissing = false
			}
		}
		items, err := s.yt.FetchChannelCatalogWithOpts(ctx, ch, syncOpts)
		if err != nil {
			if firstErr == nil {
				firstErr = fmt.Errorf("%s: %w", ch.Name, err)
			}
			// Preserve existing cached rows on error/429 and trip 60m YouTube cooldown.
			if errors.Is(err, youtube.ErrRateLimited) {
				s.TripProviderCooldown("youtube", 3600)
				break
			}
			continue
		}
		if len(items) > 0 {
			if err := s.svc.UpsertYouTubeCatalogChannelWithMode(ch.ID, items, pruneMissing); err != nil {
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
	t := time.NewTimer(3500 * time.Millisecond)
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

// DiscoverYouTubeForMedia executes Stage 2 local catalog matching + strict
// Tier 1 (Muse Asia) -> Tier 2 (Ani-One Asia) waterfall verification & routing.
func (s *Scanner) DiscoverYouTubeForMedia(ctx context.Context, mediaID string) (DiscoverMediaResult, error) {
	return s.DiscoverYouTubeForMediaWithDebug(ctx, mediaID, false)
}

// DiscoverYouTubeForMediaWithDebug executes Stage 2 YouTube discovery and
// optionally attaches a per-tier decision trace when includeDebug is true.
func (s *Scanner) DiscoverYouTubeForMediaWithDebug(ctx context.Context, mediaID string, includeDebug bool) (DiscoverMediaResult, error) {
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

	wfParts := make([]youtube.WaterfallPart, 0, len(entry.Parts))
	hasEligible := false
	for _, p := range entry.Parts {
		wfParts = append(wfParts, youtube.WaterfallPart{
			ID:                  p.ID,
			Label:               p.Label,
			Order:               p.Order,
			Total:               p.Total,
			YouTubePlaylistID:   p.YouTubePlaylistID,
			YouTubeChannel:      p.YouTubeChannel,
			YouTubeSourceLocked: p.YouTubeSourceLocked,
		})
		if p.YouTubeSourceLocked && strings.TrimSpace(p.YouTubePlaylistID) != "" {
			continue
		}
		if strings.TrimSpace(p.YouTubePlaylistID) == "" || strings.EqualFold(strings.TrimSpace(p.YouTubeChannel), "Ani-One Asia") {
			hasEligible = true
		}
	}
	if !hasEligible {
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
	var matches []youtube.ScoredCandidate
	for _, item := range catalog {
		if dismissed[item.PlaylistID] {
			continue
		}
		sc := catalogMatchScore(queryTitles, item)
		if sc >= ytCandidateThreshold {
			matches = append(matches, youtube.ScoredCandidate{Item: item, Score: sc})
		}
	}
	if len(matches) == 0 {
		return res, nil
	}

	// 2. Run strict Tier 1 (Muse Asia) -> Tier 2 (Ani-One Asia) waterfall.
	outcome, err := youtube.RunWaterfall(ctx, wfParts, matches, youtube.WaterfallHooks{
		Pace:                   s.paceYouTube,
		VerifyEpisode1:         s.yt.VerifyFirstEpisode,
		VerifyEpisode2Playable: s.yt.CheckVideoPlayable,
		ResolvePlaylist:        s.yt.ResolvePlaylist,
		OnVerifyOutcome: func(playlistID, ep1Status string) {
			_ = s.svc.UpdateYouTubeCatalogVerifyStatus(playlistID, ep1Status)
		},
	})
	if err != nil {
		return res, err
	}
	if includeDebug && len(outcome.DebugTrace) > 0 {
		res.DebugTrace = outcome.DebugTrace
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

	// 3. Persist auto-attached parts (preserving current_ep and jellyfin_episode_id).
	for _, att := range outcome.Attachments {
		linkedAny := false
		for _, g := range att.Groups {
			if len(g.Episodes) == 0 {
				continue
			}
			if _, err := s.svc.UpsertYouTubeEpisodes(g.PartID, att.PlaylistID, att.ChannelName, convertEps(g.Episodes)); err != nil {
				continue
			}
			res.LinkedParts++
			res.LinkedEps += len(g.Episodes)
			linkedAny = true
			if att.ChannelTier == 1 {
				s.svc.DismissPendingLowerTierCandidates(entry.ID, g.PartID)
			}
		}
		if linkedAny {
			s.svc.ApproveYouTubeCandidateByPlaylist(entry.ID, att.PlaylistID)
		}
	}

	// 4. Persist Review Queue candidates.
	for _, q := range outcome.Queued {
		_ = s.svc.UpsertYouTubeCandidate(service.YouTubeCandidate{
			MediaID:      entry.ID,
			PartID:       q.PartID,
			PlaylistID:   q.PlaylistID,
			ChannelName:  q.ChannelName,
			RawTitle:     q.RawTitle,
			FirstVideoID: q.FirstVideoID,
			VideoCount:   q.VideoCount,
			Score:        q.Score,
			Reason:       q.Reason,
		})
		res.QueuedCount++
	}

	return res, nil
}

// runYouTubeDiscoveryStage2 runs after Stage 1 metadata scanning completes.
func (s *Scanner) runYouTubeDiscoveryStage2(ctx context.Context) {
	if s.yt == nil || s.svc == nil || !s.ytDiscoveryEnabled() {
		return
	}
	if inCD, _ := s.IsProviderInCooldown("youtube"); inCD {
		return
	}
	if s.catalogIsStale() {
		if err := s.SyncYouTubeCatalog(ctx); err != nil {
			if errors.Is(err, youtube.ErrRateLimited) {
				return
			}
		}
	}
	// Smart resync: refresh episodes only for airing/incomplete linked parts,
	// and run lightweight license-alive checks on completed playlists.
	s.ResyncLinkedYouTubeParts(ctx)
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
		hasEligible := false
		for _, p := range e.Parts {
			if strings.TrimSpace(p.YouTubePlaylistID) == "" || strings.EqualFold(strings.TrimSpace(p.YouTubeChannel), "Ani-One Asia") {
				hasEligible = true
				break
			}
		}
		if !hasEligible {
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

// StartYouTubeHydration launches a single-flight 1.5s-paced background job to
// populate part_episodes for imported parts that have a saved youtube_playlist_id
// but 0 cached episode rows.
func (s *Scanner) StartYouTubeHydration() bool {
	if s.yt == nil || s.svc == nil {
		return false
	}
	s.ytMu.Lock()
	if s.ytHydrateRunning {
		s.ytMu.Unlock()
		return false
	}
	s.ytHydrateRunning = true
	s.ytMu.Unlock()

	go func() {
		defer func() {
			s.ytMu.Lock()
			s.ytHydrateRunning = false
			s.ytMu.Unlock()
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		s.HydrateImportedYouTubeParts(ctx)
	}()
	return true
}

// HydrateImportedYouTubeParts synchronously populates part_episodes for any
// part with a saved youtube_playlist_id and 0 mapped episodes (paced at 1.5s).
func (s *Scanner) HydrateImportedYouTubeParts(ctx context.Context) int {
	if s.yt == nil || s.svc == nil {
		return 0
	}
	boot, err := s.svc.Bootstrap()
	if err != nil {
		return 0
	}
	hydrated := 0
	fetched := 0
	for _, e := range boot.Entries {
		if ctx.Err() != nil {
			return hydrated
		}
		if e.Category != models.CategoryAnime || len(e.Parts) == 0 {
			continue
		}
		for _, p := range e.Parts {
			if ctx.Err() != nil {
				return hydrated
			}
			pid := strings.TrimSpace(p.YouTubePlaylistID)
			if pid == "" || len(p.Episodes) > 0 {
				continue
			}
			if fetched > 0 && !s.disablePacing {
				s.paceYouTube(ctx)
			}
			fetched++
			plRes, err := s.yt.ResolvePlaylist(ctx, pid)
			if err != nil {
				if errors.Is(err, youtube.ErrRateLimited) {
					return hydrated
				}
				continue
			}
			if len(plRes.Episodes) == 0 {
				continue
			}
			eps := plRes.Episodes
			if p.Total != nil && *p.Total > 0 {
				filtered := make([]youtube.Episode, 0, len(eps))
				for _, ep := range eps {
					if ep.EpisodeNum <= *p.Total {
						filtered = append(filtered, ep)
					}
				}
				if len(filtered) > 0 {
					eps = filtered
				}
			}
			peps := make([]models.PartEpisode, 0, len(eps))
			for _, ep := range eps {
				peps = append(peps, models.PartEpisode{
					EpisodeNum:     ep.EpisodeNum,
					Title:          ep.Title,
					YouTubeVideoID: ep.VideoID,
					DurationSec:    ep.DurationSec,
				})
			}
			ch := strings.TrimSpace(plRes.Channel)
			if ch == "" {
				ch = p.YouTubeChannel
			}
			if _, err := s.svc.UpsertYouTubeEpisodesWithLock(p.ID, pid, ch, peps, p.YouTubeSourceLocked); err == nil {
				hydrated++
			}
			debug.FreeOSMemory()
		}
	}
	return hydrated
}

// ResyncLinkedYouTubeParts refreshes episodes ONLY for airing/incomplete linked
// parts (mapped_eps < total_eps or total_eps == 0), and performs a lightweight
// Ep 1 license-alive check on completed playlists. Never overwrites playlist IDs.
func (s *Scanner) ResyncLinkedYouTubeParts(ctx context.Context) {
	if s.yt == nil || s.svc == nil {
		return
	}
	boot, err := s.svc.Bootstrap()
	if err != nil {
		return
	}
	fetched := 0
	for _, e := range boot.Entries {
		if ctx.Err() != nil {
			return
		}
		if e.Category != models.CategoryAnime || !isActiveSectionForSmartScan(e.SectionID, e.IsRewatch) {
			continue
		}
		for _, p := range e.Parts {
			if ctx.Err() != nil {
				return
			}
			pid := strings.TrimSpace(p.YouTubePlaylistID)
			if pid == "" {
				continue
			}
			isComplete := p.Total != nil && *p.Total > 0 && len(p.Episodes) >= *p.Total
			if isComplete {
				// Lightweight license-alive check on Ep 1 only.
				ep1Vid := strings.TrimSpace(p.Episodes[0].YouTubeVideoID)
				if ep1Vid == "" {
					continue
				}
				if fetched > 0 && !s.disablePacing {
					s.paceYouTube(ctx)
				}
				fetched++
				alive, err := s.yt.CheckVideoPlayable(ctx, ep1Vid)
				if err != nil {
					if errors.Is(err, youtube.ErrRateLimited) {
						return
					}
					continue
				}
				if !alive.Playable {
					_ = s.svc.UpdateYouTubeCatalogVerifyStatus(pid, "unplayable")
					s.addChangeLog(fmt.Sprintf("%s (%s): linked YouTube playlist unavailable", e.Title, p.Label))
				}
				continue
			}

			// Airing / incomplete part: refresh episode list while keeping playlist & lock intact.
			if fetched > 0 && !s.disablePacing {
				s.paceYouTube(ctx)
			}
			fetched++
			plRes, err := s.yt.ResolvePlaylist(ctx, pid)
			if err != nil {
				if errors.Is(err, youtube.ErrRateLimited) {
					return
				}
				continue
			}
			if len(plRes.Episodes) == 0 {
				continue
			}
			eps := plRes.Episodes
			if p.Total != nil && *p.Total > 0 {
				filtered := make([]youtube.Episode, 0, len(eps))
				for _, ep := range eps {
					if ep.EpisodeNum <= *p.Total {
						filtered = append(filtered, ep)
					}
				}
				if len(filtered) > 0 {
					eps = filtered
				}
			}
			if len(eps) <= len(p.Episodes) {
				continue
			}
			peps := make([]models.PartEpisode, 0, len(eps))
			for _, ep := range eps {
				peps = append(peps, models.PartEpisode{
					EpisodeNum:     ep.EpisodeNum,
					Title:          ep.Title,
					YouTubeVideoID: ep.VideoID,
					DurationSec:    ep.DurationSec,
				})
			}
			ch := strings.TrimSpace(plRes.Channel)
			if ch == "" {
				ch = p.YouTubeChannel
			}
			if _, err := s.svc.UpsertYouTubeEpisodesWithLock(p.ID, pid, ch, peps, p.YouTubeSourceLocked); err == nil {
				s.addChangeLog(fmt.Sprintf("%s (%s): synced %d YouTube eps", e.Title, p.Label, len(peps)))
			}
			debug.FreeOSMemory()
		}
	}
}
