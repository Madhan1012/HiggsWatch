package scanner

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"higgswatch/internal/lookup"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
	"higgswatch/internal/youtube"
)

// ErrAlreadyRunning is returned when POST /api/v1/scanner/run is called while a scan is active.
var ErrAlreadyRunning = errors.New("scanner is already running")

const (
	highConfidenceThreshold = 0.78
	maxChangeLogEntries     = 50
)

// FieldConfig selects which metadata fields a scan updates.
type FieldConfig struct {
	UpdateAll   bool `json:"updateAll,omitempty"`
	Cover       bool `json:"cover"`
	Banner      bool `json:"banner"`
	Parts       bool `json:"parts"`
	Subcategory bool `json:"subcategory"`
	Labels      bool `json:"labels"`
	Related     bool `json:"related"`
}

// AllFieldsEnabled returns a FieldConfig with every updatable field enabled.
func AllFieldsEnabled() FieldConfig {
	return FieldConfig{
		Cover:       true,
		Banner:      true,
		Parts:       true,
		Subcategory: true,
		Labels:      true,
		Related:     true,
	}
}

// ScopeConfig controls which entries a scan targets.
type ScopeConfig struct {
	Type          string   `json:"type"` // missing_only | filter | custom | all
	Category      string   `json:"category,omitempty"`
	SectionID     string   `json:"sectionId,omitempty"`
	SubcategoryID string   `json:"subcategoryId,omitempty"`
	MediaIDs      []string `json:"mediaIds,omitempty"`
}

// RunRequest defines options for POST /api/v1/scanner/run.
type RunRequest struct {
	Mode                 string       `json:"mode,omitempty"` // legacy alias: missing_only | all
	Fields               *FieldConfig `json:"fields,omitempty"`
	Scope                *ScopeConfig `json:"scope,omitempty"`
	BatchSize            int          `json:"batchSize,omitempty"` // 10 | 15 | 20 | 50 | 0 (all)
	ForceOverwriteManual bool         `json:"forceOverwriteManual,omitempty"`
	SmartActiveOnly      bool         `json:"smartActiveOnly,omitempty"`
}

// Config holds persisted scanner preferences.
type Config struct {
	Enabled              bool              `json:"enabled"`
	Interval             string            `json:"interval"` // off | daily | weekly
	CoverSourcePriority  map[string]string `json:"coverSourcePriority"`
	MangaDexPreferVol1   bool              `json:"mangadexPreferVol1"`
	ForceOverwriteManual bool              `json:"forceOverwriteManual"`
	SmartActiveOnly      bool              `json:"smartActiveOnly"`
	Fields               FieldConfig       `json:"fields"`
}

// Summary holds aggregate counts from the most recent scan.
type Summary struct {
	Updated               int `json:"updated"`
	SkippedManual         int `json:"skippedManual"`
	QueuedForReview       int `json:"queuedForReview"`
	MissingOfficialCover  int `json:"missingOfficialCover"`
	MissingOfficialBanner int `json:"missingOfficialBanner"`
	Errors                int `json:"errors"`
}

// FlaggedEntry represents an entry missing official cover or banner artwork.
type FlaggedEntry struct {
	ID           string              `json:"id"`
	Title        string              `json:"title"`
	Category     models.MainCategory `json:"category"`
	Flags        []string            `json:"flags"`
	CoverSource  string              `json:"coverSource,omitempty"`
	BannerSource string              `json:"bannerSource,omitempty"`
}

// ProviderAvailability indicates which optional API keys are configured on the server.
type ProviderAvailability struct {
	TMDBConfigured   bool `json:"tmdbConfigured"`
	FanartConfigured bool `json:"fanartConfigured"`
}

// StatusPayload is returned by GET /api/v1/scanner/status.
type StatusPayload struct {
	Running           bool                 `json:"running"`
	Mode              string               `json:"mode,omitempty"`
	StartedAt         string               `json:"startedAt,omitempty"`
	FinishedAt        string               `json:"finishedAt,omitempty"`
	NextRunAt         string               `json:"nextRunAt,omitempty"`
	Processed         int                  `json:"processed"`
	Total             int                  `json:"total"`
	CurrentTitle      string               `json:"currentTitle,omitempty"`
	ReviewCount       int                  `json:"reviewCount"`
	ChangeLog         []string             `json:"changeLog"`
	Config            Config               `json:"config"`
	Providers         ProviderAvailability `json:"providers"`
	ProviderCooldowns map[string]string    `json:"providerCooldowns,omitempty"`
	LastSummary       Summary              `json:"lastSummary"`
	FlaggedEntries    []FlaggedEntry       `json:"flaggedEntries"`
}

// Options configures a Scanner instance.
type Options struct {
	DisablePacing bool
	OverrideForce bool
	OverridePrio  string
	TickInterval  time.Duration
	YouTubeClient *youtube.Client
}

// Scanner runs single-flight routine metadata scans with low RAM overhead.
type Scanner struct {
	db     *sql.DB
	svc    *service.Service
	lookup *lookup.Client
	yt     *youtube.Client

	disablePacing bool
	overrideForce bool
	overridePrio  string

	mu           sync.RWMutex
	running      bool
	mode         string
	startedAt    string
	finishedAt   string
	nextRunAt    time.Time
	processed    int
	total        int
	currentTitle string
	lastSummary  Summary
	changeLog    []string
	cancelFn     context.CancelFunc
	stopCh       chan struct{}

	ytMu             sync.Mutex
	ytSyncRunning    bool
	ytSyncLastErr    string
	ytHydrateRunning bool
}

// New constructs a Scanner backed by db, svc, and lookupClient.
func New(conn *sql.DB, svc *service.Service, lookupClient *lookup.Client, opts Options) *Scanner {
	ytClient := opts.YouTubeClient
	if ytClient == nil {
		ytClient = youtube.NewClient(youtube.Options{})
	}
	s := &Scanner{
		db:            conn,
		svc:           svc,
		lookup:        lookupClient,
		yt:            ytClient,
		disablePacing: opts.DisablePacing,
		overrideForce: opts.OverrideForce,
		overridePrio:  strings.TrimSpace(opts.OverridePrio),
		changeLog:     []string{},
		stopCh:        make(chan struct{}),
	}
	cfg := s.loadConfig()
	if opts.OverrideForce {
		cfg.ForceOverwriteManual = true
	}
	s.recomputeNextRun(cfg)
	if sum := s.loadLastSummary(); sum != nil {
		s.lastSummary = *sum
	}
	return s
}

// StartScheduler launches the lightweight background ticker goroutine.
func (s *Scanner) StartScheduler(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(1 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				s.Stop()
				return
			case <-s.stopCh:
				return
			case now := <-ticker.C:
				cfg := s.loadConfig()
				if !cfg.Enabled || cfg.Interval == "off" {
					continue
				}
				s.mu.Lock()
				shouldRun := !s.running && !s.nextRunAt.IsZero() && !now.Before(s.nextRunAt)
				s.mu.Unlock()
				if shouldRun {
					fields := cfg.Fields
					_ = s.StartWithRequest(RunRequest{
						Mode:                 "smart_routine",
						Fields:               &fields,
						Scope:                &ScopeConfig{Type: "all"},
						ForceOverwriteManual: cfg.ForceOverwriteManual || s.overrideForce,
						SmartActiveOnly:      cfg.SmartActiveOnly,
					})
				}
			}
		}
	}()
}

// Shutdown stops the scheduler and any running scan.
func (s *Scanner) Shutdown() {
	s.Stop()
	select {
	case <-s.stopCh:
	default:
		close(s.stopCh)
	}
}

func (s *Scanner) prefGet(key, fallback string) string {
	var val string
	if err := s.db.QueryRow(`SELECT value FROM preferences WHERE key = ?`, key).Scan(&val); err != nil {
		return fallback
	}
	return val
}

func (s *Scanner) prefSet(key, val string) error {
	_, err := s.db.Exec(`
		INSERT INTO preferences (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value
	`, key, val)
	return err
}

func parsePriorityOverride(spec string) map[string]string {
	out := map[string]string{}
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return out
	}
	if !strings.Contains(spec, "=") {
		out["anime"] = spec
		out["manga"] = spec
		out["movie"] = spec
		return out
	}
	for _, part := range strings.Split(spec, ";") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) == 2 {
			k := strings.ToLower(strings.TrimSpace(kv[0]))
			v := strings.TrimSpace(kv[1])
			if v != "" {
				out[k] = v
			}
		}
	}
	return out
}

func (s *Scanner) loadConfig() Config {
	interval := strings.ToLower(strings.TrimSpace(s.prefGet("scanner_interval", "off")))
	if interval != "daily" && interval != "weekly" {
		interval = "off"
	}
	prio := map[string]string{
		"anime": s.prefGet("cover_source_priority_anime", "anilist,tmdb"),
		"manga": s.prefGet("cover_source_priority_manga", "anilist,mangadex"),
		"movie": s.prefGet("cover_source_priority_movie", "tmdb,fanart"),
	}
	for k, v := range parsePriorityOverride(s.overridePrio) {
		prio[k] = v
	}
	fields := AllFieldsEnabled()
	if rawFields := strings.TrimSpace(s.prefGet("scanner_fields", "")); rawFields != "" {
		_ = json.Unmarshal([]byte(rawFields), &fields)
	}
	return Config{
		Enabled:              s.prefGet("scanner_enabled", "false") == "true" && interval != "off",
		Interval:             interval,
		CoverSourcePriority:  prio,
		MangaDexPreferVol1:   s.prefGet("mangadex_prefer_vol1", "true") != "false",
		ForceOverwriteManual: s.prefGet("force_overwrite_manual", "false") == "true" || s.overrideForce,
		SmartActiveOnly:      s.prefGet("scanner_smart_active_only", "true") != "false",
		Fields:               fields,
	}
}

func (s *Scanner) loadLastSummary() *Summary {
	raw := strings.TrimSpace(s.prefGet("last_scan_summary", ""))
	if raw == "" {
		return nil
	}
	var sum Summary
	if err := json.Unmarshal([]byte(raw), &sum); err != nil {
		return nil
	}
	return &sum
}

func (s *Scanner) recomputeNextRun(cfg Config) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !cfg.Enabled || cfg.Interval == "off" {
		s.nextRunAt = time.Time{}
		return
	}
	switch cfg.Interval {
	case "daily":
		s.nextRunAt = time.Now().UTC().Add(24 * time.Hour)
	case "weekly":
		s.nextRunAt = time.Now().UTC().Add(7 * 24 * time.Hour)
	default:
		s.nextRunAt = time.Time{}
	}
}

// ConfigPatch represents partial updates to scanner preferences.
type ConfigPatch struct {
	Enabled              *bool             `json:"enabled"`
	Interval             *string           `json:"interval"`
	CoverSourcePriority  map[string]string `json:"coverSourcePriority"`
	MangaDexPreferVol1   *bool             `json:"mangadexPreferVol1"`
	ForceOverwriteManual *bool             `json:"forceOverwriteManual"`
	SmartActiveOnly      *bool             `json:"smartActiveOnly"`
	Fields               *FieldConfig      `json:"fields"`
}

// UpdateConfig persists scanner configuration changes and recomputes nextRunAt.
func (s *Scanner) UpdateConfig(patch ConfigPatch) (Config, error) {
	if patch.Interval != nil {
		iv := strings.ToLower(strings.TrimSpace(*patch.Interval))
		if iv != "off" && iv != "daily" && iv != "weekly" {
			return Config{}, fmt.Errorf("%w: invalid interval %q", service.ErrBadRequest, iv)
		}
		if err := s.prefSet("scanner_interval", iv); err != nil {
			return Config{}, err
		}
		if iv == "off" {
			_ = s.prefSet("scanner_enabled", "false")
		}
	}
	if patch.Enabled != nil {
		if err := s.prefSet("scanner_enabled", fmt.Sprintf("%t", *patch.Enabled)); err != nil {
			return Config{}, err
		}
	}
	if patch.MangaDexPreferVol1 != nil {
		if err := s.prefSet("mangadex_prefer_vol1", fmt.Sprintf("%t", *patch.MangaDexPreferVol1)); err != nil {
			return Config{}, err
		}
	}
	if patch.ForceOverwriteManual != nil {
		if err := s.prefSet("force_overwrite_manual", fmt.Sprintf("%t", *patch.ForceOverwriteManual)); err != nil {
			return Config{}, err
		}
	}
	if patch.SmartActiveOnly != nil {
		if err := s.prefSet("scanner_smart_active_only", fmt.Sprintf("%t", *patch.SmartActiveOnly)); err != nil {
			return Config{}, err
		}
	}
	if patch.Fields != nil {
		if b, err := json.Marshal(*patch.Fields); err == nil {
			_ = s.prefSet("scanner_fields", string(b))
		}
	}
	if patch.CoverSourcePriority != nil {
		for cat, val := range patch.CoverSourcePriority {
			c := strings.ToLower(strings.TrimSpace(cat))
			if c == "anime" || c == "manga" || c == "movie" {
				if err := s.prefSet("cover_source_priority_"+c, strings.TrimSpace(val)); err != nil {
					return Config{}, err
				}
			}
		}
	}
	cfg := s.loadConfig()
	s.recomputeNextRun(cfg)
	return cfg, nil
}

// Status returns current scanner progress, config, review count, change log, and flagged entries.
func (s *Scanner) Status() (StatusPayload, error) {
	cfg := s.loadConfig()
	flagged, err := s.listFlaggedEntries()
	if err != nil {
		return StatusPayload{}, err
	}
	var reviewCount int
	_ = s.db.QueryRow(`SELECT COUNT(*) FROM scanner_review_queue`).Scan(&reviewCount)

	s.mu.RLock()
	defer s.mu.RUnlock()
	nextRun := ""
	if !s.nextRunAt.IsZero() {
		nextRun = s.nextRunAt.UTC().Format(time.RFC3339)
	}
	logCopy := make([]string, len(s.changeLog))
	copy(logCopy, s.changeLog)
	return StatusPayload{
		Running:      s.running,
		Mode:         s.mode,
		StartedAt:    s.startedAt,
		FinishedAt:   s.finishedAt,
		NextRunAt:    nextRun,
		Processed:    s.processed,
		Total:        s.total,
		CurrentTitle: s.currentTitle,
		ReviewCount:  reviewCount,
		ChangeLog:    logCopy,
		Config:       cfg,
		Providers: ProviderAvailability{
			TMDBConfigured:   s.lookup.HasTMDBKey(),
			FanartConfigured: s.lookup.HasFanartKey(),
		},
		ProviderCooldowns: s.activeProviderCooldowns(),
		LastSummary:       s.lastSummary,
		FlaggedEntries:    flagged,
	}, nil
}

var trackedCooldownProviders = []string{"anilist", "mangadex", "tmdb", "fanart", "youtube"}

func cooldownPrefKey(provider string) string {
	return "provider_cooldown_" + strings.ToLower(strings.TrimSpace(provider))
}

// IsProviderInCooldown reports whether a provider's persisted circuit breaker is active.
func (s *Scanner) IsProviderInCooldown(provider string) (bool, time.Time) {
	raw := strings.TrimSpace(s.prefGet(cooldownPrefKey(provider), ""))
	if raw == "" {
		return false, time.Time{}
	}
	until, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return false, time.Time{}
	}
	if time.Now().UTC().Before(until) {
		return true, until
	}
	return false, time.Time{}
}

// TripProviderCooldown persists a hard circuit-breaker cooldown in preferences
// (>= 30m for metadata providers, >= 60m for YouTube, or Retry-After if larger).
func (s *Scanner) TripProviderCooldown(provider string, retryAfterSec int) time.Time {
	p := strings.ToLower(strings.TrimSpace(provider))
	if p == "" || p == "upstream" {
		p = "anilist"
	}
	minDur := lookup.ProviderMinCooldown(p)
	dur := time.Duration(retryAfterSec) * time.Second
	if dur < minDur {
		dur = minDur
	}
	until := time.Now().UTC().Add(dur)
	_ = s.prefSet(cooldownPrefKey(p), until.Format(time.RFC3339))
	return until
}

func (s *Scanner) activeProviderCooldowns() map[string]string {
	out := map[string]string{}
	now := time.Now().UTC()
	for _, p := range trackedCooldownProviders {
		raw := strings.TrimSpace(s.prefGet(cooldownPrefKey(p), ""))
		if raw == "" {
			continue
		}
		if until, err := time.Parse(time.RFC3339, raw); err == nil && now.Before(until) {
			out[p] = until.Format(time.RFC3339)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (s *Scanner) listFlaggedEntries() ([]FlaggedEntry, error) {
	// Lightweight targeted query (avoids full Bootstrap() heap allocation on every 1.5s status poll).
	rows, err := s.db.Query(`
		SELECT id, title, category, cover_url, banner_url, cover_source, banner_source, artwork_flags
		FROM media
		WHERE cover_url = '' OR banner_url = '' OR (artwork_flags != '' AND artwork_flags != '[]')
		ORDER BY title ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []FlaggedEntry{}
	for rows.Next() {
		var id, title, cat, coverURL, bannerURL, coverSrc, bannerSrc, rawFlags string
		if err := rows.Scan(&id, &title, &cat, &coverURL, &bannerURL, &coverSrc, &bannerSrc, &rawFlags); err != nil {
			return nil, err
		}
		var flags []string
		if rawFlags != "" && rawFlags != "[]" {
			_ = json.Unmarshal([]byte(rawFlags), &flags)
		}
		if len(flags) == 0 {
			flags = models.ComputeArtworkFlags(coverURL, bannerURL)
		}
		if len(flags) > 0 {
			out = append(out, FlaggedEntry{
				ID:           id,
				Title:        title,
				Category:     models.MainCategory(cat),
				Flags:        flags,
				CoverSource:  coverSrc,
				BannerSource: bannerSrc,
			})
		}
	}
	return out, rows.Err()
}

// Start launches an asynchronous scan using legacy mode string ("missing_only" | "all").
func (s *Scanner) Start(mode string, forceOverwriteManual bool) error {
	return s.StartWithRequest(RunRequest{
		Mode:                 mode,
		ForceOverwriteManual: forceOverwriteManual,
	})
}

// StartWithRequest launches an asynchronous single-flight granular scan.
func (s *Scanner) StartWithRequest(req RunRequest) error {
	cfg := s.loadConfig()
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		if req.Scope != nil && req.Scope.Type != "" {
			mode = req.Scope.Type
		} else {
			mode = "missing_only"
		}
	}

	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		return ErrAlreadyRunning
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.running = true
	s.mode = mode
	s.startedAt = models.NowISO()
	s.finishedAt = ""
	s.processed = 0
	s.total = 0
	s.currentTitle = ""
	s.changeLog = []string{}
	s.cancelFn = cancel
	s.mu.Unlock()

	if req.Fields == nil {
		f := cfg.Fields
		req.Fields = &f
	} else if req.Fields.UpdateAll {
		f := AllFieldsEnabled()
		req.Fields = &f
	}
	if req.Scope == nil {
		scopeType := "missing_only"
		if mode == "all" {
			scopeType = "all"
		}
		req.Scope = &ScopeConfig{Type: scopeType}
	}

	go s.runScan(ctx, req)
	return nil
}

// Stop cancels a running scan cleanly.
func (s *Scanner) Stop() {
	s.mu.Lock()
	cancel := s.cancelFn
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (s *Scanner) addChangeLog(msg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.changeLog) >= maxChangeLogEntries {
		return
	}
	s.changeLog = append(s.changeLog, msg)
}

func splitPriority(raw string) []string {
	out := []string{}
	for _, p := range strings.Split(raw, ",") {
		t := strings.ToLower(strings.TrimSpace(p))
		if t != "" {
			out = append(out, t)
		}
	}
	return out
}

func (s *Scanner) paceForProvider(ctx context.Context, provider string) {
	if s.disablePacing {
		return
	}
	d := lookup.ProviderMinInterval(provider)
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}

const entryScanCooldown = 7 * 24 * time.Hour

func isCompletedSection(sectionID string) bool {
	switch sectionID {
	case "anime-completed", "anime-bitter", "manga-completed", "movie-completed":
		return true
	default:
		return false
	}
}

func isEntryMetadataPopulated(e models.MediaEntry) bool {
	if !hasPinnedID(e) {
		return false
	}
	if strings.TrimSpace(e.Synopsis) == "" || e.ReleaseYear == nil || *e.ReleaseYear <= 0 {
		return false
	}
	if e.Category == models.CategoryAnime && len(e.AltTitles) == 0 {
		return false
	}
	return true
}

func scannedWithinCooldown(lastScannedAt string, window time.Duration) bool {
	raw := strings.TrimSpace(lastScannedAt)
	if raw == "" {
		return false
	}
	ts, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		ts, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			return false
		}
	}
	return time.Since(ts) < window
}

func isActiveSectionForSmartScan(sectionID string, isRewatch bool) bool {
	if isRewatch {
		return false
	}
	switch sectionID {
	case "anime-watching", "anime-to-watch", "manga-reading", "manga-to-read", "manga-marinate":
		return true
	default:
		return false
	}
}

func hasPinnedID(e models.MediaEntry) bool {
	return (e.AniListID != nil && *e.AniListID > 0) ||
		strings.TrimSpace(e.MangaDexID) != "" ||
		(e.MangaUpdatesID != nil && *e.MangaUpdatesID > 0) ||
		(e.TMDBID != nil && *e.TMDBID > 0)
}

func (s *Scanner) selectTargets(entries []models.MediaEntry, req RunRequest) []models.MediaEntry {
	scope := req.Scope
	if scope == nil {
		scope = &ScopeConfig{Type: "missing_only"}
	}
	idSet := map[string]bool{}
	for _, id := range scope.MediaIDs {
		idSet[id] = true
	}

	targets := make([]models.MediaEntry, 0, len(entries))
	for _, e := range entries {
		// Strict skip-if-populated for completed/finished entries (unless user explicitly selected custom IDs).
		if scope.Type != "custom" && isCompletedSection(e.SectionID) && isEntryMetadataPopulated(e) {
			continue
		}

		if req.SmartActiveOnly || strings.EqualFold(req.Mode, "smart_routine") {
			if !isActiveSectionForSmartScan(e.SectionID, e.IsRewatch) || !hasPinnedID(e) {
				continue
			}
			// Skip entries already scanned within the last 7 days unless missing synopsis/year.
			missingCore := strings.TrimSpace(e.Synopsis) == "" || e.ReleaseYear == nil || *e.ReleaseYear <= 0
			if !missingCore && scannedWithinCooldown(e.LastScannedAt, entryScanCooldown) {
				continue
			}
			targets = append(targets, e)
			continue
		}

		switch scope.Type {
		case "custom":
			if !idSet[e.ID] {
				continue
			}
		case "filter":
			if scope.Category != "" && string(e.Category) != scope.Category {
				continue
			}
			if scope.SectionID != "" && e.SectionID != scope.SectionID {
				continue
			}
			if scope.SubcategoryID != "" && !strings.EqualFold(e.Subcategory, scope.SubcategoryID) {
				continue
			}
		case "all":
			// include all non-skipped entries
		default: // missing_only
			needsCover := strings.TrimSpace(e.CoverURL) == ""
			needsBanner := strings.TrimSpace(e.BannerURL) == ""
			needsMeta := len(e.Labels) == 0 ||
				strings.TrimSpace(e.Synopsis) == "" ||
				e.ReleaseYear == nil ||
				(e.Category != models.CategoryMovie && len(e.Parts) == 0)
			if !needsCover && !needsBanner && !needsMeta {
				continue
			}
		}
		targets = append(targets, e)
	}

	// Order by last_scanned_at ASC, id ASC so successive batches progress through the library.
	sort.Slice(targets, func(i, j int) bool {
		if targets[i].LastScannedAt != targets[j].LastScannedAt {
			return targets[i].LastScannedAt < targets[j].LastScannedAt
		}
		return targets[i].ID < targets[j].ID
	})

	if req.BatchSize > 0 && len(targets) > req.BatchSize {
		targets = targets[:req.BatchSize]
	}
	return targets
}

func (s *Scanner) runScan(ctx context.Context, req RunRequest) {
	cfg := s.loadConfig()
	effectiveForce := req.ForceOverwriteManual || s.overrideForce
	fields := *req.Fields
	summary := Summary{}

	defer func() {
		finished := models.NowISO()
		if b, err := json.Marshal(summary); err == nil {
			_ = s.prefSet("last_scan_summary", string(b))
		}
		s.mu.Lock()
		s.running = false
		s.finishedAt = finished
		s.currentTitle = ""
		s.lastSummary = summary
		s.cancelFn = nil
		s.mu.Unlock()
		s.recomputeNextRun(cfg)
	}()

	boot, err := s.svc.Bootstrap()
	if err != nil {
		summary.Errors++
		return
	}

	targets := s.selectTargets(boot.Entries, req)
	s.mu.Lock()
	s.total = len(targets)
	s.mu.Unlock()

	// Track providers tripped during this run so we immediately abort that provider (0 retries).
	tripped := map[string]bool{}
	for _, p := range trackedCooldownProviders {
		if inCD, _ := s.IsProviderInCooldown(p); inCD {
			tripped[p] = true
		}
	}

	// Fast AniList GraphQL id_in batch pass (<= 50 IDs per request) when running
	// lightweight metadata backfill (synopsis/release_year/altTitles/airing only).
	batchHandled := map[string]bool{}
	isLightweightBackfill := !fields.Cover && !fields.Banner && !fields.Parts && !fields.Subcategory && !fields.Labels && !fields.Related
	if isLightweightBackfill && !tripped["anilist"] {
		for _, cat := range []models.MainCategory{models.CategoryAnime, models.CategoryManga} {
			if ctx.Err() != nil || tripped["anilist"] {
				break
			}
			var batchEntries []models.MediaEntry
			var batchIDs []int
			for _, e := range targets {
				if e.Category == cat && e.AniListID != nil && *e.AniListID > 0 {
					batchEntries = append(batchEntries, e)
					batchIDs = append(batchIDs, *e.AniListID)
				}
			}
			if len(batchIDs) == 0 {
				continue
			}
			mt := "ANIME"
			if cat == models.CategoryManga {
				mt = "MANGA"
			}
			s.mu.Lock()
			s.currentTitle = fmt.Sprintf("Batching %d %s entries via AniList", len(batchIDs), string(cat))
			s.mu.Unlock()

			metaByID, berr := s.lookup.FetchAniListBatchByIDs(ctx, batchIDs, mt)
			var rl *lookup.RateLimitError
			if errors.As(berr, &rl) {
				until := s.TripProviderCooldown("anilist", rl.RetryAfter)
				tripped["anilist"] = true
				s.addChangeLog(fmt.Sprintf("AniList rate-limited: paused until %s (0 retries)", until.Format("15:04 UTC")))
			} else if berr != nil {
				summary.Errors++
			}
			now := models.NowISO()
			for _, e := range batchEntries {
				batchHandled[e.ID] = true
				meta, ok := metaByID[*e.AniListID]
				if ok {
					patch := service.UpdateMediaInput{LastScannedAt: &now}
					changed := false
					if meta.Synopsis != "" && meta.Synopsis != e.Synopsis {
						syn := meta.Synopsis
						patch.Synopsis = &syn
						changed = true
					}
					if meta.Year > 0 && (e.ReleaseYear == nil || *e.ReleaseYear != meta.Year) {
						yr := meta.Year
						patch.ReleaseYear = &yr
						changed = true
					}
					if len(meta.AltTitles) > 0 && len(e.AltTitles) == 0 {
						alts := meta.AltTitles
						patch.AltTitles = &alts
						changed = true
					}
					if e.Category == models.CategoryAnime {
						if meta.NextAiringEp != nil && meta.NextAiringAt != nil && *meta.NextAiringEp > 0 {
							ep := *meta.NextAiringEp
							at := *meta.NextAiringAt
							patch.NextAiringEp = &ep
							patch.NextAiringAt = &at
						} else if e.NextAiringEp != nil {
							patch.ClearNextAiring = true
						}
					}
					if _, uerr := s.svc.UpdateMedia(e.ID, patch); uerr == nil && changed {
						summary.Updated++
					}
				}
				s.bumpProcessed()
			}
			debug.FreeOSMemory()
		}
	}

	for _, e := range targets {
		if ctx.Err() != nil {
			return
		}
		if batchHandled[e.ID] {
			continue
		}
		s.mu.Lock()
		s.currentTitle = e.Title
		s.mu.Unlock()

		prio := splitPriority(cfg.CoverSourcePriority[string(e.Category)])
		opts := lookup.QueryOptions{
			Priority:   prio,
			PreferVol1: cfg.MangaDexPreferVol1,
		}

		// Determine primary provider for cooldown check.
		primaryProv := "anilist"
		if e.AniListID != nil && *e.AniListID > 0 {
			primaryProv = "anilist"
		} else if strings.TrimSpace(e.MangaDexID) != "" {
			primaryProv = "mangadex"
		} else if e.TMDBID != nil && *e.TMDBID > 0 {
			primaryProv = "tmdb"
		} else if len(prio) > 0 {
			primaryProv = strings.ToLower(prio[0])
		}
		if tripped[primaryProv] {
			s.bumpProcessed()
			continue
		}

		// Pinned ID fast path: fetch directly by external ID (0 blind retries on 429/403).
		var detail lookup.Detail
		var fetchedDirect bool
		var directErr error
		if e.AniListID != nil && *e.AniListID > 0 {
			detail, directErr = s.lookup.GetDetailWithOptions(ctx, e.Category, "anilist", strconv.Itoa(*e.AniListID), opts)
			fetchedDirect = directErr == nil
		} else if strings.TrimSpace(e.MangaDexID) != "" {
			detail, directErr = s.lookup.GetDetailWithOptions(ctx, e.Category, "mangadex", e.MangaDexID, opts)
			fetchedDirect = directErr == nil
		} else if e.TMDBID != nil && *e.TMDBID > 0 {
			detail, directErr = s.lookup.GetDetailWithOptions(ctx, e.Category, "tmdb", strconv.Itoa(*e.TMDBID), opts)
			fetchedDirect = directErr == nil
		}

		if directErr != nil {
			var rl *lookup.RateLimitError
			if errors.As(directErr, &rl) {
				prov := rl.Provider
				if prov == "" || prov == "upstream" {
					prov = primaryProv
				}
				until := s.TripProviderCooldown(prov, rl.RetryAfter)
				tripped[prov] = true
				s.addChangeLog(fmt.Sprintf("%s rate-limited/blocked: paused until %s (0 retries)", prov, until.Format("15:04 UTC")))
				summary.Errors++
				s.bumpProcessed()
				continue
			}
		}

		if !fetchedDirect {
			results, err := s.lookup.SearchWithOptions(ctx, e.Category, e.Title, opts)
			var rl *lookup.RateLimitError
			if errors.As(err, &rl) {
				prov := rl.Provider
				if prov == "" || prov == "upstream" {
					prov = primaryProv
				}
				until := s.TripProviderCooldown(prov, rl.RetryAfter)
				tripped[prov] = true
				s.addChangeLog(fmt.Sprintf("%s rate-limited/blocked: paused until %s (0 retries)", prov, until.Format("15:04 UTC")))
				summary.Errors++
				s.bumpProcessed()
				continue
			}

			if err != nil {
				summary.Errors++
				s.bumpProcessed()
				continue
			}

			// Score candidates using Levenshtein + token overlap against title/altTitles/synonyms.
			type scored struct {
				score float64
				cand  lookup.Candidate
			}
			ranked := make([]scored, 0, len(results))
			for _, c := range results {
				names := append([]string{c.Title}, c.AltTitles...)
				ranked = append(ranked, scored{score: SimilarityScore(e.Title, names...), cand: c})
			}
			sort.SliceStable(ranked, func(i, j int) bool {
				return ranked[i].score > ranked[j].score
			})

			if len(ranked) == 0 || ranked[0].score < highConfidenceThreshold {
				// Low confidence / zero match: NEVER guess; send top 3 to Review Queue.
				topCands := make([]lookup.Candidate, 0, 3)
				for i := 0; i < len(ranked) && i < 3; i++ {
					topCands = append(topCands, ranked[i].cand)
				}
				s.upsertReviewQueue(e.ID, e.Title, topCands)
				summary.QueuedForReview++
				now := models.NowISO()
				flags := models.ComputeArtworkFlags(e.CoverURL, e.BannerURL)
				_, _ = s.svc.UpdateMedia(e.ID, service.UpdateMediaInput{
					ArtworkFlags:  &flags,
					LastScannedAt: &now,
				})
				if contains(flags, "missing_official_cover") {
					summary.MissingOfficialCover++
				}
				if contains(flags, "missing_official_banner") {
					summary.MissingOfficialBanner++
				}
				s.addChangeLog(fmt.Sprintf("%s: sent to Review Queue", e.Title))
				s.bumpProcessed()
				if len(prio) > 0 {
					s.paceForProvider(ctx, prio[0])
				}
				continue
			}

			best := ranked[0].cand
			s.paceForProvider(ctx, best.Provider)
			d, err := s.lookup.GetDetailWithOptions(ctx, e.Category, best.Provider, best.ID, opts)
			if err != nil {
				var rl *lookup.RateLimitError
				if errors.As(err, &rl) {
					prov := rl.Provider
					if prov == "" || prov == "upstream" {
						prov = strings.ToLower(best.Provider)
					}
					until := s.TripProviderCooldown(prov, rl.RetryAfter)
					tripped[prov] = true
					s.addChangeLog(fmt.Sprintf("%s rate-limited/blocked: paused until %s (0 retries)", prov, until.Format("15:04 UTC")))
				}
				summary.Errors++
				s.bumpProcessed()
				continue
			}
			detail = d
		}

		updated, notes, err := s.applyDetailToEntry(e, detail, fields, effectiveForce, false)
		if err != nil {
			summary.Errors++
			s.bumpProcessed()
			continue
		}
		if len(notes) > 0 {
			summary.Updated++
			s.addChangeLog(fmt.Sprintf("%s: %s", e.Title, strings.Join(notes, ", ")))
		}
		if e.CoverSource == "manual" && !effectiveForce && fields.Cover {
			summary.SkippedManual++
		}
		flags := models.ComputeArtworkFlags(updated.CoverURL, updated.BannerURL)
		if contains(flags, "missing_official_cover") {
			summary.MissingOfficialCover++
		}
		if contains(flags, "missing_official_banner") {
			summary.MissingOfficialBanner++
		}
		s.bumpProcessed()
		if summary.Updated > 0 && summary.Updated%5 == 0 {
			debug.FreeOSMemory()
		}
		s.paceForProvider(ctx, detail.Provider)
	}
	debug.FreeOSMemory()

	// Stage 2: run local YouTube catalog discovery on unlinked active Anime,
	// then politely re-sync already-linked YouTube playlists for airing shows.
	if strings.EqualFold(req.Mode, "smart_routine") || req.SmartActiveOnly {
		s.runYouTubeDiscoveryStage2(ctx)
		s.resyncYouTubePlaylists(ctx)
	}
}

// resyncYouTubePlaylists refreshes linked playlists needing more episodes.
// Multi-season mega-playlists are resolved once per entry and distributed
// across parts; single-season playlists resync their own part.
func (s *Scanner) resyncYouTubePlaylists(ctx context.Context) {
	if s.yt == nil || s.svc == nil {
		return
	}
	boot, err := s.svc.Bootstrap()
	if err != nil {
		return
	}
	needsSync := func(part models.MediaPart) bool {
		mapped := 0
		for _, ep := range part.Episodes {
			if ep.YouTubeVideoID != "" {
				mapped++
			}
		}
		return part.Total == nil || mapped < *part.Total
	}
	convert := func(eps []youtube.Episode) []models.PartEpisode {
		out := make([]models.PartEpisode, 0, len(eps))
		for _, yep := range eps {
			out = append(out, models.PartEpisode{EpisodeNum: yep.EpisodeNum, Title: yep.Title, YouTubeVideoID: yep.VideoID, DurationSec: yep.DurationSec})
		}
		return out
	}
	for _, e := range boot.Entries {
		if e.Category != models.CategoryAnime || !isActiveSectionForSmartScan(e.SectionID, e.IsRewatch) {
			continue
		}
		// Unique playlist IDs on this entry (mega-playlists span parts).
		seenPlaylist := map[string]bool{}
		var playlistIDs []string
		for _, part := range e.Parts {
			pid := strings.TrimSpace(part.YouTubePlaylistID)
			if pid != "" && !seenPlaylist[pid] {
				seenPlaylist[pid] = true
				playlistIDs = append(playlistIDs, pid)
			}
		}
		infos := make([]youtube.PartInfo, 0, len(e.Parts))
		partByID := map[string]models.MediaPart{}
		for _, part := range e.Parts {
			infos = append(infos, youtube.PartInfo{ID: part.ID, Label: part.Label, Order: part.Order, Total: part.Total})
			partByID[part.ID] = part
		}
		for _, playlistID := range playlistIDs {
			anyNeeds := false
			for _, part := range e.Parts {
				if strings.TrimSpace(part.YouTubePlaylistID) == playlistID && needsSync(part) {
					anyNeeds = true
					break
				}
			}
			if !anyNeeds {
				continue
			}
			if ctx.Err() != nil {
				return
			}
			res, err := s.yt.ResolvePlaylist(ctx, playlistID)
			if err != nil || len(res.Episodes) == 0 {
				continue
			}
			syncedAny := false
			if youtube.IsMegaPlaylist(res.Episodes, infos) {
				for _, g := range youtube.DistributeEpisodes(res.Episodes, infos) {
					part, ok := partByID[g.PartID]
					if !ok || !needsSync(part) {
						continue
					}
					eps := convert(g.Episodes)
					if _, err := s.svc.UpsertYouTubeEpisodes(part.ID, playlistID, res.Channel, eps); err != nil {
						continue
					}
					s.addChangeLog(fmt.Sprintf("%s: YouTube %s synced %d eps", e.Title, part.Label, len(eps)))
					syncedAny = true
				}
			} else {
				for _, part := range e.Parts {
					if strings.TrimSpace(part.YouTubePlaylistID) != playlistID || !needsSync(part) {
						continue
					}
					eps := convert(res.Episodes)
					if part.Total != nil {
						filtered := eps[:0]
						for _, ep := range eps {
							if ep.EpisodeNum <= *part.Total {
								filtered = append(filtered, ep)
							}
						}
						eps = filtered
					}
					if len(eps) == 0 {
						continue
					}
					if _, err := s.svc.UpsertYouTubeEpisodes(part.ID, playlistID, res.Channel, eps); err != nil {
						continue
					}
					s.addChangeLog(fmt.Sprintf("%s: YouTube %s synced %d eps", e.Title, part.Label, len(eps)))
					syncedAny = true
				}
			}
			if syncedAny && !s.disablePacing {
				timer := time.NewTimer(1500 * time.Millisecond)
				select {
				case <-ctx.Done():
					timer.Stop()
					return
				case <-timer.C:
				}
			}
		}
	}
}

func (s *Scanner) applyDetailToEntry(
	e models.MediaEntry,
	detail lookup.Detail,
	fields FieldConfig,
	forceOverwriteManual bool,
	fixDisplayTitle bool,
) (models.MediaEntry, []string, error) {
	patch := service.UpdateMediaInput{}
	now := models.NowISO()
	patch.LastScannedAt = &now
	s.pinIDPatch(&patch, detail.Provider, detail.ID)

	notes := []string{}
	if fixDisplayTitle && strings.TrimSpace(detail.Title) != "" && detail.Title != e.Title {
		t := detail.Title
		patch.Title = &t
		notes = append(notes, fmt.Sprintf("renamed to %s", t))
	}

	nextCover := e.CoverURL
	nextBanner := e.BannerURL
	coverProtected := e.CoverSource == "manual" && !forceOverwriteManual
	bannerProtected := e.BannerSource == "manual" && !forceOverwriteManual

	if fields.Cover && !coverProtected && detail.CoverURL != "" && detail.CoverURL != e.CoverURL {
		c := detail.CoverURL
		cs := detail.CoverSource
		patch.CoverURL = &c
		patch.CoverSource = &cs
		nextCover = c
		notes = append(notes, "cover")
	}
	if fields.Banner && !bannerProtected && detail.BannerURL != "" && detail.BannerURL != e.BannerURL {
		b := detail.BannerURL
		bs := detail.BannerSource
		patch.BannerURL = &b
		patch.BannerSource = &bs
		nextBanner = b
		notes = append(notes, "banner")
	}
	if fields.Subcategory && detail.Subcategory != "" && detail.Subcategory != e.Subcategory {
		sub := detail.Subcategory
		patch.Subcategory = &sub
		notes = append(notes, "subcategory")
	}
	if fields.Labels && len(detail.Labels) > 0 && len(e.Labels) == 0 {
		lbls := detail.Labels
		patch.Labels = &lbls
		notes = append(notes, "labels")
	}

	// Next Airing Episode sync (zero extra API calls).
	if e.Category == models.CategoryAnime {
		if detail.NextAiringEp != nil && detail.NextAiringAt != nil && *detail.NextAiringEp > 0 {
			ep := *detail.NextAiringEp
			at := *detail.NextAiringAt
			patch.NextAiringEp = &ep
			patch.NextAiringAt = &at
		} else {
			patch.ClearNextAiring = true
		}
	}

	// Ongoing Manga latest released chapter sync (NEVER modifies current_ep).
	if e.Category == models.CategoryManga && fields.Parts {
		if detail.LatestChapter != nil && *detail.LatestChapter > 0 {
			if e.LatestChapter == nil || *detail.LatestChapter >= *e.LatestChapter || e.ChapterCountSource == "" {
				lc := *detail.LatestChapter
				cs := detail.ChapterCountSource
				patch.LatestChapter = &lc
				patch.ChapterCountSource = &cs
				notes = append(notes, fmt.Sprintf("latest ch %g", lc))
			}
		}
		if detail.MangaUpdatesID != nil && *detail.MangaUpdatesID > 0 {
			mu := *detail.MangaUpdatesID
			patch.MangaUpdatesID = &mu
		}
	}

	if len(detail.AltTitles) > 0 {
		alts := detail.AltTitles
		patch.AltTitles = &alts
	}
	if syn := strings.TrimSpace(detail.Synopsis); syn != "" && syn != e.Synopsis {
		patch.Synopsis = &syn
		notes = append(notes, "synopsis")
	}
	if detail.Year > 0 && (e.ReleaseYear == nil || *e.ReleaseYear != detail.Year) {
		yr := detail.Year
		patch.ReleaseYear = &yr
		notes = append(notes, fmt.Sprintf("year %d", yr))
	}

	flags := models.ComputeArtworkFlags(nextCover, nextBanner)
	patch.ArtworkFlags = &flags

	updated, err := s.svc.UpdateMedia(e.ID, patch)
	if err != nil {
		return models.MediaEntry{}, nil, err
	}

	// Non-destructive Season, Episode & Chapter sync (NEVER modifies existing current_ep!).
	if fields.Parts && e.Category != models.CategoryMovie && len(detail.Parts) > 0 {
		partNotes := s.syncPartsNonDestructively(updated, detail)
		notes = append(notes, partNotes...)
	}

	// Auto-link related entries bidirectionally using pinned anilist_id.
	if fields.Related && detail.Provider == "anilist" && len(detail.RelatedExternalIDs) > 0 {
		if linked := s.autoLinkRelated(e.ID, detail.RelatedExternalIDs); linked > 0 {
			notes = append(notes, fmt.Sprintf("+%d related", linked))
		}
	}

	return updated, notes, nil
}

func (s *Scanner) syncPartsNonDestructively(e models.MediaEntry, detail lookup.Detail) []string {
	notes := []string{}
	if e.Category == models.CategoryManga {
		isFinished := strings.EqualFold(detail.Status, "FINISHED") || strings.EqualFold(detail.Status, "COMPLETED")
		total := detail.Parts[0].Total
		if len(e.Parts) == 0 {
			var totPtr *int
			if isFinished && total != nil && *total > 0 {
				totPtr = total
			}
			_, _ = s.svc.AddPart(e.ID, service.CreatePartInput{Label: "Main Story", Current: 0, Total: totPtr})
			notes = append(notes, "part")
		} else if isFinished && total != nil && *total > 0 && (e.Parts[0].Total == nil || *e.Parts[0].Total != *total) {
			_, _ = s.svc.UpdatePart(e.Parts[0].ID, service.UpdatePartInput{Total: total})
			notes = append(notes, fmt.Sprintf("ch total %d", *total))
		}
		return notes
	}

	// Anime: match existing parts by chronological order, update total_eps only, append new seasons.
	for idx, dp := range detail.Parts {
		if idx < len(e.Parts) {
			existing := e.Parts[idx]
			if dp.Total != nil && *dp.Total > 0 && (existing.Total == nil || *existing.Total != *dp.Total) {
				_, _ = s.svc.UpdatePart(existing.ID, service.UpdatePartInput{Total: dp.Total})
				notes = append(notes, fmt.Sprintf("%s total %d", existing.Label, *dp.Total))
			}
		} else {
			order := idx
			_, _ = s.svc.AddPart(e.ID, service.CreatePartInput{
				Label:   dp.Label,
				Current: 0, // NEVER touch existing current_ep; new seasons start at 0.
				Total:   dp.Total,
				Order:   &order,
			})
			totStr := "?"
			if dp.Total != nil {
				totStr = strconv.Itoa(*dp.Total)
			}
			notes = append(notes, fmt.Sprintf("+%s (0/%s)", dp.Label, totStr))
		}
	}
	return notes
}

func (s *Scanner) autoLinkRelated(mediaID string, relatedAniIDs []string) int {
	linked := 0
	for _, rawID := range relatedAniIDs {
		num, err := strconv.Atoi(strings.TrimSpace(rawID))
		if err != nil || num <= 0 {
			continue
		}
		var targetID string
		err = s.db.QueryRow(`SELECT id FROM media WHERE anilist_id = ? AND id != ? LIMIT 1`, num, mediaID).Scan(&targetID)
		if err == nil && targetID != "" {
			if err := s.svc.LinkRelation(mediaID, targetID, true); err == nil {
				linked++
			}
		}
	}
	return linked
}

func (s *Scanner) bumpProcessed() {
	s.mu.Lock()
	s.processed++
	s.mu.Unlock()
}

func contains(list []string, target string) bool {
	for _, s := range list {
		if s == target {
			return true
		}
	}
	return false
}
