package service

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"

	"higgswatch/internal/db"
	"higgswatch/internal/models"
)

// Domain errors mapped to HTTP status codes by the API layer.
var (
	ErrNotFound   = errors.New("not found")
	ErrBadRequest = errors.New("bad request")
	ErrConflict   = errors.New("conflict")
)

func badRequest(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrBadRequest, fmt.Sprintf(format, args...))
}

func conflict(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrConflict, fmt.Sprintf(format, args...))
}

func notFound(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrNotFound, fmt.Sprintf(format, args...))
}

// Service provides transactional business operations over SQLite.
type Service struct {
	db   *sql.DB
	undo undoRing
}

// New constructs a new Service backed by conn.
func New(conn *sql.DB) *Service {
	return &Service{db: conn}
}

// Bootstrap loads the complete initial application state in one call.
func (s *Service) Bootstrap() (models.BootstrapPayload, error) {
	sections, err := s.listSections(s.db)
	if err != nil {
		return models.BootstrapPayload{}, err
	}
	subs, err := s.listSubcategoriesMap(s.db)
	if err != nil {
		return models.BootstrapPayload{}, err
	}
	entries, err := s.listMedia(s.db)
	if err != nil {
		return models.BootstrapPayload{}, err
	}
	prefs, err := s.GetPreferences()
	if err != nil {
		return models.BootstrapPayload{}, err
	}
	return models.BootstrapPayload{
		Version:       models.StateVersion,
		Entries:       entries,
		Sections:      sections,
		Subcategories: subs,
		Preferences:   prefs,
	}, nil
}

type queryer interface {
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
	Exec(query string, args ...any) (sql.Result, error)
}

func (s *Service) listSections(q queryer) ([]models.CategorySection, error) {
	rows, err := q.Query(`
		SELECT id, category, name, icon, color, sort_order, is_rewatch_column, quick_slot
		FROM sections
		ORDER BY category, sort_order, name
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []models.CategorySection{}
	for rows.Next() {
		var sec models.CategorySection
		var cat string
		var rewatch int
		var quickSlot sql.NullString
		if err := rows.Scan(&sec.ID, &cat, &sec.Name, &sec.Icon, &sec.Color, &sec.Order, &rewatch, &quickSlot); err != nil {
			return nil, err
		}
		sec.Category = models.MainCategory(cat)
		sec.IsRewatchColumn = rewatch == 1
		if quickSlot.Valid {
			sec.QuickSlot = quickSlot.String
		}
		out = append(out, sec)
	}
	return out, rows.Err()
}

func (s *Service) listSubcategoriesMap(q queryer) (map[models.MainCategory][]string, error) {
	rows, err := q.Query(`
		SELECT category, name FROM subcategories ORDER BY category, sort_order, name
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := map[models.MainCategory][]string{
		models.CategoryAnime: {},
		models.CategoryManga: {},
		models.CategoryMovie: {},
	}
	for rows.Next() {
		var cat, name string
		if err := rows.Scan(&cat, &name); err != nil {
			return nil, err
		}
		mc := models.MainCategory(cat)
		out[mc] = append(out[mc], name)
	}
	return out, rows.Err()
}

func decodeFlags(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return []string{}
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err == nil {
		return out
	}
	parts := strings.Split(raw, ",")
	out = []string{}
	for _, p := range parts {
		t := strings.TrimSpace(p)
		if t != "" {
			out = append(out, t)
		}
	}
	return out
}

func encodeFlags(flags []string) string {
	if flags == nil {
		flags = []string{}
	}
	b, err := json.Marshal(flags)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func decodeAltTitles(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "[]" {
		return nil
	}
	var out []string
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil
	}
	return normalizeAltTitles(out)
}

func normalizeAltTitles(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, s := range in {
		t := strings.TrimSpace(s)
		if t == "" {
			continue
		}
		k := strings.ToLower(t)
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, t)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func encodeAltTitles(titles []string) string {
	clean := normalizeAltTitles(titles)
	if len(clean) == 0 {
		return "[]"
	}
	b, err := json.Marshal(clean)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func normalizeSource(raw string, hasURL bool) string {
	if !hasURL {
		return ""
	}
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || !models.ValidArtworkSources[s] {
		return "manual"
	}
	return s
}

func attachPartEpisodes(q queryer, entries []models.MediaEntry) error {
	byPart := map[string]*models.MediaPart{}
	for i := range entries {
		for j := range entries[i].Parts {
			byPart[entries[i].Parts[j].ID] = &entries[i].Parts[j]
		}
	}
	if len(byPart) == 0 {
		return nil
	}
	rows, err := q.Query(`SELECT part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec FROM part_episodes ORDER BY part_id, episode_num`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var partID string
		var ep models.PartEpisode
		var dur sql.NullInt64
		if err := rows.Scan(&partID, &ep.EpisodeNum, &ep.Title, &ep.YouTubeVideoID, &ep.JellyfinEpisodeID, &dur); err != nil {
			return err
		}
		if dur.Valid {
			v := int(dur.Int64)
			ep.DurationSec = &v
		}
		if part, ok := byPart[partID]; ok {
			part.Episodes = append(part.Episodes, ep)
		}
	}
	return rows.Err()
}

func (s *Service) listMedia(q queryer) ([]models.MediaEntry, error) {
	rows, err := q.Query(`
		SELECT m.id, m.title, m.category, sc.name, m.section_id,
		       m.is_home, m.is_banner, m.is_rewatch, m.rating,
		       m.cover_url, m.banner_url, m.cover_source, m.banner_source,
		       m.artwork_flags, m.last_scanned_at,
		       m.position, m.anilist_id, m.mangadex_id, m.tmdb_id,
		       m.next_airing_ep, m.next_airing_at,
		       m.latest_chapter, m.mangaupdates_id, m.chapter_count_source,
		       m.fallback_cover_url, m.stream_url, m.jellyfin_item_id, m.youtube_video_id, m.alt_titles_json,
		       m.synopsis, m.release_year, m.notes,
		       m.created_at, m.updated_at
		FROM media m
		JOIN subcategories sc ON sc.id = m.subcategory_id
		ORDER BY m.position ASC, m.updated_at DESC, m.id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	entries := []models.MediaEntry{}
	idxByID := map[string]int{}
	for rows.Next() {
		var e models.MediaEntry
		var cat, rawFlags, rawAltTitles string
		var isHome, isBanner, isRewatch int
		var aniID, tmdbID, nextEp, nextAt, muID, relYear sql.NullInt64
		var latestCh sql.NullFloat64
		if err := rows.Scan(
			&e.ID, &e.Title, &cat, &e.Subcategory, &e.SectionID,
			&isHome, &isBanner, &isRewatch, &e.Rating,
			&e.CoverURL, &e.BannerURL, &e.CoverSource, &e.BannerSource,
			&rawFlags, &e.LastScannedAt,
			&e.Position, &aniID, &e.MangaDexID, &tmdbID,
			&nextEp, &nextAt,
			&latestCh, &muID, &e.ChapterCountSource,
			&e.FallbackCoverURL, &e.StreamURL, &e.JellyfinItemID, &e.YouTubeVideoID, &rawAltTitles,
			&e.Synopsis, &relYear, &e.Notes,
			&e.CreatedAt, &e.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if relYear.Valid {
			v := int(relYear.Int64)
			e.ReleaseYear = &v
		}
		if latestCh.Valid {
			v := latestCh.Float64
			e.LatestChapter = &v
		}
		if muID.Valid {
			v := int(muID.Int64)
			e.MangaUpdatesID = &v
		}
		if aniID.Valid {
			v := int(aniID.Int64)
			e.AniListID = &v
		}
		if tmdbID.Valid {
			v := int(tmdbID.Int64)
			e.TMDBID = &v
		}
		if nextEp.Valid {
			v := int(nextEp.Int64)
			e.NextAiringEp = &v
		}
		if nextAt.Valid {
			v := nextAt.Int64
			e.NextAiringAt = &v
		}
		e.Category = models.MainCategory(cat)
		e.IsHome = isHome == 1
		e.IsBanner = isBanner == 1
		e.IsRewatch = isRewatch == 1
		e.ArtworkFlags = decodeFlags(rawFlags)
		e.AltTitles = decodeAltTitles(rawAltTitles)
		e.Labels = []string{}
		e.Parts = []models.MediaPart{}
		e.RelatedIDs = []string{}
		idxByID[e.ID] = len(entries)
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return entries, nil
	}

	// Parts
	pRows, err := q.Query(`
		SELECT id, media_id, label, current_ep, total_eps, stream_url, sort_order, youtube_playlist_id, youtube_channel, youtube_source_locked, jellyfin_season_id
		FROM parts
		ORDER BY media_id, sort_order, id
	`)
	if err != nil {
		return nil, err
	}
	defer pRows.Close()
	for pRows.Next() {
		var p models.MediaPart
		var mediaID string
		var total sql.NullInt64
		var ytLocked int
		if err := pRows.Scan(&p.ID, &mediaID, &p.Label, &p.Current, &total, &p.StreamURL, &p.Order, &p.YouTubePlaylistID, &p.YouTubeChannel, &ytLocked, &p.JellyfinSeasonID); err != nil {
			return nil, err
		}
		p.YouTubeSourceLocked = ytLocked == 1
		if total.Valid {
			v := int(total.Int64)
			p.Total = &v
		}
		if idx, ok := idxByID[mediaID]; ok {
			entries[idx].Parts = append(entries[idx].Parts, p)
		}
	}
	if err := pRows.Err(); err != nil {
		return nil, err
	}

	// Labels
	lRows, err := q.Query(`SELECT media_id, label FROM media_labels ORDER BY media_id, label`)
	if err != nil {
		return nil, err
	}
	defer lRows.Close()
	for lRows.Next() {
		var mediaID, label string
		if err := lRows.Scan(&mediaID, &label); err != nil {
			return nil, err
		}
		if idx, ok := idxByID[mediaID]; ok {
			entries[idx].Labels = append(entries[idx].Labels, label)
		}
	}
	if err := lRows.Err(); err != nil {
		return nil, err
	}

	// Relations
	rRows, err := q.Query(`SELECT media_id, related_media_id FROM media_relations ORDER BY media_id, related_media_id`)
	if err != nil {
		return nil, err
	}
	defer rRows.Close()
	for rRows.Next() {
		var mediaID, relID string
		if err := rRows.Scan(&mediaID, &relID); err != nil {
			return nil, err
		}
		if idx, ok := idxByID[mediaID]; ok {
			entries[idx].RelatedIDs = append(entries[idx].RelatedIDs, relID)
		}
	}
	if err := rRows.Err(); err != nil {
		return nil, err
	}

	if err := attachPartEpisodes(q, entries); err != nil {
		return nil, err
	}
	if err := attachPartSuwayomiLinks(q, entries); err != nil {
		return nil, err
	}
	return entries, nil
}

// GetMedia retrieves a single media entry by ID.
func (s *Service) GetMedia(id string) (models.MediaEntry, error) {
	return s.getMediaTx(s.db, id)
}

func (s *Service) getMediaTx(q queryer, id string) (models.MediaEntry, error) {
	var e models.MediaEntry
	var cat, rawFlags, rawAltTitles string
	var isHome, isBanner, isRewatch int
	var aniID, tmdbID, nextEp, nextAt, muID, relYear sql.NullInt64
	var latestCh sql.NullFloat64
	err := q.QueryRow(`
		SELECT m.id, m.title, m.category, sc.name, m.section_id,
		       m.is_home, m.is_banner, m.is_rewatch, m.rating,
		       m.cover_url, m.banner_url, m.cover_source, m.banner_source,
		       m.artwork_flags, m.last_scanned_at,
		       m.position, m.anilist_id, m.mangadex_id, m.tmdb_id,
		       m.next_airing_ep, m.next_airing_at,
		       m.latest_chapter, m.mangaupdates_id, m.chapter_count_source,
		       m.fallback_cover_url, m.stream_url, m.jellyfin_item_id, m.youtube_video_id, m.alt_titles_json,
		       m.synopsis, m.release_year, m.notes,
		       m.created_at, m.updated_at
		FROM media m
		JOIN subcategories sc ON sc.id = m.subcategory_id
		WHERE m.id = ?
	`, id).Scan(
		&e.ID, &e.Title, &cat, &e.Subcategory, &e.SectionID,
		&isHome, &isBanner, &isRewatch, &e.Rating,
		&e.CoverURL, &e.BannerURL, &e.CoverSource, &e.BannerSource,
		&rawFlags, &e.LastScannedAt,
		&e.Position, &aniID, &e.MangaDexID, &tmdbID,
		&nextEp, &nextAt,
		&latestCh, &muID, &e.ChapterCountSource,
		&e.FallbackCoverURL, &e.StreamURL, &e.JellyfinItemID, &e.YouTubeVideoID, &rawAltTitles,
		&e.Synopsis, &relYear, &e.Notes,
		&e.CreatedAt, &e.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return models.MediaEntry{}, notFound("media %q not found", id)
	}
	if err != nil {
		return models.MediaEntry{}, err
	}
	if relYear.Valid {
		v := int(relYear.Int64)
		e.ReleaseYear = &v
	}
	if latestCh.Valid {
		v := latestCh.Float64
		e.LatestChapter = &v
	}
	if muID.Valid {
		v := int(muID.Int64)
		e.MangaUpdatesID = &v
	}
	if aniID.Valid {
		v := int(aniID.Int64)
		e.AniListID = &v
	}
	if tmdbID.Valid {
		v := int(tmdbID.Int64)
		e.TMDBID = &v
	}
	if nextEp.Valid {
		v := int(nextEp.Int64)
		e.NextAiringEp = &v
	}
	if nextAt.Valid {
		v := nextAt.Int64
		e.NextAiringAt = &v
	}
	e.Category = models.MainCategory(cat)
	e.IsHome = isHome == 1
	e.IsBanner = isBanner == 1
	e.IsRewatch = isRewatch == 1
	e.ArtworkFlags = decodeFlags(rawFlags)
	e.AltTitles = decodeAltTitles(rawAltTitles)
	e.Labels = []string{}
	e.Parts = []models.MediaPart{}
	e.RelatedIDs = []string{}

	pRows, err := q.Query(`
		SELECT id, label, current_ep, total_eps, stream_url, sort_order, youtube_playlist_id, youtube_channel, youtube_source_locked, jellyfin_season_id
		FROM parts WHERE media_id = ? ORDER BY sort_order, id
	`, id)
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer pRows.Close()
	for pRows.Next() {
		var p models.MediaPart
		var total sql.NullInt64
		var ytLocked int
		if err := pRows.Scan(&p.ID, &p.Label, &p.Current, &total, &p.StreamURL, &p.Order, &p.YouTubePlaylistID, &p.YouTubeChannel, &ytLocked, &p.JellyfinSeasonID); err != nil {
			return models.MediaEntry{}, err
		}
		p.YouTubeSourceLocked = ytLocked == 1
		if total.Valid {
			v := int(total.Int64)
			p.Total = &v
		}
		e.Parts = append(e.Parts, p)
	}
	if err := pRows.Err(); err != nil {
		return models.MediaEntry{}, err
	}

	lRows, err := q.Query(`SELECT label FROM media_labels WHERE media_id = ? ORDER BY label`, id)
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer lRows.Close()
	for lRows.Next() {
		var l string
		if err := lRows.Scan(&l); err != nil {
			return models.MediaEntry{}, err
		}
		e.Labels = append(e.Labels, l)
	}
	if err := lRows.Err(); err != nil {
		return models.MediaEntry{}, err
	}

	rRows, err := q.Query(`SELECT related_media_id FROM media_relations WHERE media_id = ? ORDER BY related_media_id`, id)
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer rRows.Close()
	for rRows.Next() {
		var r string
		if err := rRows.Scan(&r); err != nil {
			return models.MediaEntry{}, err
		}
		e.RelatedIDs = append(e.RelatedIDs, r)
	}
	if err := rRows.Err(); err != nil {
		return models.MediaEntry{}, err
	}
	single := []models.MediaEntry{e}
	if err := attachPartEpisodes(q, single); err != nil {
		return models.MediaEntry{}, err
	}
	if err := attachPartSuwayomiLinks(q, single); err != nil {
		return models.MediaEntry{}, err
	}
	e = single[0]
	return e, nil
}

// CreateMediaInput defines the fields accepted by POST /api/v1/media.
type CreateMediaInput struct {
	ID                 string              `json:"id"`
	Title              string              `json:"title"`
	Category           models.MainCategory `json:"category"`
	Subcategory        string              `json:"subcategory"`
	SectionID          string              `json:"sectionId"`
	IsHome             bool                `json:"isHome"`
	IsBanner           bool                `json:"isBanner"`
	IsRewatch          bool                `json:"isRewatch"`
	Labels             []string            `json:"labels"`
	Rating             string              `json:"rating"`
	CoverURL           string              `json:"coverUrl"`
	BannerURL          string              `json:"bannerUrl"`
	CoverSource        string              `json:"coverSource"`
	BannerSource       string              `json:"bannerSource"`
	ArtworkFlags       []string            `json:"artworkFlags"`
	LastScannedAt      string              `json:"lastScannedAt"`
	Position           *int                `json:"position"`
	AniListID          *int                `json:"anilistId"`
	MangaDexID         string              `json:"mangadexId"`
	TMDBID             *int                `json:"tmdbId"`
	NextAiringEp       *int                `json:"nextAiringEp"`
	NextAiringAt       *int64              `json:"nextAiringAt"`
	LatestChapter      *float64            `json:"latestChapter"`
	MangaUpdatesID     *int                `json:"mangaupdatesId"`
	ChapterCountSource string              `json:"chapterCountSource"`
	FallbackCoverURL   string              `json:"fallbackCoverUrl"`
	StreamURL          string              `json:"streamUrl"`
	JellyfinItemID     string              `json:"jellyfinItemId"`
	YouTubeVideoID     string              `json:"youtubeVideoId"`
	AltTitles          []string            `json:"altTitles"`
	Synopsis           string              `json:"synopsis"`
	ReleaseYear        *int                `json:"releaseYear"`
	Notes              string              `json:"notes"`
	Parts              []models.MediaPart  `json:"parts"`
}

func resolveSubcategoryID(q queryer, category models.MainCategory, nameOrID string) (string, string, error) {
	trimmed := strings.TrimSpace(nameOrID)
	if trimmed == "" {
		var id, name string
		err := q.QueryRow(
			`SELECT id, name FROM subcategories WHERE category = ? ORDER BY sort_order, name LIMIT 1`,
			string(category),
		).Scan(&id, &name)
		if err != nil {
			return "", "", badRequest("no subcategory available for category %q", category)
		}
		return id, name, nil
	}
	var id, name string
	err := q.QueryRow(
		`SELECT id, name FROM subcategories WHERE category = ? AND (id = ? OR lower(name) = lower(?)) LIMIT 1`,
		string(category), trimmed, trimmed,
	).Scan(&id, &name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", badRequest("subcategory %q not found in category %q", trimmed, category)
	}
	if err != nil {
		return "", "", err
	}
	return id, name, nil
}

func validateSectionForCategory(q queryer, category models.MainCategory, sectionID string) (isRewatchCol bool, err error) {
	var secCat string
	var rewatch int
	err = q.QueryRow(`SELECT category, is_rewatch_column FROM sections WHERE id = ?`, sectionID).Scan(&secCat, &rewatch)
	if errors.Is(err, sql.ErrNoRows) {
		return false, badRequest("section %q not found", sectionID)
	}
	if err != nil {
		return false, err
	}
	if models.MainCategory(secCat) != category {
		return false, badRequest("section %q belongs to category %q, not %q", sectionID, secCat, category)
	}
	return rewatch == 1, nil
}

func normalizeLabels(labels []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range labels {
		l := strings.TrimSpace(raw)
		if l == "" || seen[l] {
			continue
		}
		seen[l] = true
		out = append(out, l)
	}
	return out
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// CreateMedia creates a new media entry along with optional initial parts and labels.
func (s *Service) CreateMedia(in CreateMediaInput) (models.MediaEntry, error) {
	title := strings.TrimSpace(in.Title)
	if title == "" {
		return models.MediaEntry{}, badRequest("title is required")
	}
	if len(title) > 240 {
		title = title[:240]
	}
	if !models.ValidCategories[in.Category] {
		return models.MediaEntry{}, badRequest("invalid category %q", in.Category)
	}
	rating := strings.TrimSpace(in.Rating)
	if rating == "" {
		rating = "Unrated"
	}
	if !models.ValidRatings[rating] {
		return models.MediaEntry{}, badRequest("invalid rating %q", rating)
	}
	coverURL, err := models.ValidateCoverURL(in.CoverURL)
	if err != nil {
		return models.MediaEntry{}, badRequest("invalid coverUrl: %s", err.Error())
	}
	bannerURL, err := models.ValidateCoverURL(in.BannerURL)
	if err != nil {
		return models.MediaEntry{}, badRequest("invalid bannerUrl: %s", err.Error())
	}
	fallbackCoverURL, err := models.ValidateCoverURL(in.FallbackCoverURL)
	if err != nil {
		return models.MediaEntry{}, badRequest("invalid fallbackCoverUrl: %s", err.Error())
	}
	streamURL, err := models.ValidateOptionalURL(in.StreamURL)
	if err != nil {
		return models.MediaEntry{}, badRequest("invalid streamUrl: %s", err.Error())
	}
	jellyfinItemID, err := models.ValidateJellyfinID(in.JellyfinItemID)
	if err != nil {
		return models.MediaEntry{}, badRequest("invalid jellyfinItemId: %s", err.Error())
	}
	youtubeVideoID, err := models.ValidateYouTubeVideoID(in.YouTubeVideoID)
	if err != nil {
		return models.MediaEntry{}, badRequest("invalid youtubeVideoId: %s", err.Error())
	}
	coverSource := normalizeSource(in.CoverSource, coverURL != "")
	bannerSource := normalizeSource(in.BannerSource, bannerURL != "")
	flags := in.ArtworkFlags
	if flags == nil {
		flags = models.ComputeArtworkFlags(coverURL, bannerURL)
	}

	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer func() { _ = tx.Rollback() }()

	subID, _, err := resolveSubcategoryID(tx, in.Category, in.Subcategory)
	if err != nil {
		return models.MediaEntry{}, err
	}

	sectionID := strings.TrimSpace(in.SectionID)
	if sectionID == "" {
		err = tx.QueryRow(
			`SELECT id FROM sections WHERE category = ? AND is_rewatch_column = 0 ORDER BY sort_order LIMIT 1`,
			string(in.Category),
		).Scan(&sectionID)
		if err != nil {
			return models.MediaEntry{}, badRequest("no default section found for category %q", in.Category)
		}
	}
	isRewatchCol, err := validateSectionForCategory(tx, in.Category, sectionID)
	if err != nil {
		return models.MediaEntry{}, err
	}
	isRewatch := in.IsRewatch
	if isRewatchCol {
		isRewatch = true
		var nonRewatchID string
		if err := tx.QueryRow(
			`SELECT id FROM sections WHERE category = ? AND is_rewatch_column = 0 ORDER BY sort_order LIMIT 1`,
			string(in.Category),
		).Scan(&nonRewatchID); err == nil {
			sectionID = nonRewatchID
		}
	}

	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = models.GenerateID("entry")
	}
	now := models.NowISO()

	position := 0
	if in.Position != nil {
		position = *in.Position
	} else {
		var maxPos sql.NullInt64
		if err := tx.QueryRow(
			`SELECT MAX(position) FROM media WHERE category = ? AND is_rewatch = ? AND section_id = ?`,
			string(in.Category), boolToInt(isRewatch), sectionID,
		).Scan(&maxPos); err == nil && maxPos.Valid {
			position = int(maxPos.Int64) + 1
		}
	}

	var aniID, tmdbID, nextEp, nextAt, muID, relYear sql.NullInt64
	var latestCh sql.NullFloat64
	if in.AniListID != nil && *in.AniListID > 0 {
		aniID = sql.NullInt64{Int64: int64(*in.AniListID), Valid: true}
	}
	if in.TMDBID != nil && *in.TMDBID > 0 {
		tmdbID = sql.NullInt64{Int64: int64(*in.TMDBID), Valid: true}
	}
	if in.NextAiringEp != nil && *in.NextAiringEp > 0 {
		nextEp = sql.NullInt64{Int64: int64(*in.NextAiringEp), Valid: true}
	}
	if in.NextAiringAt != nil && *in.NextAiringAt > 0 {
		nextAt = sql.NullInt64{Int64: *in.NextAiringAt, Valid: true}
	}
	if in.LatestChapter != nil && *in.LatestChapter > 0 {
		latestCh = sql.NullFloat64{Float64: *in.LatestChapter, Valid: true}
	}
	if in.MangaUpdatesID != nil && *in.MangaUpdatesID > 0 {
		muID = sql.NullInt64{Int64: int64(*in.MangaUpdatesID), Valid: true}
	}
	if in.ReleaseYear != nil && *in.ReleaseYear > 0 {
		relYear = sql.NullInt64{Int64: int64(*in.ReleaseYear), Valid: true}
	}

	if _, err := tx.Exec(`
		INSERT INTO media (
			id, title, category, subcategory_id, section_id,
			is_home, is_banner, is_rewatch, rating,
			cover_url, banner_url, cover_source, banner_source,
			artwork_flags, last_scanned_at,
			position, anilist_id, mangadex_id, tmdb_id,
			next_airing_ep, next_airing_at,
			latest_chapter, mangaupdates_id, chapter_count_source,
			fallback_cover_url, stream_url, jellyfin_item_id, youtube_video_id, alt_titles_json,
			synopsis, release_year, notes,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		id, title, string(in.Category), subID, sectionID,
		boolToInt(in.IsHome), boolToInt(in.IsBanner), boolToInt(isRewatch), rating,
		coverURL, bannerURL, coverSource, bannerSource,
		encodeFlags(flags), strings.TrimSpace(in.LastScannedAt),
		position, aniID, strings.TrimSpace(in.MangaDexID), tmdbID,
		nextEp, nextAt,
		latestCh, muID, strings.TrimSpace(in.ChapterCountSource),
		fallbackCoverURL, streamURL, jellyfinItemID, youtubeVideoID, encodeAltTitles(in.AltTitles),
		strings.TrimSpace(in.Synopsis), relYear, strings.TrimSpace(in.Notes), now, now,
	); err != nil {
		return models.MediaEntry{}, err
	}

	for _, label := range normalizeLabels(in.Labels) {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO media_labels (media_id, label) VALUES (?, ?)`, id, label); err != nil {
			return models.MediaEntry{}, err
		}
	}

	if in.Category != models.CategoryMovie {
		for idx, p := range in.Parts {
			pID := strings.TrimSpace(p.ID)
			if pID == "" {
				pID = models.GenerateID("part")
			}
			pLabel := strings.TrimSpace(p.Label)
			if pLabel == "" {
				pLabel = fmt.Sprintf("Part %d", idx+1)
			}
			pURL, err := models.ValidateOptionalURL(p.StreamURL)
			if err != nil {
				return models.MediaEntry{}, badRequest("invalid part streamUrl: %s", err.Error())
			}
			pYTPlaylist, err := models.ValidateYouTubePlaylistID(p.YouTubePlaylistID)
			if err != nil {
				return models.MediaEntry{}, badRequest("invalid part youtubePlaylistId: %s", err.Error())
			}
			pJellySeason, err := models.ValidateJellyfinID(p.JellyfinSeasonID)
			if err != nil {
				return models.MediaEntry{}, badRequest("invalid part jellyfinSeasonId: %s", err.Error())
			}
			cur := roundEp(math.Max(0, p.Current))
			var total sql.NullInt64
			if p.Total != nil && *p.Total > 0 {
				total = sql.NullInt64{Int64: int64(*p.Total), Valid: true}
				if cur > float64(*p.Total) {
					cur = float64(*p.Total)
				}
			}
			order := p.Order
			if order == 0 && idx > 0 {
				order = idx
			}
			if _, err := tx.Exec(`
				INSERT INTO parts (id, media_id, label, current_ep, total_eps, stream_url, sort_order, youtube_playlist_id, youtube_channel, youtube_source_locked, jellyfin_season_id)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`, pID, id, pLabel, cur, total, pURL, order, pYTPlaylist, strings.TrimSpace(p.YouTubeChannel), boolToInt(p.YouTubeSourceLocked), pJellySeason); err != nil {
				return models.MediaEntry{}, err
			}
			for _, ep := range p.Episodes {
				if ep.EpisodeNum <= 0 {
					continue
				}
				var dur sql.NullInt64
				if ep.DurationSec != nil {
					dur = sql.NullInt64{Int64: int64(*ep.DurationSec), Valid: true}
				}
				if _, err := tx.Exec(`INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, pID, ep.EpisodeNum, strings.TrimSpace(ep.Title), strings.TrimSpace(ep.YouTubeVideoID), strings.TrimSpace(ep.JellyfinEpisodeID), dur, now); err != nil {
					return models.MediaEntry{}, err
				}
			}
			if p.SuwayomiLink != nil && p.SuwayomiLink.MangaID > 0 {
				if _, err := tx.Exec(`INSERT OR REPLACE INTO part_suwayomi_links (part_id, manga_id, manga_url, updated_at) VALUES (?, ?, ?, ?)`, pID, p.SuwayomiLink.MangaID, strings.TrimSpace(p.SuwayomiLink.MangaURL), now); err != nil {
					return models.MediaEntry{}, err
				}
			}
		}
	}

	entry, err := s.getMediaTx(tx, id)
	if err != nil {
		return models.MediaEntry{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaEntry{}, err
	}
	return entry, nil
}

// UpdateMediaInput defines partial update fields accepted by PATCH /api/v1/media/{id}.
type UpdateMediaInput struct {
	Title              *string              `json:"title"`
	Category           *models.MainCategory `json:"category"`
	Subcategory        *string              `json:"subcategory"`
	SectionID          *string              `json:"sectionId"`
	IsHome             *bool                `json:"isHome"`
	IsBanner           *bool                `json:"isBanner"`
	IsRewatch          *bool                `json:"isRewatch"`
	Labels             *[]string            `json:"labels"`
	Rating             *string              `json:"rating"`
	CoverURL           *string              `json:"coverUrl"`
	BannerURL          *string              `json:"bannerUrl"`
	CoverSource        *string              `json:"coverSource"`
	BannerSource       *string              `json:"bannerSource"`
	ArtworkFlags       *[]string            `json:"artworkFlags"`
	LastScannedAt      *string              `json:"lastScannedAt"`
	Position           *int                 `json:"position"`
	AniListID          *int                 `json:"anilistId"`
	ClearAniListID     bool                 `json:"clearAniListId"`
	MangaDexID         *string              `json:"mangadexId"`
	TMDBID             *int                 `json:"tmdbId"`
	ClearTMDBID        bool                 `json:"clearTmdbId"`
	NextAiringEp       *int                 `json:"nextAiringEp"`
	NextAiringAt       *int64               `json:"nextAiringAt"`
	ClearNextAiring    bool                 `json:"clearNextAiring"`
	LatestChapter      *float64             `json:"latestChapter"`
	ClearLatestChapter bool                 `json:"clearLatestChapter"`
	MangaUpdatesID     *int                 `json:"mangaupdatesId"`
	ClearMangaUpdates  bool                 `json:"clearMangaUpdatesId"`
	ChapterCountSource *string              `json:"chapterCountSource"`
	FallbackCoverURL   *string              `json:"fallbackCoverUrl"`
	StreamURL          *string              `json:"streamUrl"`
	JellyfinItemID     *string              `json:"jellyfinItemId"`
	YouTubeVideoID     *string              `json:"youtubeVideoId"`
	AltTitles          *[]string            `json:"altTitles"`
	Synopsis           *string              `json:"synopsis"`
	ReleaseYear        *int                 `json:"releaseYear"`
	ClearReleaseYear   bool                 `json:"clearReleaseYear"`
	Notes              *string              `json:"notes"`
}

// UpdateMedia applies partial updates while preserving all domain invariants:
// - Moving into a ReWatch/ReRead section sets isRewatch=true while preserving prior non-rewatch sectionId.
// - Moving into a non-rewatch section sets isRewatch=false and updates sectionId atomically.
// - Toggling isRewatch directly preserves sectionId.
func (s *Service) UpdateMedia(id string, in UpdateMediaInput) (models.MediaEntry, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaEntry{}, err
	}
	defer func() { _ = tx.Rollback() }()

	existing, err := s.getMediaTx(tx, id)
	if err != nil {
		return models.MediaEntry{}, err
	}

	title := existing.Title
	if in.Title != nil {
		t := strings.TrimSpace(*in.Title)
		if t == "" {
			return models.MediaEntry{}, badRequest("title cannot be empty")
		}
		if len(t) > 240 {
			t = t[:240]
		}
		title = t
	}

	category := existing.Category
	if in.Category != nil {
		if !models.ValidCategories[*in.Category] {
			return models.MediaEntry{}, badRequest("invalid category %q", *in.Category)
		}
		category = *in.Category
	}

	subName := existing.Subcategory
	if in.Subcategory != nil {
		subName = *in.Subcategory
	}
	subID, _, err := resolveSubcategoryID(tx, category, subName)
	if err != nil {
		return models.MediaEntry{}, err
	}

	sectionID := existing.SectionID
	isRewatch := existing.IsRewatch
	if in.IsRewatch != nil {
		isRewatch = *in.IsRewatch
	}
	if in.SectionID != nil {
		targetSecID := strings.TrimSpace(*in.SectionID)
		isRewatchCol, err := validateSectionForCategory(tx, category, targetSecID)
		if err != nil {
			return models.MediaEntry{}, err
		}
		if isRewatchCol {
			isRewatch = true
			// Preserve existing non-rewatch sectionId if caller is moving into rewatch.
			if in.IsRewatch == nil && category == existing.Category {
				sectionID = existing.SectionID
			}
		} else {
			sectionID = targetSecID
			// Moving to a non-rewatch column clears isRewatch unless caller explicitly set true.
			if in.IsRewatch == nil {
				isRewatch = false
			}
		}
	}

	isHome := existing.IsHome
	if in.IsHome != nil {
		isHome = *in.IsHome
	}
	isBanner := existing.IsBanner
	if in.IsBanner != nil {
		isBanner = *in.IsBanner
	}
	rating := existing.Rating
	if in.Rating != nil {
		r := strings.TrimSpace(*in.Rating)
		if !models.ValidRatings[r] {
			return models.MediaEntry{}, badRequest("invalid rating %q", r)
		}
		rating = r
	}

	coverURL := existing.CoverURL
	coverSource := existing.CoverSource
	if in.CoverURL != nil {
		coverURL, err = models.ValidateCoverURL(*in.CoverURL)
		if err != nil {
			return models.MediaEntry{}, badRequest("invalid coverUrl: %s", err.Error())
		}
		if in.CoverSource != nil {
			coverSource = normalizeSource(*in.CoverSource, coverURL != "")
		} else if coverURL == "" {
			coverSource = ""
		} else if coverURL != existing.CoverURL {
			coverSource = "manual"
		}
	} else if in.CoverSource != nil {
		coverSource = normalizeSource(*in.CoverSource, coverURL != "")
	}

	bannerURL := existing.BannerURL
	bannerSource := existing.BannerSource
	if in.BannerURL != nil {
		bannerURL, err = models.ValidateCoverURL(*in.BannerURL)
		if err != nil {
			return models.MediaEntry{}, badRequest("invalid bannerUrl: %s", err.Error())
		}
		if in.BannerSource != nil {
			bannerSource = normalizeSource(*in.BannerSource, bannerURL != "")
		} else if bannerURL == "" {
			bannerSource = ""
		} else if bannerURL != existing.BannerURL {
			bannerSource = "manual"
		}
	} else if in.BannerSource != nil {
		bannerSource = normalizeSource(*in.BannerSource, bannerURL != "")
	}

	flags := existing.ArtworkFlags
	if in.ArtworkFlags != nil {
		flags = *in.ArtworkFlags
	} else if in.CoverURL != nil || in.BannerURL != nil {
		flags = models.ComputeArtworkFlags(coverURL, bannerURL)
	}
	lastScannedAt := existing.LastScannedAt
	if in.LastScannedAt != nil {
		lastScannedAt = strings.TrimSpace(*in.LastScannedAt)
	}

	fallbackCoverURL := existing.FallbackCoverURL
	if in.FallbackCoverURL != nil {
		fallbackCoverURL, err = models.ValidateCoverURL(*in.FallbackCoverURL)
		if err != nil {
			return models.MediaEntry{}, badRequest("invalid fallbackCoverUrl: %s", err.Error())
		}
	}
	streamURL := existing.StreamURL
	if in.StreamURL != nil {
		streamURL, err = models.ValidateOptionalURL(*in.StreamURL)
		if err != nil {
			return models.MediaEntry{}, badRequest("invalid streamUrl: %s", err.Error())
		}
	}
	jellyfinItemID := existing.JellyfinItemID
	if in.JellyfinItemID != nil {
		jellyfinItemID, err = models.ValidateJellyfinID(*in.JellyfinItemID)
		if err != nil {
			return models.MediaEntry{}, badRequest("invalid jellyfinItemId: %s", err.Error())
		}
	}
	youtubeVideoID := existing.YouTubeVideoID
	if in.YouTubeVideoID != nil {
		youtubeVideoID, err = models.ValidateYouTubeVideoID(*in.YouTubeVideoID)
		if err != nil {
			return models.MediaEntry{}, badRequest("invalid youtubeVideoId: %s", err.Error())
		}
	}

	position := existing.Position
	if in.Position != nil {
		position = *in.Position
	} else if category != existing.Category || sectionID != existing.SectionID || isRewatch != existing.IsRewatch {
		var maxPos sql.NullInt64
		if err := tx.QueryRow(
			`SELECT MAX(position) FROM media WHERE category = ? AND is_rewatch = ? AND section_id = ? AND id != ?`,
			string(category), boolToInt(isRewatch), sectionID, id,
		).Scan(&maxPos); err == nil && maxPos.Valid {
			position = int(maxPos.Int64) + 1
		} else {
			position = 0
		}
	}

	var aniID sql.NullInt64
	if !in.ClearAniListID {
		if in.AniListID != nil && *in.AniListID > 0 {
			aniID = sql.NullInt64{Int64: int64(*in.AniListID), Valid: true}
		} else if existing.AniListID != nil && *existing.AniListID > 0 {
			aniID = sql.NullInt64{Int64: int64(*existing.AniListID), Valid: true}
		}
	}
	mangaDexID := existing.MangaDexID
	if in.MangaDexID != nil {
		mangaDexID = strings.TrimSpace(*in.MangaDexID)
	}
	var tmdbID sql.NullInt64
	if !in.ClearTMDBID {
		if in.TMDBID != nil && *in.TMDBID > 0 {
			tmdbID = sql.NullInt64{Int64: int64(*in.TMDBID), Valid: true}
		} else if existing.TMDBID != nil && *existing.TMDBID > 0 {
			tmdbID = sql.NullInt64{Int64: int64(*existing.TMDBID), Valid: true}
		}
	}
	var nextEp, nextAt sql.NullInt64
	if !in.ClearNextAiring {
		if in.NextAiringEp != nil && *in.NextAiringEp > 0 {
			nextEp = sql.NullInt64{Int64: int64(*in.NextAiringEp), Valid: true}
		} else if existing.NextAiringEp != nil && *existing.NextAiringEp > 0 {
			nextEp = sql.NullInt64{Int64: int64(*existing.NextAiringEp), Valid: true}
		}
		if in.NextAiringAt != nil && *in.NextAiringAt > 0 {
			nextAt = sql.NullInt64{Int64: *in.NextAiringAt, Valid: true}
		} else if existing.NextAiringAt != nil && *existing.NextAiringAt > 0 {
			nextAt = sql.NullInt64{Int64: *existing.NextAiringAt, Valid: true}
		}
	}

	var latestCh sql.NullFloat64
	chapterSource := existing.ChapterCountSource
	if !in.ClearLatestChapter {
		if in.LatestChapter != nil && *in.LatestChapter > 0 {
			latestCh = sql.NullFloat64{Float64: *in.LatestChapter, Valid: true}
			if in.ChapterCountSource != nil {
				chapterSource = strings.TrimSpace(*in.ChapterCountSource)
			} else if existing.LatestChapter == nil || *existing.LatestChapter != *in.LatestChapter {
				chapterSource = "manual"
			}
		} else if existing.LatestChapter != nil && *existing.LatestChapter > 0 {
			latestCh = sql.NullFloat64{Float64: *existing.LatestChapter, Valid: true}
		}
	} else {
		chapterSource = ""
	}
	if in.ChapterCountSource != nil && !in.ClearLatestChapter {
		chapterSource = strings.TrimSpace(*in.ChapterCountSource)
	}

	var muID sql.NullInt64
	if !in.ClearMangaUpdates {
		if in.MangaUpdatesID != nil && *in.MangaUpdatesID > 0 {
			muID = sql.NullInt64{Int64: int64(*in.MangaUpdatesID), Valid: true}
		} else if existing.MangaUpdatesID != nil && *existing.MangaUpdatesID > 0 {
			muID = sql.NullInt64{Int64: int64(*existing.MangaUpdatesID), Valid: true}
		}
	}

	altTitles := existing.AltTitles
	if in.AltTitles != nil {
		altTitles = *in.AltTitles
	}
	synopsis := existing.Synopsis
	if in.Synopsis != nil {
		synopsis = strings.TrimSpace(*in.Synopsis)
	}
	var relYear sql.NullInt64
	if !in.ClearReleaseYear {
		if in.ReleaseYear != nil && *in.ReleaseYear > 0 {
			relYear = sql.NullInt64{Int64: int64(*in.ReleaseYear), Valid: true}
		} else if existing.ReleaseYear != nil && *existing.ReleaseYear > 0 {
			relYear = sql.NullInt64{Int64: int64(*existing.ReleaseYear), Valid: true}
		}
	}
	notes := existing.Notes
	if in.Notes != nil {
		notes = strings.TrimSpace(*in.Notes)
	}

	now := models.NowISO()
	if _, err := tx.Exec(`
		UPDATE media
		SET title = ?, category = ?, subcategory_id = ?, section_id = ?,
		    is_home = ?, is_banner = ?, is_rewatch = ?, rating = ?,
		    cover_url = ?, banner_url = ?, cover_source = ?, banner_source = ?,
		    artwork_flags = ?, last_scanned_at = ?,
		    position = ?, anilist_id = ?, mangadex_id = ?, tmdb_id = ?,
		    next_airing_ep = ?, next_airing_at = ?,
		    latest_chapter = ?, mangaupdates_id = ?, chapter_count_source = ?,
		    fallback_cover_url = ?, stream_url = ?, jellyfin_item_id = ?, youtube_video_id = ?, alt_titles_json = ?,
		    synopsis = ?, release_year = ?, notes = ?, updated_at = ?
		WHERE id = ?
	`,
		title, string(category), subID, sectionID,
		boolToInt(isHome), boolToInt(isBanner), boolToInt(isRewatch), rating,
		coverURL, bannerURL, coverSource, bannerSource,
		encodeFlags(flags), lastScannedAt,
		position, aniID, mangaDexID, tmdbID,
		nextEp, nextAt,
		latestCh, muID, chapterSource,
		fallbackCoverURL, streamURL, jellyfinItemID, youtubeVideoID, encodeAltTitles(altTitles),
		synopsis, relYear, notes, now, id,
	); err != nil {
		return models.MediaEntry{}, err
	}

	if category == models.CategoryMovie && existing.Category != models.CategoryMovie {
		if _, err := tx.Exec(`DELETE FROM parts WHERE media_id = ?`, id); err != nil {
			return models.MediaEntry{}, err
		}
	}

	if in.Labels != nil {
		if _, err := tx.Exec(`DELETE FROM media_labels WHERE media_id = ?`, id); err != nil {
			return models.MediaEntry{}, err
		}
		for _, label := range normalizeLabels(*in.Labels) {
			if _, err := tx.Exec(`INSERT OR IGNORE INTO media_labels (media_id, label) VALUES (?, ?)`, id, label); err != nil {
				return models.MediaEntry{}, err
			}
		}
	}

	updated, err := s.getMediaTx(tx, id)
	if err != nil {
		return models.MediaEntry{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaEntry{}, err
	}
	return updated, nil
}

// DeleteMedia deletes a media entry and cascades parts/labels/relations.
func (s *Service) DeleteMedia(id string) error {
	res, err := s.db.Exec(`DELETE FROM media WHERE id = ?`, id)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return notFound("media %q not found", id)
	}
	return nil
}

func roundEp(v float64) float64 {
	return math.Round(v*100) / 100
}

// CreatePartInput defines fields accepted by POST /api/v1/media/{id}/parts.
type CreatePartInput struct {
	ID                string               `json:"id"`
	Label             string               `json:"label"`
	Current           float64              `json:"current"`
	Total             *int                 `json:"total"`
	StreamURL         string               `json:"streamUrl"`
	Order             *int                 `json:"order"`
	YouTubePlaylistID   string               `json:"youtubePlaylistId"`
	YouTubeChannel      string               `json:"youtubeChannel"`
	YouTubeSourceLocked bool                 `json:"youtubeSourceLocked"`
	JellyfinSeasonID    string               `json:"jellyfinSeasonId"`
	Episodes            []models.PartEpisode `json:"episodes"`
}

// AddPart adds a part to an anime or manga entry.
func (s *Service) AddPart(mediaID string, in CreatePartInput) (models.MediaPart, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaPart{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var cat string
	err = tx.QueryRow(`SELECT category FROM media WHERE id = ?`, mediaID).Scan(&cat)
	if errors.Is(err, sql.ErrNoRows) {
		return models.MediaPart{}, notFound("media %q not found", mediaID)
	}
	if err != nil {
		return models.MediaPart{}, err
	}
	if models.MainCategory(cat) == models.CategoryMovie {
		return models.MediaPart{}, badRequest("movies cannot have parts")
	}

	label := strings.TrimSpace(in.Label)
	if label == "" {
		return models.MediaPart{}, badRequest("part label is required")
	}
	streamURL, err := models.ValidateOptionalURL(in.StreamURL)
	if err != nil {
		return models.MediaPart{}, badRequest("invalid streamUrl: %s", err.Error())
	}
	ytPlaylist, err := models.ValidateYouTubePlaylistID(in.YouTubePlaylistID)
	if err != nil {
		return models.MediaPart{}, badRequest("invalid youtubePlaylistId: %s", err.Error())
	}
	jellySeason, err := models.ValidateJellyfinID(in.JellyfinSeasonID)
	if err != nil {
		return models.MediaPart{}, badRequest("invalid jellyfinSeasonId: %s", err.Error())
	}
	ytChannel := strings.TrimSpace(in.YouTubeChannel)
	if len(ytChannel) > 80 {
		ytChannel = ytChannel[:80]
	}

	var order int
	if in.Order != nil {
		order = *in.Order
	} else {
		var maxOrder sql.NullInt64
		if err := tx.QueryRow(`SELECT MAX(sort_order) FROM parts WHERE media_id = ?`, mediaID).Scan(&maxOrder); err != nil {
			return models.MediaPart{}, err
		}
		if maxOrder.Valid {
			order = int(maxOrder.Int64) + 1
		}
	}

	cur := roundEp(math.Max(0, in.Current))
	var total sql.NullInt64
	var totalPtr *int
	if in.Total != nil && *in.Total > 0 {
		t := *in.Total
		total = sql.NullInt64{Int64: int64(t), Valid: true}
		totalPtr = &t
		if cur > float64(t) {
			cur = float64(t)
		}
	}

	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = models.GenerateID("part")
	}

	if _, err := tx.Exec(`
		INSERT INTO parts (id, media_id, label, current_ep, total_eps, stream_url, sort_order, youtube_playlist_id, youtube_channel, youtube_source_locked, jellyfin_season_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, id, mediaID, label, cur, total, streamURL, order, ytPlaylist, ytChannel, boolToInt(in.YouTubeSourceLocked), jellySeason); err != nil {
		return models.MediaPart{}, err
	}
	for _, ep := range in.Episodes {
		if ep.EpisodeNum <= 0 {
			continue
		}
		var dur sql.NullInt64
		if ep.DurationSec != nil {
			dur = sql.NullInt64{Int64: int64(*ep.DurationSec), Valid: true}
		}
		if _, err := tx.Exec(`INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, ep.EpisodeNum, strings.TrimSpace(ep.Title), strings.TrimSpace(ep.YouTubeVideoID), strings.TrimSpace(ep.JellyfinEpisodeID), dur, models.NowISO()); err != nil {
			return models.MediaPart{}, err
		}
	}
	if _, err := tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, models.NowISO(), mediaID); err != nil {
		return models.MediaPart{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaPart{}, err
	}

	return models.MediaPart{
		ID:                  id,
		Label:               label,
		Current:             cur,
		Total:               totalPtr,
		StreamURL:           streamURL,
		Order:               order,
		YouTubePlaylistID:   ytPlaylist,
		YouTubeChannel:      ytChannel,
		YouTubeSourceLocked: in.YouTubeSourceLocked,
		JellyfinSeasonID:    jellySeason,
	}, nil
}

// UpdatePartInput defines fields accepted by PATCH /api/v1/parts/{id}.
// STRICT RULE: Never mutates media.section_id or media.is_rewatch.
type UpdatePartInput struct {
	Label               *string  `json:"label"`
	Current             *float64 `json:"current"`
	Delta               *float64 `json:"delta"`
	Total               *int     `json:"total"`
	ClearTotal          bool     `json:"clearTotal"`
	StreamURL           *string  `json:"streamUrl"`
	Order               *int     `json:"order"`
	YouTubePlaylistID   *string  `json:"youtubePlaylistId"`
	YouTubeChannel      *string  `json:"youtubeChannel"`
	YouTubeSourceLocked *bool    `json:"youtubeSourceLocked"`
	JellyfinSeasonID    *string  `json:"jellyfinSeasonId"`
}

// UpdatePart updates a part's label/progress/total/url WITHOUT mutating parent status.
func (s *Service) UpdatePart(partID string, in UpdatePartInput) (models.MediaPart, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.MediaPart{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var mediaID, label, streamURL, ytPlaylist, ytChannel, jellySeason string
	var cur float64
	var total sql.NullInt64
	var order, ytLocked int
	err = tx.QueryRow(`
		SELECT media_id, label, current_ep, total_eps, stream_url, sort_order, youtube_playlist_id, youtube_channel, youtube_source_locked, jellyfin_season_id
		FROM parts WHERE id = ?
	`, partID).Scan(&mediaID, &label, &cur, &total, &streamURL, &order, &ytPlaylist, &ytChannel, &ytLocked, &jellySeason)
	if errors.Is(err, sql.ErrNoRows) {
		return models.MediaPart{}, notFound("part %q not found", partID)
	}
	if err != nil {
		return models.MediaPart{}, err
	}

	if in.Label != nil {
		l := strings.TrimSpace(*in.Label)
		if l == "" {
			return models.MediaPart{}, badRequest("part label cannot be empty")
		}
		label = l
	}
	if in.ClearTotal {
		total = sql.NullInt64{Valid: false}
	} else if in.Total != nil {
		if *in.Total <= 0 {
			total = sql.NullInt64{Valid: false}
		} else {
			total = sql.NullInt64{Int64: int64(*in.Total), Valid: true}
		}
	}

	if in.Current != nil {
		cur = *in.Current
	} else if in.Delta != nil {
		cur += *in.Delta
	}
	cur = roundEp(math.Max(0, cur))
	if total.Valid && cur > float64(total.Int64) {
		cur = float64(total.Int64)
	}

	if in.StreamURL != nil {
		streamURL, err = models.ValidateOptionalURL(*in.StreamURL)
		if err != nil {
			return models.MediaPart{}, badRequest("invalid streamUrl: %s", err.Error())
		}
	}
	if in.YouTubePlaylistID != nil {
		ytPlaylist, err = models.ValidateYouTubePlaylistID(*in.YouTubePlaylistID)
		if err != nil {
			return models.MediaPart{}, badRequest("invalid youtubePlaylistId: %s", err.Error())
		}
	}
	if in.YouTubeChannel != nil {
		ytChannel = strings.TrimSpace(*in.YouTubeChannel)
		if len(ytChannel) > 80 {
			ytChannel = ytChannel[:80]
		}
	}
	if in.JellyfinSeasonID != nil {
		jellySeason, err = models.ValidateJellyfinID(*in.JellyfinSeasonID)
		if err != nil {
			return models.MediaPart{}, badRequest("invalid jellyfinSeasonId: %s", err.Error())
		}
	}
	if in.Order != nil {
		order = *in.Order
	}
	if in.YouTubeSourceLocked != nil {
		ytLocked = boolToInt(*in.YouTubeSourceLocked)
	}

	if _, err := tx.Exec(`
		UPDATE parts
		SET label = ?, current_ep = ?, total_eps = ?, stream_url = ?, sort_order = ?, youtube_playlist_id = ?, youtube_channel = ?, youtube_source_locked = ?, jellyfin_season_id = ?
		WHERE id = ?
	`, label, cur, total, streamURL, order, ytPlaylist, ytChannel, ytLocked, jellySeason, partID); err != nil {
		return models.MediaPart{}, err
	}
	if _, err := tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, models.NowISO(), mediaID); err != nil {
		return models.MediaPart{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.MediaPart{}, err
	}

	var totalPtr *int
	if total.Valid {
		t := int(total.Int64)
		totalPtr = &t
	}
	return models.MediaPart{
		ID:                  partID,
		Label:               label,
		Current:             cur,
		Total:               totalPtr,
		StreamURL:           streamURL,
		Order:               order,
		YouTubePlaylistID:   ytPlaylist,
		YouTubeChannel:      ytChannel,
		YouTubeSourceLocked: ytLocked == 1,
		JellyfinSeasonID:    jellySeason,
	}, nil
}

// DeletePart deletes a part by ID and bumps the parent media updated_at timestamp.
func (s *Service) DeletePart(partID string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var mediaID string
	err = tx.QueryRow(`SELECT media_id FROM parts WHERE id = ?`, partID).Scan(&mediaID)
	if errors.Is(err, sql.ErrNoRows) {
		return notFound("part %q not found", partID)
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM parts WHERE id = ?`, partID); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, models.NowISO(), mediaID); err != nil {
		return err
	}
	return tx.Commit()
}

// LinkRelation links two media entries (bidirectionally by default).
func (s *Service) LinkRelation(idA, idB string, bidirectional bool) error {
	if idA == idB {
		return badRequest("cannot relate a media entry to itself")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for _, id := range []string{idA, idB} {
		var exists int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM media WHERE id = ?`, id).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return notFound("media %q not found", id)
		}
	}

	if _, err := tx.Exec(`INSERT OR IGNORE INTO media_relations (media_id, related_media_id) VALUES (?, ?)`, idA, idB); err != nil {
		return err
	}
	now := models.NowISO()
	if _, err := tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, now, idA); err != nil {
		return err
	}
	if bidirectional {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO media_relations (media_id, related_media_id) VALUES (?, ?)`, idB, idA); err != nil {
			return err
		}
		if _, err := tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, now, idB); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// UnlinkRelation removes a relation link (bidirectionally by default).
func (s *Service) UnlinkRelation(idA, idB string, bidirectional bool) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM media_relations WHERE media_id = ? AND related_media_id = ?`, idA, idB); err != nil {
		return err
	}
	now := models.NowISO()
	_, _ = tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, now, idA)
	if bidirectional {
		if _, err := tx.Exec(`DELETE FROM media_relations WHERE media_id = ? AND related_media_id = ?`, idB, idA); err != nil {
			return err
		}
		_, _ = tx.Exec(`UPDATE media SET updated_at = ? WHERE id = ?`, now, idB)
	}
	return tx.Commit()
}

// CreateSectionInput defines fields accepted by POST /api/v1/sections.
type CreateSectionInput struct {
	ID              string              `json:"id"`
	Category        models.MainCategory `json:"category"`
	Name            string              `json:"name"`
	Icon            string              `json:"icon"`
	Color           string              `json:"color"`
	IsRewatchColumn bool                `json:"isRewatchColumn"`
	QuickSlot       string              `json:"quickSlot"`
}

// CreateSection creates a new section in a category.
func (s *Service) CreateSection(in CreateSectionInput) (models.CategorySection, error) {
	if !models.ValidCategories[in.Category] {
		return models.CategorySection{}, badRequest("invalid category %q", in.Category)
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return models.CategorySection{}, badRequest("section name is required")
	}
	if len(name) > 80 {
		name = name[:80]
	}
	icon := strings.TrimSpace(in.Icon)
	if !models.ValidIcons[icon] {
		icon = "layers"
	}
	color := strings.TrimSpace(in.Color)
	if !models.ValidSwatches[color] {
		color = "blue"
	}
	quickSlot := strings.TrimSpace(in.QuickSlot)
	if quickSlot != "" && !models.ValidQuickSlots[quickSlot] {
		return models.CategorySection{}, badRequest("invalid quickSlot %q", quickSlot)
	}

	tx, err := s.db.Begin()
	if err != nil {
		return models.CategorySection{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var dup int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM sections WHERE category = ? AND lower(name) = lower(?)`, string(in.Category), name).Scan(&dup); err != nil {
		return models.CategorySection{}, err
	}
	if dup > 0 {
		return models.CategorySection{}, conflict("section %q already exists in %s", name, in.Category)
	}

	if in.IsRewatchColumn {
		if _, err := tx.Exec(`UPDATE sections SET is_rewatch_column = 0 WHERE category = ?`, string(in.Category)); err != nil {
			return models.CategorySection{}, err
		}
	}

	var maxOrder sql.NullInt64
	if err := tx.QueryRow(`SELECT MAX(sort_order) FROM sections WHERE category = ?`, string(in.Category)).Scan(&maxOrder); err != nil {
		return models.CategorySection{}, err
	}
	order := 0
	if maxOrder.Valid {
		order = int(maxOrder.Int64) + 1
	}

	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = models.GenerateID(fmt.Sprintf("%s-sec", in.Category))
	}

	var qs sql.NullString
	if quickSlot != "" {
		qs = sql.NullString{String: quickSlot, Valid: true}
	}

	if _, err := tx.Exec(`
		INSERT INTO sections (id, category, name, icon, color, sort_order, is_rewatch_column, quick_slot)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`, id, string(in.Category), name, icon, color, order, boolToInt(in.IsRewatchColumn), qs); err != nil {
		return models.CategorySection{}, err
	}

	if err := tx.Commit(); err != nil {
		return models.CategorySection{}, err
	}
	return models.CategorySection{
		ID:              id,
		Category:        in.Category,
		Name:            name,
		Icon:            icon,
		Color:           color,
		Order:           order,
		IsRewatchColumn: in.IsRewatchColumn,
		QuickSlot:       quickSlot,
	}, nil
}

// UpdateSectionInput defines fields accepted by PATCH /api/v1/sections/{id}.
type UpdateSectionInput struct {
	Name            *string `json:"name"`
	Icon            *string `json:"icon"`
	Color           *string `json:"color"`
	IsRewatchColumn *bool   `json:"isRewatchColumn"`
	QuickSlot       *string `json:"quickSlot"`
}

// UpdateSection updates an existing section.
func (s *Service) UpdateSection(id string, in UpdateSectionInput) (models.CategorySection, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.CategorySection{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var sec models.CategorySection
	var cat string
	var rewatch int
	var qs sql.NullString
	err = tx.QueryRow(`
		SELECT id, category, name, icon, color, sort_order, is_rewatch_column, quick_slot
		FROM sections WHERE id = ?
	`, id).Scan(&sec.ID, &cat, &sec.Name, &sec.Icon, &sec.Color, &sec.Order, &rewatch, &qs)
	if errors.Is(err, sql.ErrNoRows) {
		return models.CategorySection{}, notFound("section %q not found", id)
	}
	if err != nil {
		return models.CategorySection{}, err
	}
	sec.Category = models.MainCategory(cat)
	sec.IsRewatchColumn = rewatch == 1
	if qs.Valid {
		sec.QuickSlot = qs.String
	}

	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if n == "" {
			return models.CategorySection{}, badRequest("section name cannot be empty")
		}
		if len(n) > 80 {
			n = n[:80]
		}
		var dup int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM sections WHERE category = ? AND id != ? AND lower(name) = lower(?)`, cat, id, n).Scan(&dup); err != nil {
			return models.CategorySection{}, err
		}
		if dup > 0 {
			return models.CategorySection{}, conflict("section %q already exists in %s", n, cat)
		}
		sec.Name = n
	}
	if in.Icon != nil && models.ValidIcons[strings.TrimSpace(*in.Icon)] {
		sec.Icon = strings.TrimSpace(*in.Icon)
	}
	if in.Color != nil && models.ValidSwatches[strings.TrimSpace(*in.Color)] {
		sec.Color = strings.TrimSpace(*in.Color)
	}
	if in.IsRewatchColumn != nil {
		sec.IsRewatchColumn = *in.IsRewatchColumn
		if sec.IsRewatchColumn {
			if _, err := tx.Exec(`UPDATE sections SET is_rewatch_column = 0 WHERE category = ? AND id != ?`, cat, id); err != nil {
				return models.CategorySection{}, err
			}
		}
	}
	if in.QuickSlot != nil {
		q := strings.TrimSpace(*in.QuickSlot)
		if q != "" && !models.ValidQuickSlots[q] {
			return models.CategorySection{}, badRequest("invalid quickSlot %q", q)
		}
		sec.QuickSlot = q
	}

	var qsVal sql.NullString
	if sec.QuickSlot != "" {
		qsVal = sql.NullString{String: sec.QuickSlot, Valid: true}
	}
	if _, err := tx.Exec(`
		UPDATE sections SET name = ?, icon = ?, color = ?, is_rewatch_column = ?, quick_slot = ?
		WHERE id = ?
	`, sec.Name, sec.Icon, sec.Color, boolToInt(sec.IsRewatchColumn), qsVal, id); err != nil {
		return models.CategorySection{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.CategorySection{}, err
	}
	return sec, nil
}

// ReorderSections updates sort_order for sections in a category atomically.
func (s *Service) ReorderSections(category models.MainCategory, orderedIDs []string) ([]models.CategorySection, error) {
	if !models.ValidCategories[category] {
		return nil, badRequest("invalid category %q", category)
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	for idx, id := range orderedIDs {
		if _, err := tx.Exec(`UPDATE sections SET sort_order = ? WHERE id = ? AND category = ?`, idx, id, string(category)); err != nil {
			return nil, err
		}
	}
	// Normalize any remaining sections in category after orderedIDs.
	rows, err := tx.Query(`SELECT id FROM sections WHERE category = ? ORDER BY sort_order, name`, string(category))
	if err != nil {
		return nil, err
	}
	var allIDs []string
	seen := map[string]bool{}
	for _, id := range orderedIDs {
		seen[id] = true
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		if !seen[id] {
			allIDs = append(allIDs, id)
		}
	}
	rows.Close()
	for i, id := range allIDs {
		if _, err := tx.Exec(`UPDATE sections SET sort_order = ? WHERE id = ?`, len(orderedIDs)+i, id); err != nil {
			return nil, err
		}
	}

	secs, err := s.listSections(tx)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return secs, nil
}

// DeleteSection deletes a section, safely reassigning any affected entries if reassignToID is provided.
// Rejects with ErrBadRequest if the section is non-empty and reassignToID is missing or invalid.
func (s *Service) DeleteSection(sectionID, reassignToID string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var victimCat string
	var victimRewatch int
	err = tx.QueryRow(`SELECT category, is_rewatch_column FROM sections WHERE id = ?`, sectionID).Scan(&victimCat, &victimRewatch)
	if errors.Is(err, sql.ErrNoRows) {
		return notFound("section %q not found", sectionID)
	}
	if err != nil {
		return err
	}

	var affectedCount int
	if victimRewatch == 1 {
		if err := tx.QueryRow(`SELECT COUNT(*) FROM media WHERE category = ? AND (section_id = ? OR is_rewatch = 1)`, victimCat, sectionID).Scan(&affectedCount); err != nil {
			return err
		}
	} else {
		if err := tx.QueryRow(`SELECT COUNT(*) FROM media WHERE section_id = ?`, sectionID).Scan(&affectedCount); err != nil {
			return err
		}
	}

	targetID := strings.TrimSpace(reassignToID)
	if affectedCount > 0 && targetID == "" {
		return badRequest("section %q has %d entries; reassignToId is required", sectionID, affectedCount)
	}

	if targetID != "" {
		if targetID == sectionID {
			return badRequest("reassignToId cannot be the same as the deleted section")
		}
		var targetCat string
		var targetRewatch int
		err = tx.QueryRow(`SELECT category, is_rewatch_column FROM sections WHERE id = ?`, targetID).Scan(&targetCat, &targetRewatch)
		if errors.Is(err, sql.ErrNoRows) {
			return badRequest("reassignToId %q not found", targetID)
		}
		if err != nil {
			return err
		}
		if targetCat != victimCat {
			return badRequest("reassignToId %q must belong to category %q", targetID, victimCat)
		}

		if victimRewatch == 1 {
			if targetRewatch == 1 {
				_, err = tx.Exec(`UPDATE media SET is_rewatch = 1 WHERE category = ? AND is_rewatch = 1`, victimCat)
			} else {
				_, err = tx.Exec(`UPDATE media SET is_rewatch = 0, section_id = ? WHERE category = ? AND (section_id = ? OR is_rewatch = 1)`, targetID, victimCat, sectionID)
			}
		} else {
			if targetRewatch == 1 {
				// Find another non-rewatch fallback section for FK validity if needed.
				var fallback string
				_ = tx.QueryRow(`SELECT id FROM sections WHERE category = ? AND id != ? AND is_rewatch_column = 0 ORDER BY sort_order LIMIT 1`, victimCat, sectionID).Scan(&fallback)
				if fallback == "" {
					fallback = targetID
				}
				_, err = tx.Exec(`UPDATE media SET section_id = ?, is_rewatch = 1 WHERE section_id = ?`, fallback, sectionID)
			} else {
				_, err = tx.Exec(`UPDATE media SET section_id = ? WHERE section_id = ?`, targetID, sectionID)
			}
		}
		if err != nil {
			return err
		}
	}

	if _, err := tx.Exec(`DELETE FROM sections WHERE id = ?`, sectionID); err != nil {
		return err
	}

	// Renormalize sort_order for the category.
	rows, err := tx.Query(`SELECT id FROM sections WHERE category = ? ORDER BY sort_order, name`, victimCat)
	if err != nil {
		return err
	}
	var remaining []string
	for rows.Next() {
		var rid string
		if err := rows.Scan(&rid); err != nil {
			rows.Close()
			return err
		}
		remaining = append(remaining, rid)
	}
	rows.Close()
	for idx, rid := range remaining {
		if _, err := tx.Exec(`UPDATE sections SET sort_order = ? WHERE id = ?`, idx, rid); err != nil {
			return err
		}
	}

	return tx.Commit()
}

// CreateSubcategory adds a subcategory to a category.
func (s *Service) CreateSubcategory(category models.MainCategory, name string) (models.SubcategoryRecord, error) {
	if !models.ValidCategories[category] {
		return models.SubcategoryRecord{}, badRequest("invalid category %q", category)
	}
	cleaned := strings.TrimSpace(name)
	if cleaned == "" {
		return models.SubcategoryRecord{}, badRequest("subcategory name is required")
	}

	tx, err := s.db.Begin()
	if err != nil {
		return models.SubcategoryRecord{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var dup int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM subcategories WHERE category = ? AND lower(name) = lower(?)`, string(category), cleaned).Scan(&dup); err != nil {
		return models.SubcategoryRecord{}, err
	}
	if dup > 0 {
		return models.SubcategoryRecord{}, conflict("subcategory %q already exists in %s", cleaned, category)
	}

	var maxOrder sql.NullInt64
	if err := tx.QueryRow(`SELECT MAX(sort_order) FROM subcategories WHERE category = ?`, string(category)).Scan(&maxOrder); err != nil {
		return models.SubcategoryRecord{}, err
	}
	order := 0
	if maxOrder.Valid {
		order = int(maxOrder.Int64) + 1
	}

	id := db.SubcategoryID(category, cleaned)
	var idExists int
	_ = tx.QueryRow(`SELECT COUNT(*) FROM subcategories WHERE id = ?`, id).Scan(&idExists)
	if idExists > 0 {
		id = models.GenerateID(fmt.Sprintf("%s-sub", category))
	}

	if _, err := tx.Exec(`
		INSERT INTO subcategories (id, category, name, sort_order) VALUES (?, ?, ?, ?)
	`, id, string(category), cleaned, order); err != nil {
		return models.SubcategoryRecord{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.SubcategoryRecord{}, err
	}
	return models.SubcategoryRecord{ID: id, Category: category, Name: cleaned, Order: order}, nil
}

// UpdateSubcategory renames a subcategory identified by id (or category+name).
func (s *Service) UpdateSubcategory(idOrName string, category models.MainCategory, newName string) (models.SubcategoryRecord, error) {
	cleaned := strings.TrimSpace(newName)
	if cleaned == "" {
		return models.SubcategoryRecord{}, badRequest("subcategory name cannot be empty")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return models.SubcategoryRecord{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var rec models.SubcategoryRecord
	var cat string
	if category != "" {
		err = tx.QueryRow(
			`SELECT id, category, name, sort_order FROM subcategories WHERE category = ? AND (id = ? OR lower(name) = lower(?)) LIMIT 1`,
			string(category), idOrName, idOrName,
		).Scan(&rec.ID, &cat, &rec.Name, &rec.Order)
	} else {
		err = tx.QueryRow(
			`SELECT id, category, name, sort_order FROM subcategories WHERE id = ? LIMIT 1`,
			idOrName,
		).Scan(&rec.ID, &cat, &rec.Name, &rec.Order)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return models.SubcategoryRecord{}, notFound("subcategory %q not found", idOrName)
	}
	if err != nil {
		return models.SubcategoryRecord{}, err
	}

	var dup int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM subcategories WHERE category = ? AND id != ? AND lower(name) = lower(?)`, cat, rec.ID, cleaned).Scan(&dup); err != nil {
		return models.SubcategoryRecord{}, err
	}
	if dup > 0 {
		return models.SubcategoryRecord{}, conflict("subcategory %q already exists in %s", cleaned, cat)
	}

	if _, err := tx.Exec(`UPDATE subcategories SET name = ? WHERE id = ?`, cleaned, rec.ID); err != nil {
		return models.SubcategoryRecord{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.SubcategoryRecord{}, err
	}
	rec.Category = models.MainCategory(cat)
	rec.Name = cleaned
	return rec, nil
}

// DeleteSubcategory deletes a subcategory, reassigning media entries when required.
func (s *Service) DeleteSubcategory(idOrName string, category models.MainCategory, reassignTo string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var victimID, victimCat string
	if category != "" {
		err = tx.QueryRow(
			`SELECT id, category FROM subcategories WHERE category = ? AND (id = ? OR lower(name) = lower(?)) LIMIT 1`,
			string(category), idOrName, idOrName,
		).Scan(&victimID, &victimCat)
	} else {
		err = tx.QueryRow(
			`SELECT id, category FROM subcategories WHERE id = ? LIMIT 1`,
			idOrName,
		).Scan(&victimID, &victimCat)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return notFound("subcategory %q not found", idOrName)
	}
	if err != nil {
		return err
	}

	var count int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM media WHERE subcategory_id = ?`, victimID).Scan(&count); err != nil {
		return err
	}
	target := strings.TrimSpace(reassignTo)
	if count > 0 && target == "" {
		return badRequest("subcategory has %d entries; reassignToId is required", count)
	}
	if target != "" {
		var targetID string
		err = tx.QueryRow(
			`SELECT id FROM subcategories WHERE category = ? AND (id = ? OR lower(name) = lower(?)) LIMIT 1`,
			victimCat, target, target,
		).Scan(&targetID)
		if errors.Is(err, sql.ErrNoRows) {
			return badRequest("reassignTo %q not found in %s", target, victimCat)
		}
		if err != nil {
			return err
		}
		if targetID == victimID {
			return badRequest("reassignTo cannot be the same subcategory")
		}
		if _, err := tx.Exec(`UPDATE media SET subcategory_id = ? WHERE subcategory_id = ?`, targetID, victimID); err != nil {
			return err
		}
	}

	if _, err := tx.Exec(`DELETE FROM subcategories WHERE id = ?`, victimID); err != nil {
		return err
	}
	return tx.Commit()
}

// GetPreferences returns the synced user preferences.
func (s *Service) GetPreferences() (models.Preferences, error) {
	rows, err := s.db.Query(`SELECT key, value FROM preferences`)
	if err != nil {
		return models.Preferences{}, err
	}
	defer rows.Close()

	kv := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return models.Preferences{}, err
		}
		kv[k] = v
	}
	if err := rows.Err(); err != nil {
		return models.Preferences{}, err
	}

	theme := kv["theme"]
	if theme != "dark" && theme != "light" && theme != "auto" {
		theme = "dark"
	}
	slot := kv["defaultHomeQuickSlot"]
	if !models.ValidQuickSlots[slot] {
		slot = "watching"
	}

	musicBitrate := 192000
	if raw := strings.TrimSpace(kv["music_default_bitrate"]); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			musicBitrate = n
		}
	}
	musicJellyfinEnabled := true
	if raw, ok := kv["music_jellyfin_enabled"]; ok {
		musicJellyfinEnabled = raw == "true"
	}

	mangaCacheMaxGB := 0.0
	if raw := strings.TrimSpace(kv["manga_cache_max_gb"]); raw != "" {
		if parsed, err := strconv.ParseFloat(raw, 64); err == nil && parsed >= 0 {
			mangaCacheMaxGB = parsed
		}
	}

	playbackAutoplayNext := true
	if raw, ok := kv["playback_autoplay_next"]; ok {
		playbackAutoplayNext = raw != "false"
	}
	playbackAudioLang := strings.TrimSpace(kv["playback_audio_lang"])
	if playbackAudioLang == "" {
		playbackAudioLang = "jpn"
	}
	playbackSubtitleLang := strings.TrimSpace(kv["playback_subtitle_lang"])
	if playbackSubtitleLang == "" {
		playbackSubtitleLang = "eng"
	}
	playbackQuality := strings.TrimSpace(kv["playback_quality"])
	if playbackQuality != "original" && playbackQuality != "1080p" && playbackQuality != "720p" && playbackQuality != "480p" {
		playbackQuality = "original"
	}

	return models.Preferences{
		Theme:                         theme,
		DefaultHomeQuickSlot:          slot,
		DefaultCategoryFilterRailOpen: kv["defaultCategoryFilterRailOpen"] == "true",
		SidebarCollapsed:              kv["sidebarCollapsed"] == "true",
		LastExportedAt:                kv["lastExportedAt"],
		HomeLayoutJSON:                kv["home_layout_json"],
		MusicEnabled:                  kv["music_enabled"] == "true",
		MusicJellyfinEnabled:          musicJellyfinEnabled,
		MusicLocalEnabled:             kv["music_local_enabled"] == "true",
		MusicLocalDir:                 kv["music_local_dir"],
		MusicDefaultBitrate:           musicBitrate,
		MangaCacheDir:                 kv["manga_cache_dir"],
		MangaCacheMaxGB:               mangaCacheMaxGB,
		PlaybackAutoplayNext:          playbackAutoplayNext,
		PlaybackAudioLang:             playbackAudioLang,
		PlaybackSubtitleLang:          playbackSubtitleLang,
		PlaybackQuality:               playbackQuality,
	}, nil
}

// UpdatePreferencesInput defines partial preference updates.
type UpdatePreferencesInput struct {
	Theme                         *string  `json:"theme"`
	DefaultHomeQuickSlot          *string  `json:"defaultHomeQuickSlot"`
	DefaultCategoryFilterRailOpen *bool    `json:"defaultCategoryFilterRailOpen"`
	SidebarCollapsed              *bool    `json:"sidebarCollapsed"`
	LastExportedAt                *string  `json:"lastExportedAt"`
	HomeLayoutJSON                *string  `json:"homeLayoutJson"`
	MusicEnabled                  *bool    `json:"musicEnabled"`
	MusicJellyfinEnabled          *bool    `json:"musicJellyfinEnabled"`
	MusicLocalEnabled             *bool    `json:"musicLocalEnabled"`
	MusicLocalDir                 *string  `json:"musicLocalDir"`
	MusicDefaultBitrate           *int     `json:"musicDefaultBitrate"`
	MangaCacheDir                 *string  `json:"mangaCacheDir"`
	MangaCacheMaxGB               *float64 `json:"mangaCacheMaxGb"`
	PlaybackAutoplayNext          *bool    `json:"playbackAutoplayNext"`
	PlaybackAudioLang             *string  `json:"playbackAudioLang"`
	PlaybackSubtitleLang          *string  `json:"playbackSubtitleLang"`
	PlaybackQuality               *string  `json:"playbackQuality"`
}

// UpdatePreferences updates one or more preference keys atomically.
func (s *Service) UpdatePreferences(in UpdatePreferencesInput) (models.Preferences, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.Preferences{}, err
	}
	defer func() { _ = tx.Rollback() }()

	upsert := func(key, val string) error {
		_, err := tx.Exec(`
			INSERT INTO preferences (key, value) VALUES (?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value
		`, key, val)
		return err
	}

	if in.Theme != nil {
		t := strings.TrimSpace(*in.Theme)
		if t != "dark" && t != "light" && t != "auto" {
			return models.Preferences{}, badRequest("invalid theme %q", t)
		}
		if err := upsert("theme", t); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.DefaultHomeQuickSlot != nil {
		sl := strings.TrimSpace(*in.DefaultHomeQuickSlot)
		if !models.ValidQuickSlots[sl] {
			return models.Preferences{}, badRequest("invalid defaultHomeQuickSlot %q", sl)
		}
		if err := upsert("defaultHomeQuickSlot", sl); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.DefaultCategoryFilterRailOpen != nil {
		if err := upsert("defaultCategoryFilterRailOpen", fmt.Sprintf("%t", *in.DefaultCategoryFilterRailOpen)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.SidebarCollapsed != nil {
		if err := upsert("sidebarCollapsed", fmt.Sprintf("%t", *in.SidebarCollapsed)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.LastExportedAt != nil {
		if err := upsert("lastExportedAt", strings.TrimSpace(*in.LastExportedAt)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.HomeLayoutJSON != nil {
		raw := strings.TrimSpace(*in.HomeLayoutJSON)
		if raw != "" && !json.Valid([]byte(raw)) {
			return models.Preferences{}, badRequest("homeLayoutJson must be valid JSON")
		}
		if err := upsert("home_layout_json", raw); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.MusicEnabled != nil {
		if err := upsert("music_enabled", fmt.Sprintf("%t", *in.MusicEnabled)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.MusicJellyfinEnabled != nil {
		if err := upsert("music_jellyfin_enabled", fmt.Sprintf("%t", *in.MusicJellyfinEnabled)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.MusicLocalEnabled != nil {
		if err := upsert("music_local_enabled", fmt.Sprintf("%t", *in.MusicLocalEnabled)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.MusicLocalDir != nil {
		if err := upsert("music_local_dir", strings.TrimSpace(*in.MusicLocalDir)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.MusicDefaultBitrate != nil {
		br := *in.MusicDefaultBitrate
		if br != 0 && br != 128000 && br != 192000 && br != 320000 {
			return models.Preferences{}, badRequest("musicDefaultBitrate must be 0, 128000, 192000, or 320000")
		}
		if err := upsert("music_default_bitrate", strconv.Itoa(br)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.MangaCacheDir != nil {
		dir := strings.TrimSpace(*in.MangaCacheDir)
		if strings.ContainsAny(dir, "\x00\r\n") {
			return models.Preferences{}, badRequest("invalid mangaCacheDir")
		}
		if err := upsert("manga_cache_dir", dir); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.MangaCacheMaxGB != nil {
		maxGB := *in.MangaCacheMaxGB
		if maxGB < 0 || maxGB > 100000 {
			return models.Preferences{}, badRequest("mangaCacheMaxGb must be >= 0")
		}
		if err := upsert("manga_cache_max_gb", strconv.FormatFloat(maxGB, 'f', -1, 64)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.PlaybackAutoplayNext != nil {
		if err := upsert("playback_autoplay_next", fmt.Sprintf("%t", *in.PlaybackAutoplayNext)); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.PlaybackAudioLang != nil {
		lang := strings.ToLower(strings.TrimSpace(*in.PlaybackAudioLang))
		if len(lang) > 32 || strings.ContainsAny(lang, "\x00\r\n") {
			return models.Preferences{}, badRequest("invalid playbackAudioLang")
		}
		if err := upsert("playback_audio_lang", lang); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.PlaybackSubtitleLang != nil {
		lang := strings.ToLower(strings.TrimSpace(*in.PlaybackSubtitleLang))
		if len(lang) > 32 || strings.ContainsAny(lang, "\x00\r\n") {
			return models.Preferences{}, badRequest("invalid playbackSubtitleLang")
		}
		if err := upsert("playback_subtitle_lang", lang); err != nil {
			return models.Preferences{}, err
		}
	}
	if in.PlaybackQuality != nil {
		q := strings.ToLower(strings.TrimSpace(*in.PlaybackQuality))
		if q != "original" && q != "1080p" && q != "720p" && q != "480p" {
			return models.Preferences{}, badRequest("playbackQuality must be original, 1080p, 720p, or 480p")
		}
		if err := upsert("playback_quality", q); err != nil {
			return models.Preferences{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return models.Preferences{}, err
	}
	return s.GetPreferences()
}

// ExportJSON returns a deterministic full database snapshot and updates lastExportedAt.
func (s *Service) ExportJSON() (models.ExportPayload, error) {
	now := models.NowISO()
	prefs, err := s.UpdatePreferences(UpdatePreferencesInput{LastExportedAt: &now})
	if err != nil {
		return models.ExportPayload{}, err
	}
	sections, err := s.listSections(s.db)
	if err != nil {
		return models.ExportPayload{}, err
	}
	subs, err := s.listSubcategoriesMap(s.db)
	if err != nil {
		return models.ExportPayload{}, err
	}
	entries, err := s.listMedia(s.db)
	if err != nil {
		return models.ExportPayload{}, err
	}
	// Deterministic sort order for export snapshots.
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].Category != entries[j].Category {
			return entries[i].Category < entries[j].Category
		}
		if entries[i].Title != entries[j].Title {
			return entries[i].Title < entries[j].Title
		}
		return entries[i].ID < entries[j].ID
	})

	return models.ExportPayload{
		Version:       models.StateVersion,
		ExportedAt:    now,
		Entries:       entries,
		Sections:      sections,
		Subcategories: subs,
		Preferences:   &prefs,
	}, nil
}

// ImportJSON validates the entire payload and atomically replaces DB state inside one transaction.
func (s *Service) ImportJSON(payload models.ExportPayload) (models.BootstrapPayload, error) {
	if len(payload.Sections) == 0 {
		return models.BootstrapPayload{}, badRequest("import payload must include at least one section")
	}

	// Validate sections.
	validSecIDs := map[string]models.MainCategory{}
	for _, sec := range payload.Sections {
		if !models.ValidCategories[sec.Category] {
			return models.BootstrapPayload{}, badRequest("invalid section category %q", sec.Category)
		}
		if strings.TrimSpace(sec.ID) == "" || strings.TrimSpace(sec.Name) == "" {
			return models.BootstrapPayload{}, badRequest("each section requires id and name")
		}
		validSecIDs[sec.ID] = sec.Category
	}

	// Pre-validate entries URLs & categories before touching DB.
	for _, e := range payload.Entries {
		if !models.ValidCategories[e.Category] {
			return models.BootstrapPayload{}, badRequest("invalid media category %q", e.Category)
		}
		if strings.TrimSpace(e.Title) == "" {
			return models.BootstrapPayload{}, badRequest("media entry requires a non-empty title")
		}
		if e.Rating != "" && !models.ValidRatings[e.Rating] {
			return models.BootstrapPayload{}, badRequest("invalid rating %q on %q", e.Rating, e.Title)
		}
		if _, err := models.ValidateCoverURL(e.CoverURL); err != nil {
			return models.BootstrapPayload{}, badRequest("invalid coverUrl on %q: %s", e.Title, err.Error())
		}
		if _, err := models.ValidateCoverURL(e.FallbackCoverURL); err != nil {
			return models.BootstrapPayload{}, badRequest("invalid fallbackCoverUrl on %q: %s", e.Title, err.Error())
		}
		if _, err := models.ValidateOptionalURL(e.StreamURL); err != nil {
			return models.BootstrapPayload{}, badRequest("invalid streamUrl on %q: %s", e.Title, err.Error())
		}
		if _, err := models.ValidateJellyfinID(e.JellyfinItemID); err != nil {
			return models.BootstrapPayload{}, badRequest("invalid jellyfinItemId on %q: %s", e.Title, err.Error())
		}
		if _, err := models.ValidateYouTubeVideoID(e.YouTubeVideoID); err != nil {
			return models.BootstrapPayload{}, badRequest("invalid youtubeVideoId on %q: %s", e.Title, err.Error())
		}
		for _, p := range e.Parts {
			if _, err := models.ValidateOptionalURL(p.StreamURL); err != nil {
				return models.BootstrapPayload{}, badRequest("invalid part streamUrl on %q: %s", e.Title, err.Error())
			}
		}
	}

	tx, err := s.db.Begin()
	if err != nil {
		return models.BootstrapPayload{}, err
	}
	defer func() { _ = tx.Rollback() }()

	for _, tbl := range []string{"media_relations", "media_labels", "parts", "media", "subcategories", "sections"} {
		if _, err := tx.Exec("DELETE FROM " + tbl); err != nil {
			return models.BootstrapPayload{}, err
		}
	}

	// Insert sections.
	firstNonRewatch := map[models.MainCategory]string{}
	for idx, sec := range payload.Sections {
		icon := sec.Icon
		if !models.ValidIcons[icon] {
			icon = "layers"
		}
		color := sec.Color
		if !models.ValidSwatches[color] {
			color = "blue"
		}
		var qs sql.NullString
		if models.ValidQuickSlots[sec.QuickSlot] {
			qs = sql.NullString{String: sec.QuickSlot, Valid: true}
		}
		order := sec.Order
		if order == 0 && idx > 0 {
			order = idx
		}
		if _, err := tx.Exec(`
			INSERT INTO sections (id, category, name, icon, color, sort_order, is_rewatch_column, quick_slot)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`, sec.ID, string(sec.Category), strings.TrimSpace(sec.Name), icon, color, order, boolToInt(sec.IsRewatchColumn), qs); err != nil {
			return models.BootstrapPayload{}, err
		}
		if !sec.IsRewatchColumn && firstNonRewatch[sec.Category] == "" {
			firstNonRewatch[sec.Category] = sec.ID
		}
	}

	// Insert subcategories (fall back to defaults per category if empty).
	defaultSubs := db.DefaultSubcategories()
	subIDByCatName := map[models.MainCategory]map[string]string{}
	for _, cat := range models.AllCategories {
		subIDByCatName[cat] = map[string]string{}
		list := payload.Subcategories[cat]
		if len(list) == 0 {
			list = defaultSubs[cat]
		}
		for idx, rawName := range list {
			name := strings.TrimSpace(rawName)
			if name == "" {
				continue
			}
			key := strings.ToLower(name)
			if _, exists := subIDByCatName[cat][key]; exists {
				continue
			}
			sid := db.SubcategoryID(cat, name)
			if _, err := tx.Exec(`INSERT OR IGNORE INTO subcategories (id, category, name, sort_order) VALUES (?, ?, ?, ?)`, sid, string(cat), name, idx); err != nil {
				return models.BootstrapPayload{}, err
			}
			subIDByCatName[cat][key] = sid
		}
	}

	// Insert media entries.
	now := models.NowISO()
	insertedIDs := map[string]bool{}
	for _, e := range payload.Entries {
		id := strings.TrimSpace(e.ID)
		if id == "" {
			id = models.GenerateID("entry")
		}
		insertedIDs[id] = true

		subKey := strings.ToLower(strings.TrimSpace(e.Subcategory))
		subID, ok := subIDByCatName[e.Category][subKey]
		if !ok {
			if strings.TrimSpace(e.Subcategory) != "" {
				subName := strings.TrimSpace(e.Subcategory)
				subID = db.SubcategoryID(e.Category, subName)
				if _, err := tx.Exec(`INSERT OR IGNORE INTO subcategories (id, category, name, sort_order) VALUES (?, ?, ?, ?)`, subID, string(e.Category), subName, len(subIDByCatName[e.Category])); err != nil {
					return models.BootstrapPayload{}, err
				}
				subIDByCatName[e.Category][subKey] = subID
			} else {
				for _, first := range subIDByCatName[e.Category] {
					subID = first
					break
				}
			}
		}

		secID := e.SectionID
		if secCat, ok := validSecIDs[secID]; !ok || secCat != e.Category {
			if fb := firstNonRewatch[e.Category]; fb != "" {
				secID = fb
			} else {
				return models.BootstrapPayload{}, badRequest("no valid section for entry %q", e.Title)
			}
		}

		rating := e.Rating
		if rating == "" {
			rating = "Unrated"
		}
		createdAt := e.CreatedAt
		if createdAt == "" {
			createdAt = now
		}
		updatedAt := e.UpdatedAt
		if updatedAt == "" {
			updatedAt = now
		}

		var aniID, tmdbID, nextEp, nextAt, muID sql.NullInt64
		var latestCh sql.NullFloat64
		if e.AniListID != nil && *e.AniListID > 0 {
			aniID = sql.NullInt64{Int64: int64(*e.AniListID), Valid: true}
		}
		if e.TMDBID != nil && *e.TMDBID > 0 {
			tmdbID = sql.NullInt64{Int64: int64(*e.TMDBID), Valid: true}
		}
		if e.NextAiringEp != nil && *e.NextAiringEp > 0 {
			nextEp = sql.NullInt64{Int64: int64(*e.NextAiringEp), Valid: true}
		}
		if e.NextAiringAt != nil && *e.NextAiringAt > 0 {
			nextAt = sql.NullInt64{Int64: *e.NextAiringAt, Valid: true}
		}
		if e.LatestChapter != nil && *e.LatestChapter > 0 {
			latestCh = sql.NullFloat64{Float64: *e.LatestChapter, Valid: true}
		}
		if e.MangaUpdatesID != nil && *e.MangaUpdatesID > 0 {
			muID = sql.NullInt64{Int64: int64(*e.MangaUpdatesID), Valid: true}
		}
		var relYear sql.NullInt64
		if e.ReleaseYear != nil && *e.ReleaseYear > 0 {
			relYear = sql.NullInt64{Int64: int64(*e.ReleaseYear), Valid: true}
		}

		if _, err := tx.Exec(`
			INSERT INTO media (
				id, title, category, subcategory_id, section_id,
				is_home, is_banner, is_rewatch, rating,
				cover_url, banner_url, cover_source, banner_source,
				artwork_flags, last_scanned_at,
				position, anilist_id, mangadex_id, tmdb_id,
				next_airing_ep, next_airing_at,
				latest_chapter, mangaupdates_id, chapter_count_source,
				fallback_cover_url, stream_url, jellyfin_item_id, youtube_video_id, alt_titles_json,
				synopsis, release_year, notes,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			id, strings.TrimSpace(e.Title), string(e.Category), subID, secID,
			boolToInt(e.IsHome), boolToInt(e.IsBanner), boolToInt(e.IsRewatch), rating,
			strings.TrimSpace(e.CoverURL), strings.TrimSpace(e.BannerURL),
			normalizeSource(e.CoverSource, strings.TrimSpace(e.CoverURL) != ""),
			normalizeSource(e.BannerSource, strings.TrimSpace(e.BannerURL) != ""),
			encodeFlags(models.ComputeArtworkFlags(e.CoverURL, e.BannerURL)),
			strings.TrimSpace(e.LastScannedAt),
			e.Position, aniID, strings.TrimSpace(e.MangaDexID), tmdbID,
			nextEp, nextAt,
			latestCh, muID, strings.TrimSpace(e.ChapterCountSource),
			strings.TrimSpace(e.FallbackCoverURL), strings.TrimSpace(e.StreamURL), strings.TrimSpace(e.JellyfinItemID), strings.TrimSpace(e.YouTubeVideoID),
			encodeAltTitles(e.AltTitles), strings.TrimSpace(e.Synopsis), relYear, strings.TrimSpace(e.Notes), createdAt, updatedAt,
		); err != nil {
			return models.BootstrapPayload{}, err
		}

		for _, label := range normalizeLabels(e.Labels) {
			if _, err := tx.Exec(`INSERT OR IGNORE INTO media_labels (media_id, label) VALUES (?, ?)`, id, label); err != nil {
				return models.BootstrapPayload{}, err
			}
		}

		if e.Category != models.CategoryMovie {
			for idx, p := range e.Parts {
				pID := strings.TrimSpace(p.ID)
				if pID == "" {
					pID = models.GenerateID("part")
				}
				pLabel := strings.TrimSpace(p.Label)
				if pLabel == "" {
					pLabel = fmt.Sprintf("Part %d", idx+1)
				}
				var total sql.NullInt64
				if p.Total != nil && *p.Total > 0 {
					total = sql.NullInt64{Int64: int64(*p.Total), Valid: true}
				}
				if _, err := tx.Exec(`
					INSERT INTO parts (id, media_id, label, current_ep, total_eps, stream_url, sort_order, youtube_playlist_id, youtube_channel, youtube_source_locked, jellyfin_season_id)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				`, pID, id, pLabel, roundEp(math.Max(0, p.Current)), total, strings.TrimSpace(p.StreamURL), p.Order, strings.TrimSpace(p.YouTubePlaylistID), strings.TrimSpace(p.YouTubeChannel), boolToInt(p.YouTubeSourceLocked), strings.TrimSpace(p.JellyfinSeasonID)); err != nil {
					return models.BootstrapPayload{}, err
				}
				for _, ep := range p.Episodes {
					if ep.EpisodeNum <= 0 {
						continue
					}
					var dur sql.NullInt64
					if ep.DurationSec != nil {
						dur = sql.NullInt64{Int64: int64(*ep.DurationSec), Valid: true}
					}
					if _, err := tx.Exec(`INSERT INTO part_episodes (part_id, episode_num, title, youtube_video_id, jellyfin_episode_id, duration_sec, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, pID, ep.EpisodeNum, strings.TrimSpace(ep.Title), strings.TrimSpace(ep.YouTubeVideoID), strings.TrimSpace(ep.JellyfinEpisodeID), dur, now); err != nil {
						return models.BootstrapPayload{}, err
					}
				}
				if p.SuwayomiLink != nil && p.SuwayomiLink.MangaID > 0 {
					if _, err := tx.Exec(`INSERT OR REPLACE INTO part_suwayomi_links (part_id, manga_id, manga_url, updated_at) VALUES (?, ?, ?, ?)`, pID, p.SuwayomiLink.MangaID, strings.TrimSpace(p.SuwayomiLink.MangaURL), now); err != nil {
						return models.BootstrapPayload{}, err
					}
				}
			}
		}
	}

	// Insert relations (skip dangling or self references).
	for _, e := range payload.Entries {
		if !insertedIDs[e.ID] {
			continue
		}
		for _, rid := range e.RelatedIDs {
			if rid == e.ID || !insertedIDs[rid] {
				continue
			}
			if _, err := tx.Exec(`INSERT OR IGNORE INTO media_relations (media_id, related_media_id) VALUES (?, ?)`, e.ID, rid); err != nil {
				return models.BootstrapPayload{}, err
			}
		}
	}

	if payload.Preferences != nil {
		p := payload.Preferences
		kv := map[string]string{
			"defaultCategoryFilterRailOpen": fmt.Sprintf("%t", p.DefaultCategoryFilterRailOpen),
			"sidebarCollapsed":              fmt.Sprintf("%t", p.SidebarCollapsed),
		}
		if p.Theme == "dark" || p.Theme == "light" || p.Theme == "auto" {
			kv["theme"] = p.Theme
		}
		if models.ValidQuickSlots[p.DefaultHomeQuickSlot] {
			kv["defaultHomeQuickSlot"] = p.DefaultHomeQuickSlot
		}
		if p.LastExportedAt != "" {
			kv["lastExportedAt"] = p.LastExportedAt
		}
		if strings.TrimSpace(p.HomeLayoutJSON) != "" && json.Valid([]byte(p.HomeLayoutJSON)) {
			kv["home_layout_json"] = strings.TrimSpace(p.HomeLayoutJSON)
		}
		for k, v := range kv {
			if _, err := tx.Exec(`
				INSERT INTO preferences (key, value) VALUES (?, ?)
				ON CONFLICT(key) DO UPDATE SET value = excluded.value
			`, k, v); err != nil {
				return models.BootstrapPayload{}, err
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return models.BootstrapPayload{}, err
	}
	return s.Bootstrap()
}

// Reset clears all entries and restores default sections and subcategories (empty media library).
func (s *Service) Reset() (models.BootstrapPayload, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return models.BootstrapPayload{}, err
	}
	defer func() { _ = tx.Rollback() }()

	for _, tbl := range []string{"media_relations", "media_labels", "parts", "media", "subcategories", "sections"} {
		if _, err := tx.Exec("DELETE FROM " + tbl); err != nil {
			return models.BootstrapPayload{}, err
		}
	}
	if err := db.SeedDefaultsTx(tx); err != nil {
		return models.BootstrapPayload{}, err
	}
	if err := tx.Commit(); err != nil {
		return models.BootstrapPayload{}, err
	}
	return s.Bootstrap()
}
