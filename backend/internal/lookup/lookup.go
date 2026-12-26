package lookup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"runtime/debug"
	"sort"
	"strconv"
	"strings"
	"time"

	"higgswatch/internal/artwork"
	"higgswatch/internal/models"
)

const (
	defaultAniListURL  = "https://graphql.anilist.co"
	defaultMangaDexURL = "https://api.mangadex.org"
	defaultTMDBURL     = "https://api.themoviedb.org/3"
	defaultFanartURL   = "https://webservice.fanart.tv/v3.2"
	maxBodyBytes       = 1 << 20 // 1 MiB response cap
	maxCandidates      = 6
	maxLabels          = 6
	maxChainHops       = 10
)

// RateLimitError signals an upstream HTTP 429/403 rate limit or block response.
type RateLimitError struct {
	Provider   string
	RetryAfter int // seconds
	StatusCode int
}

func (e *RateLimitError) Error() string {
	if e.StatusCode == http.StatusForbidden {
		return fmt.Sprintf("%s blocked/forbidden HTTP 403 (cooldown %ds)", e.Provider, e.RetryAfter)
	}
	return fmt.Sprintf("%s rate limited (retry after %ds)", e.Provider, e.RetryAfter)
}

// BadRequestError signals invalid client input.
type BadRequestError struct {
	Msg string
}

func (e *BadRequestError) Error() string {
	return e.Msg
}

// NotFoundError signals no matching upstream record.
type NotFoundError struct {
	Msg string
}

func (e *NotFoundError) Error() string {
	return e.Msg
}

// Candidate is a compact search result returned by GET /api/v1/lookup.
type Candidate struct {
	Provider        string              `json:"provider"` // anilist | mangadex | tmdb | fanart
	ID              string              `json:"id"`
	Category        models.MainCategory `json:"category"`
	Title           string              `json:"title"`
	AltTitles       []string            `json:"altTitles,omitempty"`
	Year            int                 `json:"year,omitempty"`
	Format          string              `json:"format,omitempty"`
	CountryOfOrigin string              `json:"countryOfOrigin,omitempty"`
	Subcategory     string              `json:"subcategory"`
	CoverURL        string              `json:"coverUrl,omitempty"`
	CoverSource     string              `json:"coverSource,omitempty"`
	BannerURL       string              `json:"bannerUrl,omitempty"`
	BannerSource    string              `json:"bannerSource,omitempty"`
	HasBannerImage  bool                `json:"hasBannerImage,omitempty"`
	Episodes        *int                `json:"episodes,omitempty"`
	Chapters        *int                `json:"chapters,omitempty"`
	Labels          []string            `json:"labels,omitempty"`
	Status          string              `json:"status,omitempty"`
	Subtitle        string              `json:"subtitle,omitempty"`
}

// DetailPart represents an auto-populated season or main story part.
type DetailPart struct {
	Label   string `json:"label"`
	Current int    `json:"current"`
	Total   *int   `json:"total"`
	Order   int    `json:"order"`
}

// Detail is the full enriched metadata returned by GET /api/v1/lookup/detail.
type Detail struct {
	Provider           string              `json:"provider"`
	ID                 string              `json:"id"`
	Category           models.MainCategory `json:"category"`
	Title              string              `json:"title"`
	AltTitles          []string            `json:"altTitles,omitempty"`
	Synopsis           string              `json:"synopsis,omitempty"`
	Year               int                 `json:"year,omitempty"`
	Format             string              `json:"format,omitempty"`
	CountryOfOrigin    string              `json:"countryOfOrigin,omitempty"`
	Subcategory        string              `json:"subcategory"`
	CoverURL           string              `json:"coverUrl,omitempty"`
	CoverSource        string              `json:"coverSource,omitempty"`
	BannerURL          string              `json:"bannerUrl,omitempty"`
	BannerSource       string              `json:"bannerSource,omitempty"`
	HasBannerImage     bool                `json:"hasBannerImage,omitempty"`
	Labels             []string            `json:"labels"`
	Parts              []DetailPart        `json:"parts"`
	Status             string              `json:"status,omitempty"`
	NextAiringEp       *int                `json:"nextAiringEp,omitempty"`
	NextAiringAt       *int64              `json:"nextAiringAt,omitempty"`
	LatestChapter      *float64            `json:"latestChapter,omitempty"`
	MangaUpdatesID     *int                `json:"mangaupdatesId,omitempty"`
	ChapterCountSource string              `json:"chapterCountSource,omitempty"`
	ArtworkFlags       []string            `json:"artworkFlags,omitempty"`
	RelatedExternalIDs []string            `json:"relatedExternalIds,omitempty"`
	SeasonExternalIDs  []string            `json:"seasonExternalIds,omitempty"`
}

// QueryOptions lets callers pass per-request priority & MangaDex Vol-1 preferences.
type QueryOptions struct {
	Priority   []string
	PreferVol1 bool
}

// Client queries only approved official artwork providers with a shared low-RAM http.Client.
type Client struct {
	http             *http.Client
	validator        *artwork.Validator
	aniListURL       string
	mangaDexURL      string
	mangaUpdatesURL  string
	tmdbURL          string
	tmdbToken        string
	fanartURL        string
	fanartKey        string
	disableRateLimit bool
}

// Options allows overriding provider URLs (used in tests) and setting optional API keys.
type Options struct {
	AniListURL       string
	MangaDexURL      string
	MangaUpdatesURL  string
	TMDBURL          string
	TMDBToken        string
	FanartURL        string
	FanartKey        string
	HTTPClient       *http.Client
	Validator        *artwork.Validator
	AllowTestHosts   map[string]bool
	SkipValidation   bool
	DisableRateLimit bool
	ForceRateLimit   bool
}

// NewClient constructs a lookup Client reusing a single http.Client.
func NewClient(opts Options) *Client {
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{
			Timeout: 10 * time.Second,
		}
	}
	v := opts.Validator
	if v == nil {
		v = &artwork.Validator{
			Client:         hc,
			AllowTestHosts: opts.AllowTestHosts,
			SkipRemote:     opts.SkipValidation,
		}
	}
	aniURL := strings.TrimSpace(opts.AniListURL)
	if aniURL == "" {
		aniURL = defaultAniListURL
	}
	mdURL := strings.TrimRight(strings.TrimSpace(opts.MangaDexURL), "/")
	if mdURL == "" {
		mdURL = defaultMangaDexURL
	}
	muURL := strings.TrimRight(strings.TrimSpace(opts.MangaUpdatesURL), "/")
	if muURL == "" {
		muURL = defaultMangaUpdatesURL
	}
	tmdbURL := strings.TrimRight(strings.TrimSpace(opts.TMDBURL), "/")
	if tmdbURL == "" {
		tmdbURL = defaultTMDBURL
	}
	faURL := strings.TrimRight(strings.TrimSpace(opts.FanartURL), "/")
	if faURL == "" {
		faURL = defaultFanartURL
	}
	isLocalTest := strings.HasPrefix(aniURL, "http://127.0.0.1") ||
		strings.HasPrefix(mdURL, "http://127.0.0.1") ||
		strings.HasPrefix(tmdbURL, "http://127.0.0.1")
	disableRL := opts.DisableRateLimit || (isLocalTest && !opts.ForceRateLimit)
	return &Client{
		http:             hc,
		validator:        v,
		aniListURL:       aniURL,
		mangaDexURL:      mdURL,
		mangaUpdatesURL:  muURL,
		tmdbURL:          tmdbURL,
		tmdbToken:        strings.TrimSpace(opts.TMDBToken),
		fanartURL:        faURL,
		fanartKey:        strings.TrimSpace(opts.FanartKey),
		disableRateLimit: disableRL,
	}
}

func (c *Client) waitProvider(ctx context.Context, provider string) error {
	if c.disableRateLimit {
		return nil
	}
	return SharedLimiter(provider).Wait(ctx)
}

func inferProviderFromURL(rawURL string) string {
	u := strings.ToLower(rawURL)
	switch {
	case strings.Contains(u, "mangadex"):
		return "mangadex"
	case strings.Contains(u, "mangaupdates"):
		return "mangaupdates"
	case strings.Contains(u, "themoviedb"):
		return "tmdb"
	case strings.Contains(u, "fanart"):
		return "fanart"
	default:
		return "upstream"
	}
}

// HasTMDBKey reports whether HIGGSWATCH_TMDB_TOKEN is configured.
func (c *Client) HasTMDBKey() bool { return c.tmdbToken != "" }

// HasFanartKey reports whether HIGGSWATCH_FANART_KEY is configured.
func (c *Client) HasFanartKey() bool { return c.fanartKey != "" }

// DefaultPriorityFor returns default approved provider order per category.
func DefaultPriorityFor(cat models.MainCategory) []string {
	switch cat {
	case models.CategoryAnime:
		return []string{"anilist", "tmdb"}
	case models.CategoryManga:
		return []string{"anilist", "mangadex"}
	case models.CategoryMovie:
		return []string{"tmdb", "fanart"}
	default:
		return []string{"anilist"}
	}
}

func readBodyLimited(resp *http.Response) ([]byte, error) {
	return io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
}

func parseRetryAfter(h string) int {
	h = strings.TrimSpace(h)
	if h == "" {
		return 15
	}
	if sec, err := strconv.Atoi(h); err == nil && sec > 0 {
		return sec
	}
	return 15
}

func cleanLabels(genres []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, maxLabels)
	for _, g := range genres {
		trimmed := strings.TrimSpace(g)
		if trimmed == "" {
			continue
		}
		key := strings.ToLower(trimmed)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, trimmed)
		if len(out) >= maxLabels {
			break
		}
	}
	return out
}

func pickTitle(eng, romaji string) string {
	if t := strings.TrimSpace(eng); t != "" {
		return t
	}
	return strings.TrimSpace(romaji)
}

func appendUniqueStrings(base, extra []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(base)+len(extra))
	for _, s := range base {
		t := strings.TrimSpace(s)
		if t == "" {
			continue
		}
		k := strings.ToLower(t)
		if !seen[k] {
			seen[k] = true
			out = append(out, t)
		}
	}
	for _, s := range extra {
		t := strings.TrimSpace(s)
		if t == "" {
			continue
		}
		k := strings.ToLower(t)
		if !seen[k] {
			seen[k] = true
			out = append(out, t)
		}
	}
	return out
}

func collectAltTitles(eng, romaji, native string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range []string{eng, romaji, native} {
		t := strings.TrimSpace(raw)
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
	return out
}

// MapAnimeSubcategory maps AniList format + duration to HiggsWatch anime subcategory names.
func MapAnimeSubcategory(format string, duration *int) string {
	switch strings.ToUpper(strings.TrimSpace(format)) {
	case "OVA":
		return "OVA"
	case "SPECIAL":
		return "Specials"
	case "TV_SHORT":
		return "Sub 10"
	}
	if duration != nil && *duration > 0 && *duration <= 10 {
		return "Sub 10"
	}
	return "Default"
}

// MapMangaSubcategory maps AniList format + countryOfOrigin to HiggsWatch manga subcategory names.
func MapMangaSubcategory(format, country string) string {
	if strings.ToUpper(strings.TrimSpace(format)) == "NOVEL" {
		return "Novel"
	}
	switch strings.ToUpper(strings.TrimSpace(country)) {
	case "KR":
		return "Manhwa"
	case "CN", "TW":
		return "Manhua"
	default:
		return "Manga"
	}
}

func (c *Client) validateCover(ctx context.Context, rawURL, fallbackSource string, w, h int) (url string, source string) {
	if strings.TrimSpace(rawURL) == "" {
		return "", ""
	}
	if _, _, err := c.validator.ValidateCandidate(ctx, rawURL, artwork.KindPortraitCover, w, h); err != nil {
		return "", ""
	}
	src := artwork.SourceForURL(rawURL)
	if src == "" {
		src = fallbackSource
	}
	return rawURL, src
}

func (c *Client) validateBanner(ctx context.Context, rawURL, fallbackSource string, w, h int) (url string, source string) {
	if strings.TrimSpace(rawURL) == "" {
		return "", ""
	}
	if _, _, err := c.validator.ValidateCandidate(ctx, rawURL, artwork.KindHeroBanner, w, h); err != nil {
		return "", ""
	}
	src := artwork.SourceForURL(rawURL)
	if src == "" {
		src = fallbackSource
	}
	return rawURL, src
}

// Search returns up to 6 ranked candidate matches using approved providers only.
func (c *Client) Search(ctx context.Context, category models.MainCategory, query string) ([]Candidate, error) {
	return c.SearchWithOptions(ctx, category, query, QueryOptions{
		Priority:   DefaultPriorityFor(category),
		PreferVol1: true,
	})
}

// SearchWithOptions searches using the configured per-category provider priority.
func (c *Client) SearchWithOptions(ctx context.Context, category models.MainCategory, query string, opts QueryOptions) ([]Candidate, error) {
	q := strings.TrimSpace(query)
	if !models.ValidCategories[category] {
		return nil, &BadRequestError{Msg: fmt.Sprintf("invalid category %q", category)}
	}
	if q == "" {
		return nil, &BadRequestError{Msg: "query parameter q is required"}
	}

	priority := opts.Priority
	if len(priority) == 0 {
		priority = DefaultPriorityFor(category)
	}

	merged := make([]Candidate, 0, maxCandidates)
	seen := map[string]bool{}
	var lastErr error

	for _, rawProv := range priority {
		prov := strings.ToLower(strings.TrimSpace(rawProv))
		var list []Candidate
		var err error

		switch {
		case category == models.CategoryAnime && prov == "anilist":
			list, err = c.searchAniList(ctx, "ANIME", "", q, models.CategoryAnime)
		case category == models.CategoryAnime && prov == "tmdb" && c.tmdbToken != "":
			list, err = c.searchTMDBTV(ctx, q)
		case category == models.CategoryManga && prov == "anilist":
			list, err = c.searchAniList(ctx, "MANGA", "", q, models.CategoryManga)
		case category == models.CategoryManga && prov == "mangadex":
			list, err = c.searchMangaDex(ctx, q, opts.PreferVol1)
		case category == models.CategoryMovie && prov == "tmdb" && c.tmdbToken != "":
			list, err = c.searchTMDBMovies(ctx, q)
		case category == models.CategoryMovie && prov == "anilist":
			list, err = c.searchAniList(ctx, "ANIME", "MOVIE", q, models.CategoryMovie)
		default:
			continue
		}

		if err != nil {
			var rl *RateLimitError
			if errors.As(err, &rl) && len(merged) == 0 {
				return nil, err
			}
			lastErr = err
			continue
		}
		for _, item := range list {
			k := item.Provider + ":" + item.ID
			if seen[k] {
				continue
			}
			seen[k] = true
			merged = append(merged, item)
			if len(merged) >= maxCandidates {
				return merged, nil
			}
		}
	}

	// If movies requested and TMDb token not configured, allow AniList anime movies (zero-key approved host).
	if category == models.CategoryMovie && len(merged) == 0 && c.tmdbToken == "" {
		list, err := c.searchAniList(ctx, "ANIME", "MOVIE", q, models.CategoryMovie)
		if err == nil {
			for _, item := range list {
				merged = append(merged, item)
				if len(merged) >= maxCandidates {
					break
				}
			}
		} else {
			lastErr = err
		}
	}

	if len(merged) == 0 && lastErr != nil {
		return nil, lastErr
	}
	return merged, nil
}

// GetDetail fetches full enriched metadata including split portrait coverUrl and landscape bannerUrl.
func (c *Client) GetDetail(ctx context.Context, category models.MainCategory, provider, externalID string) (Detail, error) {
	return c.GetDetailWithOptions(ctx, category, provider, externalID, QueryOptions{PreferVol1: true})
}

// GetDetailWithOptions fetches full enriched metadata with optional MangaDex Vol-1 preference.
func (c *Client) GetDetailWithOptions(ctx context.Context, category models.MainCategory, provider, externalID string, opts QueryOptions) (Detail, error) {
	if !models.ValidCategories[category] {
		return Detail{}, &BadRequestError{Msg: fmt.Sprintf("invalid category %q", category)}
	}
	p := strings.ToLower(strings.TrimSpace(provider))
	id := strings.TrimSpace(externalID)
	if id == "" {
		return Detail{}, &BadRequestError{Msg: "id parameter is required"}
	}

	switch p {
	case "anilist":
		numID, err := strconv.Atoi(id)
		if err != nil || numID <= 0 {
			return Detail{}, &BadRequestError{Msg: fmt.Sprintf("invalid anilist id %q", id)}
		}
		return c.getAniListDetail(ctx, category, numID)
	case "mangadex":
		return c.getMangaDexDetail(ctx, id, opts.PreferVol1)
	case "tmdb":
		if c.tmdbToken == "" {
			return Detail{}, &BadRequestError{Msg: "TMDB token not configured"}
		}
		if category == models.CategoryAnime {
			return c.getTMDBTVDetail(ctx, id)
		}
		return c.getTMDBMovieDetail(ctx, id)
	default:
		return Detail{}, &BadRequestError{Msg: fmt.Sprintf("unsupported provider %q", provider)}
	}
}

// ============================================================
// AniList GraphQL (s4.anilist.co)
// ============================================================

type aniListTitle struct {
	English string `json:"english"`
	Romaji  string `json:"romaji"`
	Native  string `json:"native"`
}

type aniListCover struct {
	ExtraLarge string `json:"extraLarge"`
	Large      string `json:"large"`
}

type aniListDate struct {
	Year  *int `json:"year"`
	Month *int `json:"month"`
	Day   *int `json:"day"`
}

type aniListAiring struct {
	Episode  int   `json:"episode"`
	AiringAt int64 `json:"airingAt"`
}

type aniListMedia struct {
	ID                int            `json:"id"`
	Type              string         `json:"type"`
	Title             aniListTitle   `json:"title"`
	Synonyms          []string       `json:"synonyms"`
	Description       string         `json:"description"`
	NextAiringEpisode *aniListAiring `json:"nextAiringEpisode"`
	BannerImage       string         `json:"bannerImage"`
	CoverImage      aniListCover `json:"coverImage"`
	Genres          []string     `json:"genres"`
	Format          string       `json:"format"`
	Episodes        *int         `json:"episodes"`
	Chapters        *int         `json:"chapters"`
	Duration        *int         `json:"duration"`
	SeasonYear      *int         `json:"seasonYear"`
	StartDate       aniListDate  `json:"startDate"`
	Status          string       `json:"status"`
	CountryOfOrigin string       `json:"countryOfOrigin"`
	Relations       *struct {
		Edges []struct {
			RelationType string `json:"relationType"`
			Node         struct {
				ID     int    `json:"id"`
				Type   string `json:"type"`
				Format string `json:"format"`
				Status string `json:"status"`
			} `json:"node"`
		} `json:"edges"`
	} `json:"relations"`
}

func (c *Client) postAniList(ctx context.Context, query string, variables map[string]any, dst any) error {
	if err := c.waitProvider(ctx, "anilist"); err != nil {
		return err
	}
	body, err := json.Marshal(map[string]any{
		"query":     query,
		"variables": variables,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.aniListURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "HiggsWatch/1.0")

	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusForbidden {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return &RateLimitError{
			Provider:   "anilist",
			RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After")),
			StatusCode: resp.StatusCode,
		}
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("anilist HTTP %d", resp.StatusCode)
	}
	if err := json.Unmarshal(data, dst); err != nil {
		return fmt.Errorf("decode anilist response: %w", err)
	}
	return nil
}

// BatchMediaMeta holds lightweight metadata returned by AniList Page.media(id_in: [...]).
type BatchMediaMeta struct {
	ID           int
	Title        string
	AltTitles    []string
	Synopsis     string
	Year         int
	Status       string
	NextAiringEp *int
	NextAiringAt *int64
}

const aniListBatchByIDsQuery = `
query ($ids: [Int], $type: MediaType, $perPage: Int) {
  Page(perPage: $perPage) {
    media(id_in: $ids, type: $type) {
      id
      title { english romaji native }
      synonyms
      description(asHtml: false)
      seasonYear
      startDate { year }
      status
      nextAiringEpisode { episode airingAt }
    }
  }
}`

// FetchAniListBatchByIDs fetches synopsis, release_year, altTitles, status, and
// nextAiringEpisode for up to N pinned AniList IDs in <= ceil(N/50) GraphQL calls.
func (c *Client) FetchAniListBatchByIDs(ctx context.Context, ids []int, mediaType string) (map[int]BatchMediaMeta, error) {
	out := make(map[int]BatchMediaMeta, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	// Deduplicate positive IDs while preserving order.
	seen := make(map[int]bool, len(ids))
	clean := make([]int, 0, len(ids))
	for _, id := range ids {
		if id > 0 && !seen[id] {
			seen[id] = true
			clean = append(clean, id)
		}
	}
	if len(clean) == 0 {
		return out, nil
	}
	mt := strings.ToUpper(strings.TrimSpace(mediaType))
	if mt != "MANGA" {
		mt = "ANIME"
	}

	const batchSize = 50
	for start := 0; start < len(clean); start += batchSize {
		end := start + batchSize
		if end > len(clean) {
			end = len(clean)
		}
		chunk := clean[start:end]
		var raw struct {
			Data struct {
				Page struct {
					Media []aniListMedia `json:"media"`
				} `json:"Page"`
			} `json:"data"`
		}
		if err := c.postAniList(ctx, aniListBatchByIDsQuery, map[string]any{
			"ids":     chunk,
			"type":    mt,
			"perPage": batchSize,
		}, &raw); err != nil {
			return out, err
		}
		for _, m := range raw.Data.Page.Media {
			if m.ID <= 0 {
				continue
			}
			year := 0
			if m.SeasonYear != nil && *m.SeasonYear > 0 {
				year = *m.SeasonYear
			} else if m.StartDate.Year != nil && *m.StartDate.Year > 0 {
				year = *m.StartDate.Year
			}
			var nextEp *int
			var nextAt *int64
			if m.NextAiringEpisode != nil && m.NextAiringEpisode.Episode > 0 && m.NextAiringEpisode.AiringAt > 0 {
				ep := m.NextAiringEpisode.Episode
				at := m.NextAiringEpisode.AiringAt
				nextEp = &ep
				nextAt = &at
			}
			out[m.ID] = BatchMediaMeta{
				ID:           m.ID,
				Title:        pickTitle(m.Title.English, m.Title.Romaji),
				AltTitles:    appendUniqueStrings(collectAltTitles(m.Title.English, m.Title.Romaji, m.Title.Native), m.Synonyms),
				Synopsis:     CleanSynopsis(m.Description),
				Year:         year,
				Status:       m.Status,
				NextAiringEp: nextEp,
				NextAiringAt: nextAt,
			}
		}
		debug.FreeOSMemory()
	}
	return out, nil
}

const aniListSearchQuery = `
query ($search: String, $type: MediaType, $format: MediaFormat, $perPage: Int) {
  Page(perPage: $perPage) {
    media(search: $search, type: $type, format: $format, sort: SEARCH_MATCH) {
      id
      type
      title { english romaji native }
      synonyms
      bannerImage
      coverImage { extraLarge large }
      genres
      format
      episodes
      chapters
      duration
      seasonYear
      startDate { year month day }
      status
      countryOfOrigin
      relations {
        edges {
          relationType
          node {
            id
            type
            format
            status
          }
        }
      }
    }
  }
}`

func pickAniListPortraitCandidate(extraLarge, large string) string {
	if x := strings.TrimSpace(extraLarge); x != "" {
		return x
	}
	return strings.TrimSpace(large)
}

func (c *Client) searchAniList(ctx context.Context, mediaType, format, q string, targetCat models.MainCategory) ([]Candidate, error) {
	vars := map[string]any{
		"search":  q,
		"type":    mediaType,
		"perPage": maxCandidates,
	}
	if format != "" {
		vars["format"] = format
	}

	var raw struct {
		Data struct {
			Page struct {
				Media []aniListMedia `json:"media"`
			} `json:"Page"`
		} `json:"data"`
	}
	if err := c.postAniList(ctx, aniListSearchQuery, vars, &raw); err != nil {
		return nil, err
	}

	if targetCat == models.CategoryAnime {
		return collapseAnimeSearchResults(raw.Data.Page.Media, q), nil
	}

	out := make([]Candidate, 0, len(raw.Data.Page.Media))
	for _, m := range raw.Data.Page.Media {
		cover := pickAniListPortraitCandidate(m.CoverImage.ExtraLarge, m.CoverImage.Large)
		banner := strings.TrimSpace(m.BannerImage)
		// Validate URLs only (fast search path; full geometry probe happens in GetDetail).
		if _, err := artwork.ValidateURL(cover, c.validator.AllowTestHosts); err != nil {
			cover = ""
		}
		if _, err := artwork.ValidateURL(banner, c.validator.AllowTestHosts); err != nil {
			banner = ""
		}
		coverSrc := ""
		if cover != "" {
			coverSrc = "anilist"
		}
		bannerSrc := ""
		if banner != "" {
			bannerSrc = "anilist"
		}

		year := 0
		if m.SeasonYear != nil && *m.SeasonYear > 0 {
			year = *m.SeasonYear
		} else if m.StartDate.Year != nil && *m.StartDate.Year > 0 {
			year = *m.StartDate.Year
		}
		var sub string
		switch targetCat {
		case models.CategoryAnime:
			sub = MapAnimeSubcategory(m.Format, m.Duration)
		case models.CategoryManga:
			sub = MapMangaSubcategory(m.Format, m.CountryOfOrigin)
		case models.CategoryMovie:
			sub = "Anime"
		}
		out = append(out, Candidate{
			Provider:        "anilist",
			ID:              strconv.Itoa(m.ID),
			Category:        targetCat,
			Title:           pickTitle(m.Title.English, m.Title.Romaji),
			AltTitles:       appendUniqueStrings(collectAltTitles(m.Title.English, m.Title.Romaji, m.Title.Native), m.Synonyms),
			Year:            year,
			Format:          m.Format,
			CountryOfOrigin: m.CountryOfOrigin,
			Subcategory:     sub,
			CoverURL:        cover,
			CoverSource:     coverSrc,
			BannerURL:       banner,
			BannerSource:    bannerSrc,
			HasBannerImage:  banner != "",
			Episodes:        m.Episodes,
			Chapters:        m.Chapters,
			Labels:          cleanLabels(m.Genres),
			Status:          m.Status,
		})
	}
	return out, nil
}

const aniListDetailQuery = `
query ($id: Int) {
  Media(id: $id) {
    id
    type
    title { english romaji native }
    synonyms
    description(asHtml: false)
    nextAiringEpisode { episode airingAt }
    bannerImage
    coverImage { extraLarge large }
    genres
    format
    episodes
    chapters
    duration
    seasonYear
    startDate { year }
    status
    countryOfOrigin
    relations {
      edges {
        relationType
        node {
          id
          type
          format
          status
        }
      }
    }
  }
}`

func (c *Client) fetchAniListMedia(ctx context.Context, id int) (*aniListMedia, error) {
	var raw struct {
		Data struct {
			Media *aniListMedia `json:"Media"`
		} `json:"data"`
	}
	if err := c.postAniList(ctx, aniListDetailQuery, map[string]any{"id": id}, &raw); err != nil {
		return nil, err
	}
	if raw.Data.Media == nil || raw.Data.Media.ID == 0 {
		return nil, &NotFoundError{Msg: fmt.Sprintf("anilist media %d not found", id)}
	}
	return raw.Data.Media, nil
}

func isSeasonFormat(format string) bool {
	switch strings.ToUpper(strings.TrimSpace(format)) {
	case "TV", "ONA", "TV_SHORT":
		return true
	default:
		return false
	}
}

func collectRelatedIDs(m *aniListMedia) []string {
	if m.Relations == nil {
		return nil
	}
	seen := map[string]bool{}
	out := []string{}
	for _, edge := range m.Relations.Edges {
		rt := strings.ToUpper(edge.RelationType)
		nf := strings.ToUpper(edge.Node.Format)
		if rt == "ADAPTATION" || rt == "SIDE_STORY" || rt == "SEQUEL" || rt == "PREQUEL" || nf == "MOVIE" {
			idStr := strconv.Itoa(edge.Node.ID)
			if edge.Node.ID != m.ID && !seen[idStr] {
				seen[idStr] = true
				out = append(out, idStr)
			}
		}
	}
	return out
}

func isUnreleasedOrCancelled(status string) bool {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case "NOT_YET_RELEASED", "CANCELLED":
		return true
	default:
		return false
	}
}

func (c *Client) resolveAnimeSeasons(ctx context.Context, start *aniListMedia) ([]DetailPart, []string, error) {
	if !isSeasonFormat(start.Format) {
		label := "Season 1"
		switch strings.ToUpper(start.Format) {
		case "OVA":
			label = "OVA"
		case "SPECIAL":
			label = "Special"
		}
		return []DetailPart{{Label: label, Current: 0, Total: start.Episodes, Order: 0}}, []string{strconv.Itoa(start.ID)}, nil
	}

	visited := map[int]bool{start.ID: true}
	cur := start
	for hops := 0; hops < maxChainHops; hops++ {
		if cur.Relations == nil {
			break
		}
		var prevID int
		for _, edge := range cur.Relations.Edges {
			if strings.ToUpper(edge.RelationType) == "PREQUEL" &&
				strings.ToUpper(edge.Node.Type) == "ANIME" &&
				isSeasonFormat(edge.Node.Format) &&
				!isUnreleasedOrCancelled(edge.Node.Status) &&
				!visited[edge.Node.ID] {
				prevID = edge.Node.ID
				break
			}
		}
		if prevID == 0 {
			break
		}
		visited[prevID] = true
		prevMedia, err := c.fetchAniListMedia(ctx, prevID)
		if err != nil {
			break
		}
		if isUnreleasedOrCancelled(prevMedia.Status) {
			break
		}
		cur = prevMedia
	}

	chain := []*aniListMedia{cur}
	seenFwd := map[int]bool{cur.ID: true}
	for hops := 0; hops < maxChainHops; hops++ {
		last := chain[len(chain)-1]
		if last.Relations == nil {
			break
		}
		var nextID int
		for _, edge := range last.Relations.Edges {
			if strings.ToUpper(edge.RelationType) == "SEQUEL" &&
				strings.ToUpper(edge.Node.Type) == "ANIME" &&
				isSeasonFormat(edge.Node.Format) &&
				!isUnreleasedOrCancelled(edge.Node.Status) &&
				!seenFwd[edge.Node.ID] {
				nextID = edge.Node.ID
				break
			}
		}
		if nextID == 0 {
			break
		}
		seenFwd[nextID] = true
		var nextMedia *aniListMedia
		if nextID == start.ID {
			nextMedia = start
		} else {
			m, err := c.fetchAniListMedia(ctx, nextID)
			if err != nil {
				break
			}
			nextMedia = m
		}
		// Never append NOT_YET_RELEASED / CANCELLED seasons or episode-less non-releasing TBAs.
		if isUnreleasedOrCancelled(nextMedia.Status) {
			continue
		}
		if nextMedia.Episodes == nil && !strings.EqualFold(nextMedia.Status, "RELEASING") {
			continue
		}
		chain = append(chain, nextMedia)
	}

	parts := make([]DetailPart, 0, len(chain))
	seasonIDs := make([]string, 0, len(chain))
	for i, s := range chain {
		parts = append(parts, DetailPart{
			Label:   fmt.Sprintf("Season %d", i+1),
			Current: 0,
			Total:   s.Episodes,
			Order:   i,
		})
		seasonIDs = append(seasonIDs, strconv.Itoa(s.ID))
	}
	return parts, seasonIDs, nil
}

func (c *Client) getAniListDetail(ctx context.Context, category models.MainCategory, id int) (Detail, error) {
	m, err := c.fetchAniListMedia(ctx, id)
	if err != nil {
		return Detail{}, err
	}

	coverURL, coverSrc := c.validateCover(ctx, pickAniListPortraitCandidate(m.CoverImage.ExtraLarge, m.CoverImage.Large), "anilist", 0, 0)
	if coverURL == "" && m.CoverImage.Large != "" && m.CoverImage.Large != m.CoverImage.ExtraLarge {
		coverURL, coverSrc = c.validateCover(ctx, m.CoverImage.Large, "anilist", 0, 0)
	}
	bannerURL, bannerSrc := c.validateBanner(ctx, m.BannerImage, "anilist", 0, 0)

	year := 0
	if m.SeasonYear != nil && *m.SeasonYear > 0 {
		year = *m.SeasonYear
	} else if m.StartDate.Year != nil && *m.StartDate.Year > 0 {
		year = *m.StartDate.Year
	}

	var nextEp *int
	var nextAt *int64
	if m.NextAiringEpisode != nil && m.NextAiringEpisode.Episode > 0 && m.NextAiringEpisode.AiringAt > 0 {
		ep := m.NextAiringEpisode.Episode
		at := m.NextAiringEpisode.AiringAt
		nextEp = &ep
		nextAt = &at
	}

	detail := Detail{
		Provider:           "anilist",
		ID:                 strconv.Itoa(m.ID),
		Category:           category,
		Title:              pickTitle(m.Title.English, m.Title.Romaji),
		AltTitles:          appendUniqueStrings(collectAltTitles(m.Title.English, m.Title.Romaji, m.Title.Native), m.Synonyms),
		Synopsis:           CleanSynopsis(m.Description),
		Year:               year,
		Format:             m.Format,
		CountryOfOrigin:    m.CountryOfOrigin,
		CoverURL:           coverURL,
		CoverSource:        coverSrc,
		BannerURL:          bannerURL,
		BannerSource:       bannerSrc,
		HasBannerImage:     bannerURL != "",
		Labels:             cleanLabels(m.Genres),
		Parts:              []DetailPart{},
		Status:             m.Status,
		NextAiringEp:       nextEp,
		NextAiringAt:       nextAt,
		ArtworkFlags:       models.ComputeArtworkFlags(coverURL, bannerURL),
		RelatedExternalIDs: collectRelatedIDs(m),
	}

	switch category {
	case models.CategoryAnime:
		fr, err := c.resolveAnimeFranchise(ctx, m)
		if err != nil {
			return Detail{}, err
		}
		root := fr.Root
		detail.ID = strconv.Itoa(root.ID)
		detail.Title = stripTrailingSeason1(pickTitle(root.Title.English, root.Title.Romaji))
		detail.AltTitles = appendUniqueStrings(collectAltTitles(root.Title.English, root.Title.Romaji, root.Title.Native), root.Synonyms)
		detail.Subcategory = MapAnimeSubcategory(root.Format, root.Duration)
		detail.Labels = cleanLabels(root.Genres)
		if rootCov, rootCovSrc := c.validateCover(ctx, pickAniListPortraitCandidate(root.CoverImage.ExtraLarge, root.CoverImage.Large), "anilist", 0, 0); rootCov != "" {
			detail.CoverURL = rootCov
			detail.CoverSource = rootCovSrc
		}
		if fr.BannerSource != nil && strings.TrimSpace(fr.BannerSource.BannerImage) != "" {
			if banURL, banSrc := c.validateBanner(ctx, fr.BannerSource.BannerImage, "anilist", 0, 0); banURL != "" {
				detail.BannerURL = banURL
				detail.BannerSource = banSrc
				detail.HasBannerImage = true
			}
		}
		detail.Parts = fr.Parts
		detail.SeasonExternalIDs = fr.SeasonIDs
		detail.RelatedExternalIDs = appendUniqueStrings(detail.RelatedExternalIDs, fr.RelatedIDs)
		detail.NextAiringEp = fr.NextAiringEp
		detail.NextAiringAt = fr.NextAiringAt
		detail.ArtworkFlags = models.ComputeArtworkFlags(detail.CoverURL, detail.BannerURL)
	case models.CategoryManga:
		detail.Subcategory = MapMangaSubcategory(m.Format, m.CountryOfOrigin)
		detail.Parts = []DetailPart{{Label: "Main Story", Current: 0, Total: m.Chapters, Order: 0}}
		if chRes, err := c.ResolveMangaLatestChapter(ctx, ResolveMangaChapterQuery{
			Title:         detail.Title,
			MangaType:     detail.Subcategory,
			AniListStatus: m.Status,
			AniListChs:    m.Chapters,
		}); err == nil && chRes != nil {
			lc := chRes.LatestChapter
			detail.LatestChapter = &lc
			detail.ChapterCountSource = chRes.Source
			if chRes.MangaUpdatesID > 0 {
				mu := chRes.MangaUpdatesID
				detail.MangaUpdatesID = &mu
			}
			if chRes.Completed && (detail.Parts[0].Total == nil || *detail.Parts[0].Total <= 0) {
				t := int(chRes.LatestChapter)
				detail.Parts[0].Total = &t
			}
		}
	case models.CategoryMovie:
		detail.Subcategory = "Anime"
		detail.Parts = []DetailPart{}
	}

	return detail, nil
}

// ============================================================
// MangaDex (uploads.mangadex.org/covers ONLY — never @home chapter pages)
// ============================================================

type mangaDexCoverItem struct {
	ID         string `json:"id"`
	Attributes struct {
		Volume   string `json:"volume"`
		FileName string `json:"fileName"`
	} `json:"attributes"`
}

func PickMangaDexCoverFilename(covers []mangaDexCoverItem, preferVol1 bool) string {
	if len(covers) == 0 {
		return ""
	}
	if !preferVol1 {
		for _, cv := range covers {
			if strings.TrimSpace(cv.Attributes.FileName) != "" {
				return strings.TrimSpace(cv.Attributes.FileName)
			}
		}
		return ""
	}

	type parsedVol struct {
		vol      float64
		hasNum   bool
		fileName string
	}
	list := make([]parsedVol, 0, len(covers))
	for _, cv := range covers {
		fn := strings.TrimSpace(cv.Attributes.FileName)
		if fn == "" {
			continue
		}
		vStr := strings.TrimSpace(cv.Attributes.Volume)
		vNum, err := strconv.ParseFloat(vStr, 64)
		list = append(list, parsedVol{
			vol:      vNum,
			hasNum:   err == nil && vNum > 0,
			fileName: fn,
		})
	}
	if len(list) == 0 {
		return ""
	}
	// Exact Volume 1 wins first.
	for _, pv := range list {
		if pv.hasNum && pv.vol == 1 {
			return pv.fileName
		}
	}
	// Otherwise lowest positive numbered volume.
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].hasNum != list[j].hasNum {
			return list[i].hasNum
		}
		if list[i].hasNum && list[j].hasNum {
			return list[i].vol < list[j].vol
		}
		return false
	})
	return list[0].fileName
}

func (c *Client) getJSON(ctx context.Context, rawURL, bearer string, dst any) error {
	provider := inferProviderFromURL(rawURL)
	if err := c.waitProvider(ctx, provider); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "HiggsWatch/1.0")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusForbidden {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return &RateLimitError{
			Provider:   provider,
			RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After")),
			StatusCode: resp.StatusCode,
		}
	}
	if resp.StatusCode == http.StatusNotFound {
		return &NotFoundError{Msg: "not found"}
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return json.Unmarshal(data, dst)
}

func (c *Client) fetchMangaDexCoverURL(ctx context.Context, mangaID string, preferVol1 bool) (string, error) {
	u := fmt.Sprintf("%s/cover?manga[]=%s&order[volume]=asc&limit=25", c.mangaDexURL, url.QueryEscape(mangaID))
	var parsed struct {
		Data []mangaDexCoverItem `json:"data"`
	}
	if err := c.getJSON(ctx, u, "", &parsed); err != nil {
		return "", err
	}
	fn := PickMangaDexCoverFilename(parsed.Data, preferVol1)
	if fn == "" {
		return "", nil
	}
	return fmt.Sprintf("https://uploads.mangadex.org/covers/%s/%s.512.jpg", mangaID, fn), nil
}

func pickMangaDexTitle(titles map[string]string) string {
	for _, k := range []string{"en", "ja-ro", "ko-ro", "zh-ro"} {
		if v := strings.TrimSpace(titles[k]); v != "" {
			return v
		}
	}
	for _, v := range titles {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func mapMangaDexCountry(origLang string) string {
	switch strings.ToLower(strings.TrimSpace(origLang)) {
	case "ko":
		return "KR"
	case "zh", "zh-hk":
		return "CN"
	case "ja":
		return "JP"
	default:
		return strings.ToUpper(origLang)
	}
}

func (c *Client) searchMangaDex(ctx context.Context, q string, preferVol1 bool) ([]Candidate, error) {
	u := fmt.Sprintf("%s/manga?title=%s&limit=%d&includes[]=cover_art", c.mangaDexURL, url.QueryEscape(q), maxCandidates)
	var parsed struct {
		Data []struct {
			ID         string `json:"id"`
			Attributes struct {
				Title            map[string]string   `json:"title"`
				AltTitles        []map[string]string `json:"altTitles"`
				Description      map[string]string   `json:"description"`
				OriginalLanguage string              `json:"originalLanguage"`
				Year             int               `json:"year"`
				Status           string            `json:"status"`
				Tags             []struct {
					Attributes struct {
						Name map[string]string `json:"name"`
					} `json:"attributes"`
				} `json:"tags"`
			} `json:"attributes"`
			Relationships []struct {
				Type       string `json:"type"`
				Attributes *struct {
					FileName string `json:"fileName"`
				} `json:"attributes"`
			} `json:"relationships"`
		} `json:"data"`
	}
	if err := c.getJSON(ctx, u, "", &parsed); err != nil {
		return nil, err
	}

	out := make([]Candidate, 0, len(parsed.Data))
	for _, m := range parsed.Data {
		title := pickMangaDexTitle(m.Attributes.Title)
		if title == "" {
			continue
		}
		cover := ""
		if preferVol1 {
			if cv, err := c.fetchMangaDexCoverURL(ctx, m.ID, true); err == nil && cv != "" {
				cover = cv
			}
		}
		if cover == "" {
			for _, rel := range m.Relationships {
				if rel.Type == "cover_art" && rel.Attributes != nil && rel.Attributes.FileName != "" {
					cover = fmt.Sprintf("https://uploads.mangadex.org/covers/%s/%s.512.jpg", m.ID, rel.Attributes.FileName)
					break
				}
			}
		}
		if _, err := artwork.ValidateURL(cover, c.validator.AllowTestHosts); err != nil {
			cover = ""
		}
		tags := []string{}
		for _, t := range m.Attributes.Tags {
			if name := strings.TrimSpace(t.Attributes.Name["en"]); name != "" {
				tags = append(tags, name)
			}
		}
		mdAlts := []string{}
		for _, mAlt := range m.Attributes.AltTitles {
			for _, v := range mAlt {
				mdAlts = append(mdAlts, v)
			}
		}
		cc := mapMangaDexCountry(m.Attributes.OriginalLanguage)
		out = append(out, Candidate{
			Provider:        "mangadex",
			ID:              m.ID,
			Category:        models.CategoryManga,
			Title:           title,
			AltTitles:       appendUniqueStrings([]string{title}, mdAlts),
			Year:            m.Attributes.Year,
			Format:          "MANGA",
			CountryOfOrigin: cc,
			Subcategory:     MapMangaSubcategory("MANGA", cc),
			CoverURL:        cover,
			CoverSource:     "mangadex",
			Labels:          cleanLabels(tags),
			Status:          strings.ToUpper(m.Attributes.Status),
		})
	}
	return out, nil
}

func (c *Client) getMangaDexDetail(ctx context.Context, mangaID string, preferVol1 bool) (Detail, error) {
	u := fmt.Sprintf("%s/manga/%s?includes[]=cover_art", c.mangaDexURL, url.PathEscape(mangaID))
	var parsed struct {
		Data struct {
			ID         string `json:"id"`
			Attributes struct {
				Title            map[string]string   `json:"title"`
				AltTitles        []map[string]string `json:"altTitles"`
				Description      map[string]string   `json:"description"`
				OriginalLanguage string              `json:"originalLanguage"`
				Year             int               `json:"year"`
				LastChapter      string            `json:"lastChapter"`
				Tags             []struct {
					Attributes struct {
						Name map[string]string `json:"name"`
					} `json:"attributes"`
				} `json:"tags"`
			} `json:"attributes"`
		} `json:"data"`
	}
	if err := c.getJSON(ctx, u, "", &parsed); err != nil {
		return Detail{}, err
	}
	rawCover, _ := c.fetchMangaDexCoverURL(ctx, mangaID, preferVol1)
	coverURL, coverSrc := c.validateCover(ctx, rawCover, "mangadex", 0, 0)

	tags := []string{}
	for _, t := range parsed.Data.Attributes.Tags {
		if name := strings.TrimSpace(t.Attributes.Name["en"]); name != "" {
			tags = append(tags, name)
		}
	}
	var totalPtr *int
	if ch, err := strconv.Atoi(strings.TrimSpace(parsed.Data.Attributes.LastChapter)); err == nil && ch > 0 {
		totalPtr = &ch
	}
	cc := mapMangaDexCountry(parsed.Data.Attributes.OriginalLanguage)
	return Detail{
		Provider:        "mangadex",
		ID:              mangaID,
		Category:        models.CategoryManga,
		Title:           pickMangaDexTitle(parsed.Data.Attributes.Title),
		Synopsis:        CleanSynopsis(pickMangaDexLocalized(parsed.Data.Attributes.Description)),
		Year:            parsed.Data.Attributes.Year,
		Format:          "MANGA",
		CountryOfOrigin: cc,
		Subcategory:     MapMangaSubcategory("MANGA", cc),
		CoverURL:        coverURL,
		CoverSource:     coverSrc,
		Labels:          cleanLabels(tags),
		Parts:           []DetailPart{{Label: "Main Story", Current: 0, Total: totalPtr, Order: 0}},
		ArtworkFlags:    models.ComputeArtworkFlags(coverURL, ""),
	}, nil
}

// ============================================================
// TMDb (Optional Bearer Token — posters[] & backdrops[] ONLY, NEVER stills[])
// ============================================================

type tmdbImageItem struct {
	FilePath    string  `json:"file_path"`
	Width       int     `json:"width"`
	Height      int     `json:"height"`
	ISO6391     string  `json:"iso_639_1"`
	VoteAverage float64 `json:"vote_average"`
	VoteCount   int     `json:"vote_count"`
}

func PickBestTMDBImage(items []tmdbImageItem, kind artwork.Kind) (string, int, int) {
	filtered := make([]tmdbImageItem, 0, len(items))
	for _, it := range items {
		if strings.TrimSpace(it.FilePath) == "" {
			continue
		}
		if err := artwork.ValidateDimensions(it.Width, it.Height, kind); err != nil {
			continue
		}
		filtered = append(filtered, it)
	}
	if len(filtered) == 0 {
		return "", 0, 0
	}
	langRank := func(lang string) int {
		switch strings.ToLower(strings.TrimSpace(lang)) {
		case "en":
			return 2
		case "":
			return 1
		default:
			return 0
		}
	}
	sort.SliceStable(filtered, func(i, j int) bool {
		li, lj := langRank(filtered[i].ISO6391), langRank(filtered[j].ISO6391)
		if li != lj {
			return li > lj
		}
		if filtered[i].VoteCount != filtered[j].VoteCount {
			return filtered[i].VoteCount > filtered[j].VoteCount
		}
		return filtered[i].VoteAverage > filtered[j].VoteAverage
	})
	best := filtered[0]
	size := "w780"
	if kind == artwork.KindHeroBanner {
		size = "w1280"
	}
	return fmt.Sprintf("https://image.tmdb.org/t/p/%s%s", size, best.FilePath), best.Width, best.Height
}

func parseYear(dateStr string) int {
	if len(dateStr) >= 4 {
		if y, err := strconv.Atoi(dateStr[:4]); err == nil && y > 1800 {
			return y
		}
	}
	return 0
}

func mapTMDBSubcategory(lang string, genreIDs []int) string {
	switch strings.ToLower(strings.TrimSpace(lang)) {
	case "ta":
		return "Tamil"
	case "ja":
		for _, gid := range genreIDs {
			if gid == 16 {
				return "Anime"
			}
		}
	}
	return "English"
}

func (c *Client) searchTMDBMovies(ctx context.Context, q string) ([]Candidate, error) {
	u := fmt.Sprintf("%s/search/movie?query=%s&include_adult=false&page=1", c.tmdbURL, url.QueryEscape(q))
	var parsed struct {
		Results []struct {
			ID               int    `json:"id"`
			Title            string `json:"title"`
			OriginalLanguage string `json:"original_language"`
			ReleaseDate      string `json:"release_date"`
			BackdropPath     string `json:"backdrop_path"`
			PosterPath       string `json:"poster_path"`
			GenreIDs         []int  `json:"genre_ids"`
		} `json:"results"`
	}
	if err := c.getJSON(ctx, u, c.tmdbToken, &parsed); err != nil {
		return nil, err
	}
	out := make([]Candidate, 0, maxCandidates)
	for _, r := range parsed.Results {
		if len(out) >= maxCandidates {
			break
		}
		cover := ""
		if r.PosterPath != "" {
			cover = "https://image.tmdb.org/t/p/w780" + r.PosterPath
		}
		banner := ""
		if r.BackdropPath != "" {
			banner = "https://image.tmdb.org/t/p/w1280" + r.BackdropPath
		}
		out = append(out, Candidate{
			Provider:        "tmdb",
			ID:              strconv.Itoa(r.ID),
			Category:        models.CategoryMovie,
			Title:           r.Title,
			Year:            parseYear(r.ReleaseDate),
			Format:          "MOVIE",
			CountryOfOrigin: strings.ToUpper(r.OriginalLanguage),
			Subcategory:     mapTMDBSubcategory(r.OriginalLanguage, r.GenreIDs),
			CoverURL:        cover,
			CoverSource:     "tmdb",
			BannerURL:       banner,
			BannerSource:    "tmdb",
			HasBannerImage:  banner != "",
		})
	}
	return out, nil
}

func (c *Client) searchTMDBTV(ctx context.Context, q string) ([]Candidate, error) {
	u := fmt.Sprintf("%s/search/tv?query=%s&include_adult=false&page=1", c.tmdbURL, url.QueryEscape(q))
	var parsed struct {
		Results []struct {
			ID               int    `json:"id"`
			Name             string `json:"name"`
			OriginalLanguage string `json:"original_language"`
			FirstAirDate     string `json:"first_air_date"`
			BackdropPath     string `json:"backdrop_path"`
			PosterPath       string `json:"poster_path"`
		} `json:"results"`
	}
	if err := c.getJSON(ctx, u, c.tmdbToken, &parsed); err != nil {
		return nil, err
	}
	out := make([]Candidate, 0, maxCandidates)
	for _, r := range parsed.Results {
		if len(out) >= maxCandidates {
			break
		}
		cover := ""
		if r.PosterPath != "" {
			cover = "https://image.tmdb.org/t/p/w780" + r.PosterPath
		}
		banner := ""
		if r.BackdropPath != "" {
			banner = "https://image.tmdb.org/t/p/w1280" + r.BackdropPath
		}
		out = append(out, Candidate{
			Provider:        "tmdb",
			ID:              strconv.Itoa(r.ID),
			Category:        models.CategoryAnime,
			Title:           r.Name,
			Year:            parseYear(r.FirstAirDate),
			Format:          "TV",
			CountryOfOrigin: strings.ToUpper(r.OriginalLanguage),
			Subcategory:     "Default",
			CoverURL:        cover,
			CoverSource:     "tmdb",
			BannerURL:       banner,
			BannerSource:    "tmdb",
			HasBannerImage:  banner != "",
		})
	}
	return out, nil
}

func (c *Client) fetchTMDBImages(ctx context.Context, kindPath, id string) (posters []tmdbImageItem, backdrops []tmdbImageItem) {
	u := fmt.Sprintf("%s/%s/%s/images", c.tmdbURL, kindPath, url.PathEscape(id))
	var imgs struct {
		Posters   []tmdbImageItem `json:"posters"`
		Backdrops []tmdbImageItem `json:"backdrops"`
		// Explicitly NEVER decode or use stills[]
	}
	if err := c.getJSON(ctx, u, c.tmdbToken, &imgs); err != nil {
		return nil, nil
	}
	return imgs.Posters, imgs.Backdrops
}

func (c *Client) getTMDBMovieDetail(ctx context.Context, id string) (Detail, error) {
	u := fmt.Sprintf("%s/movie/%s", c.tmdbURL, url.PathEscape(id))
	var r struct {
		ID               int    `json:"id"`
		Title            string `json:"title"`
		Overview         string `json:"overview"`
		OriginalLanguage string `json:"original_language"`
		ReleaseDate      string `json:"release_date"`
		Genres           []struct {
			ID   int    `json:"id"`
			Name string `json:"name"`
		} `json:"genres"`
	}
	if err := c.getJSON(ctx, u, c.tmdbToken, &r); err != nil {
		return Detail{}, err
	}
	posters, backdrops := c.fetchTMDBImages(ctx, "movie", id)
	rawCover, cw, ch := PickBestTMDBImage(posters, artwork.KindPortraitCover)
	rawBanner, bw, bh := PickBestTMDBImage(backdrops, artwork.KindHeroBanner)
	coverURL, coverSrc := c.validateCover(ctx, rawCover, "tmdb", cw, ch)
	bannerURL, bannerSrc := c.validateBanner(ctx, rawBanner, "tmdb", bw, bh)

	genreIDs := make([]int, 0, len(r.Genres))
	genreNames := make([]string, 0, len(r.Genres))
	for _, g := range r.Genres {
		genreIDs = append(genreIDs, g.ID)
		genreNames = append(genreNames, g.Name)
	}
	return Detail{
		Provider:        "tmdb",
		ID:              strconv.Itoa(r.ID),
		Category:        models.CategoryMovie,
		Title:           r.Title,
		Synopsis:        CleanSynopsis(r.Overview),
		Year:            parseYear(r.ReleaseDate),
		Format:          "MOVIE",
		CountryOfOrigin: strings.ToUpper(r.OriginalLanguage),
		Subcategory:     mapTMDBSubcategory(r.OriginalLanguage, genreIDs),
		CoverURL:        coverURL,
		CoverSource:     coverSrc,
		BannerURL:       bannerURL,
		BannerSource:    bannerSrc,
		HasBannerImage:  bannerURL != "",
		Labels:          cleanLabels(genreNames),
		Parts:           []DetailPart{},
		ArtworkFlags:    models.ComputeArtworkFlags(coverURL, bannerURL),
	}, nil
}

func (c *Client) getTMDBTVDetail(ctx context.Context, id string) (Detail, error) {
	u := fmt.Sprintf("%s/tv/%s", c.tmdbURL, url.PathEscape(id))
	var r struct {
		ID               int    `json:"id"`
		Name             string `json:"name"`
		Overview         string `json:"overview"`
		OriginalLanguage string `json:"original_language"`
		FirstAirDate     string `json:"first_air_date"`
		Genres           []struct {
			Name string `json:"name"`
		} `json:"genres"`
		Seasons []struct {
			SeasonNumber int `json:"season_number"`
			EpisodeCount int `json:"episode_count"`
		} `json:"seasons"`
	}
	if err := c.getJSON(ctx, u, c.tmdbToken, &r); err != nil {
		return Detail{}, err
	}
	posters, backdrops := c.fetchTMDBImages(ctx, "tv", id)
	rawCover, cw, ch := PickBestTMDBImage(posters, artwork.KindPortraitCover)
	rawBanner, bw, bh := PickBestTMDBImage(backdrops, artwork.KindHeroBanner)
	coverURL, coverSrc := c.validateCover(ctx, rawCover, "tmdb", cw, ch)
	bannerURL, bannerSrc := c.validateBanner(ctx, rawBanner, "tmdb", bw, bh)

	genreNames := make([]string, 0, len(r.Genres))
	for _, g := range r.Genres {
		genreNames = append(genreNames, g.Name)
	}
	parts := []DetailPart{}
	for _, s := range r.Seasons {
		if s.SeasonNumber <= 0 {
			continue
		}
		var tot *int
		if s.EpisodeCount > 0 {
			ec := s.EpisodeCount
			tot = &ec
		}
		parts = append(parts, DetailPart{
			Label:   fmt.Sprintf("Season %d", s.SeasonNumber),
			Current: 0,
			Total:   tot,
			Order:   len(parts),
		})
	}
	return Detail{
		Provider:        "tmdb",
		ID:              strconv.Itoa(r.ID),
		Category:        models.CategoryAnime,
		Title:           r.Name,
		Synopsis:        CleanSynopsis(r.Overview),
		Year:            parseYear(r.FirstAirDate),
		Format:          "TV",
		CountryOfOrigin: strings.ToUpper(r.OriginalLanguage),
		Subcategory:     "Default",
		CoverURL:        coverURL,
		CoverSource:     coverSrc,
		BannerURL:       bannerURL,
		BannerSource:    bannerSrc,
		HasBannerImage:  bannerURL != "",
		Labels:          cleanLabels(genreNames),
		Parts:           parts,
		ArtworkFlags:    models.ComputeArtworkFlags(coverURL, bannerURL),
	}, nil
}

var (
	reBreakTag     = regexp.MustCompile(`(?i)<br\s*/?>|</p\s*>`)
	reHTMLTag      = regexp.MustCompile(`<[^>]+>`)
	reMarkdownLink = regexp.MustCompile(`\[([^\]]+)\]\([^)]+\)`)
	reMarkdownEmph = regexp.MustCompile(`(\*\*|__|~~)`)
	reMultiBlank   = regexp.MustCompile(`\n{3,}`)
	reMultiSpace   = regexp.MustCompile(`[ \t]{2,}`)
)

// CleanSynopsis strips HTML tags, basic markdown, and excess whitespace from
// provider descriptions so Detail Pages display clean plain text.
func CleanSynopsis(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = reBreakTag.ReplaceAllString(s, "\n")
	s = reHTMLTag.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	s = reMarkdownLink.ReplaceAllString(s, "$1")
	s = reMarkdownEmph.ReplaceAllString(s, "")
	// Trim trailing "(Source: ...)" boilerplate common on AniList/MAL if on its own line or tail.
	lines := strings.Split(s, "\n")
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		l := strings.TrimSpace(reMultiSpace.ReplaceAllString(line, " "))
		cleaned = append(cleaned, l)
	}
	s = strings.TrimSpace(reMultiBlank.ReplaceAllString(strings.Join(cleaned, "\n"), "\n\n"))
	const maxLen = 2000
	if len(s) > maxLen {
		cut := s[:maxLen]
		if idx := strings.LastIndex(cut, " "); idx > maxLen-120 {
			cut = cut[:idx]
		}
		s = strings.TrimSpace(cut) + "…"
	}
	return s
}

func pickMangaDexLocalized(m map[string]string) string {
	for _, key := range []string{"en", "en-us", "en-gb"} {
		if v := strings.TrimSpace(m[key]); v != "" {
			return v
		}
	}
	for _, v := range m {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
