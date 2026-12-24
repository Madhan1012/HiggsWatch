package scanner

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"higgswatch/internal/lookup"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

// ErrAlreadyRunning is returned when POST /api/v1/scanner/run is called while a scan is active.
var ErrAlreadyRunning = errors.New("scanner is already running")

// Config holds persisted scanner preferences.
type Config struct {
	Enabled              bool              `json:"enabled"`
	Interval             string            `json:"interval"` // off | daily | weekly
	CoverSourcePriority  map[string]string `json:"coverSourcePriority"`
	MangaDexPreferVol1   bool              `json:"mangadexPreferVol1"`
	ForceOverwriteManual bool              `json:"forceOverwriteManual"`
}

// Summary holds aggregate counts from the most recent scan.
type Summary struct {
	Updated               int `json:"updated"`
	SkippedManual         int `json:"skippedManual"`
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
	Running        bool                 `json:"running"`
	Mode           string               `json:"mode,omitempty"`
	StartedAt      string               `json:"startedAt,omitempty"`
	FinishedAt     string               `json:"finishedAt,omitempty"`
	NextRunAt      string               `json:"nextRunAt,omitempty"`
	Processed      int                  `json:"processed"`
	Total          int                  `json:"total"`
	CurrentTitle   string               `json:"currentTitle,omitempty"`
	Config         Config               `json:"config"`
	Providers      ProviderAvailability `json:"providers"`
	LastSummary    Summary              `json:"lastSummary"`
	FlaggedEntries []FlaggedEntry       `json:"flaggedEntries"`
}

// Options configures a Scanner instance.
type Options struct {
	DisablePacing  bool
	OverrideForce  bool
	OverridePrio   string
	TickInterval   time.Duration
}

// Scanner runs single-flight routine metadata scans with low RAM overhead.
type Scanner struct {
	db     *sql.DB
	svc    *service.Service
	lookup *lookup.Client

	disablePacing bool
	overrideForce bool
	overridePrio  string

	mu           sync.Mutex
	running      bool
	mode         string
	startedAt    string
	finishedAt   string
	nextRunAt    time.Time
	processed    int
	total        int
	currentTitle string
	lastSummary  Summary
	cancelFn     context.CancelFunc
	stopCh       chan struct{}
}

// New constructs a Scanner backed by db, svc, and lookupClient.
func New(conn *sql.DB, svc *service.Service, lookupClient *lookup.Client, opts Options) *Scanner {
	s := &Scanner{
		db:            conn,
		svc:           svc,
		lookup:        lookupClient,
		disablePacing: opts.DisablePacing,
		overrideForce: opts.OverrideForce,
		overridePrio:  strings.TrimSpace(opts.OverridePrio),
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
					_ = s.Start("missing_only", cfg.ForceOverwriteManual || s.overrideForce)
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
	return Config{
		Enabled:              s.prefGet("scanner_enabled", "false") == "true" && interval != "off",
		Interval:             interval,
		CoverSourcePriority:  prio,
		MangaDexPreferVol1:   s.prefGet("mangadex_prefer_vol1", "true") != "false",
		ForceOverwriteManual: s.prefGet("force_overwrite_manual", "false") == "true" || s.overrideForce,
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

// Status returns current scanner progress, config, provider availability, and flagged entries.
func (s *Scanner) Status() (StatusPayload, error) {
	cfg := s.loadConfig()
	flagged, err := s.listFlaggedEntries()
	if err != nil {
		return StatusPayload{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	nextRun := ""
	if !s.nextRunAt.IsZero() {
		nextRun = s.nextRunAt.UTC().Format(time.RFC3339)
	}
	return StatusPayload{
		Running:      s.running,
		Mode:         s.mode,
		StartedAt:    s.startedAt,
		FinishedAt:   s.finishedAt,
		NextRunAt:    nextRun,
		Processed:    s.processed,
		Total:        s.total,
		CurrentTitle: s.currentTitle,
		Config:       cfg,
		Providers: ProviderAvailability{
			TMDBConfigured:   s.lookup.HasTMDBKey(),
			FanartConfigured: s.lookup.HasFanartKey(),
		},
		LastSummary:    s.lastSummary,
		FlaggedEntries: flagged,
	}, nil
}

func (s *Scanner) listFlaggedEntries() ([]FlaggedEntry, error) {
	boot, err := s.svc.Bootstrap()
	if err != nil {
		return nil, err
	}
	out := []FlaggedEntry{}
	for _, e := range boot.Entries {
		flags := e.ArtworkFlags
		if len(flags) == 0 {
			flags = models.ComputeArtworkFlags(e.CoverURL, e.BannerURL)
		}
		if len(flags) > 0 {
			out = append(out, FlaggedEntry{
				ID:           e.ID,
				Title:        e.Title,
				Category:     e.Category,
				Flags:        flags,
				CoverSource:  e.CoverSource,
				BannerSource: e.BannerSource,
			})
		}
	}
	return out, nil
}

// Start launches an asynchronous single-flight scan.
func (s *Scanner) Start(mode string, forceOverwriteManual bool) error {
	m := strings.ToLower(strings.TrimSpace(mode))
	if m != "all" {
		m = "missing_only"
	}

	s.mu.Lock()
	if s.running {
		s.mu.Unlock()
		return ErrAlreadyRunning
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.running = true
	s.mode = m
	s.startedAt = models.NowISO()
	s.finishedAt = ""
	s.processed = 0
	s.total = 0
	s.currentTitle = ""
	s.cancelFn = cancel
	s.mu.Unlock()

	go s.runScan(ctx, m, forceOverwriteManual)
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
	d := 450 * time.Millisecond
	switch strings.ToLower(provider) {
	case "anilist":
		d = 2000 * time.Millisecond
	case "mangadex":
		d = 450 * time.Millisecond
	case "tmdb", "fanart":
		d = 300 * time.Millisecond
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}

func (s *Scanner) runScan(ctx context.Context, mode string, forceOverwriteManual bool) {
	cfg := s.loadConfig()
	effectiveForce := forceOverwriteManual || s.overrideForce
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

	targets := make([]models.MediaEntry, 0, len(boot.Entries))
	for _, e := range boot.Entries {
		if mode == "missing_only" {
			needsCover := strings.TrimSpace(e.CoverURL) == ""
			needsBanner := strings.TrimSpace(e.BannerURL) == ""
			needsMeta := len(e.Labels) == 0 || (e.Category != models.CategoryMovie && len(e.Parts) == 0)
			if !needsCover && !needsBanner && !needsMeta {
				continue
			}
		}
		targets = append(targets, e)
	}

	s.mu.Lock()
	s.total = len(targets)
	s.mu.Unlock()

	for _, e := range targets {
		if ctx.Err() != nil {
			return
		}
		s.mu.Lock()
		s.currentTitle = e.Title
		s.mu.Unlock()

		coverProtected := e.CoverSource == "manual" && !effectiveForce
		bannerProtected := e.BannerSource == "manual" && !effectiveForce
		if coverProtected && bannerProtected && mode == "all" {
			summary.SkippedManual++
			s.bumpProcessed()
			continue
		}

		prio := splitPriority(cfg.CoverSourcePriority[string(e.Category)])
		opts := lookup.QueryOptions{
			Priority:   prio,
			PreferVol1: cfg.MangaDexPreferVol1,
		}

		results, err := s.lookup.SearchWithOptions(ctx, e.Category, e.Title, opts)
		var rl *lookup.RateLimitError
		if errors.As(err, &rl) {
			wait := time.Duration(rl.RetryAfter) * time.Second
			if wait > 90*time.Second {
				wait = 90 * time.Second
			}
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			results, err = s.lookup.SearchWithOptions(ctx, e.Category, e.Title, opts)
		}

		if err != nil || len(results) == 0 {
			if err != nil {
				summary.Errors++
			}
			now := models.NowISO()
			flags := models.ComputeArtworkFlags(e.CoverURL, e.BannerURL)
			if contains(flags, "missing_official_cover") {
				summary.MissingOfficialCover++
			}
			if contains(flags, "missing_official_banner") {
				summary.MissingOfficialBanner++
			}
			_, _ = s.svc.UpdateMedia(e.ID, service.UpdateMediaInput{
				ArtworkFlags:  &flags,
				LastScannedAt: &now,
			})
			s.bumpProcessed()
			if len(prio) > 0 {
				s.paceForProvider(ctx, prio[0])
			}
			continue
		}

		best := results[0]
		s.paceForProvider(ctx, best.Provider)
		detail, err := s.lookup.GetDetailWithOptions(ctx, e.Category, best.Provider, best.ID, opts)
		if err != nil {
			summary.Errors++
			s.bumpProcessed()
			continue
		}

		patch := service.UpdateMediaInput{}
		now := models.NowISO()
		patch.LastScannedAt = &now

		nextCover := e.CoverURL
		nextBanner := e.BannerURL
		changed := false

		if !coverProtected && (mode == "all" || strings.TrimSpace(e.CoverURL) == "") && detail.CoverURL != "" {
			c := detail.CoverURL
			cs := detail.CoverSource
			patch.CoverURL = &c
			patch.CoverSource = &cs
			nextCover = c
			changed = true
		} else if coverProtected {
			summary.SkippedManual++
		}

		if !bannerProtected && (mode == "all" || strings.TrimSpace(e.BannerURL) == "") && detail.BannerURL != "" {
			b := detail.BannerURL
			bs := detail.BannerSource
			patch.BannerURL = &b
			patch.BannerSource = &bs
			nextBanner = b
			changed = true
		}

		if len(e.Labels) == 0 && len(detail.Labels) > 0 {
			lbls := detail.Labels
			patch.Labels = &lbls
			changed = true
		}

		flags := models.ComputeArtworkFlags(nextCover, nextBanner)
		patch.ArtworkFlags = &flags
		if contains(flags, "missing_official_cover") {
			summary.MissingOfficialCover++
		}
		if contains(flags, "missing_official_banner") {
			summary.MissingOfficialBanner++
		}

		if _, err := s.svc.UpdateMedia(e.ID, patch); err == nil && changed {
			summary.Updated++
		}
		s.bumpProcessed()
		s.paceForProvider(ctx, best.Provider)
	}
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
