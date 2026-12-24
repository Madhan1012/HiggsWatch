package lookup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"higgswatch/internal/models"
)

const (
	defaultAniListURL = "https://graphql.anilist.co"
	defaultITunesURL  = "https://itunes.apple.com/search"
	defaultTMDBURL    = "https://api.themoviedb.org/3"
	maxBodyBytes      = 1 << 20 // 1 MiB response cap
	maxCandidates     = 6
	maxLabels         = 6
	maxChainHops      = 10
)

// RateLimitError signals an upstream HTTP 429 response.
type RateLimitError struct {
	Provider   string
	RetryAfter int // seconds
}

func (e *RateLimitError) Error() string {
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
	Provider        string              `json:"provider"` // anilist | tmdb | itunes
	ID              string              `json:"id"`
	Category        models.MainCategory `json:"category"`
	Title           string              `json:"title"`
	AltTitles       []string            `json:"altTitles,omitempty"`
	Year            int                 `json:"year,omitempty"`
	Format          string              `json:"format,omitempty"`
	CountryOfOrigin string              `json:"countryOfOrigin,omitempty"`
	Subcategory     string              `json:"subcategory"`
	CoverURL        string              `json:"coverUrl,omitempty"`
	HasBannerImage  bool                `json:"hasBannerImage,omitempty"`
	Episodes        *int                `json:"episodes,omitempty"`
	Chapters        *int                `json:"chapters,omitempty"`
	Labels          []string            `json:"labels,omitempty"`
	Status          string              `json:"status,omitempty"`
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
	Year               int                 `json:"year,omitempty"`
	Format             string              `json:"format,omitempty"`
	CountryOfOrigin    string              `json:"countryOfOrigin,omitempty"`
	Subcategory        string              `json:"subcategory"`
	CoverURL           string              `json:"coverUrl,omitempty"`
	HasBannerImage     bool                `json:"hasBannerImage,omitempty"`
	Labels             []string            `json:"labels"`
	Parts              []DetailPart        `json:"parts"`
	RelatedExternalIDs []string            `json:"relatedExternalIds,omitempty"`
	SeasonExternalIDs  []string            `json:"seasonExternalIds,omitempty"`
}

// Client queries AniList, iTunes, and optionally TMDB with a shared low-RAM http.Client.
type Client struct {
	http       *http.Client
	aniListURL string
	iTunesURL  string
	tmdbURL    string
	tmdbToken  string
}

// Options allows overriding provider URLs (used in tests) and setting optional TMDB token.
type Options struct {
	AniListURL string
	ITunesURL  string
	TMDBURL    string
	TMDBToken  string
	HTTPClient *http.Client
}

// NewClient constructs a lookup Client reusing a single http.Client.
func NewClient(opts Options) *Client {
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{
			Timeout: 10 * time.Second,
		}
	}
	aniURL := strings.TrimSpace(opts.AniListURL)
	if aniURL == "" {
		aniURL = defaultAniListURL
	}
	itURL := strings.TrimSpace(opts.ITunesURL)
	if itURL == "" {
		itURL = defaultITunesURL
	}
	tmdbURL := strings.TrimRight(strings.TrimSpace(opts.TMDBURL), "/")
	if tmdbURL == "" {
		tmdbURL = defaultTMDBURL
	}
	return &Client{
		http:       hc,
		aniListURL: aniURL,
		iTunesURL:  itURL,
		tmdbURL:    tmdbURL,
		tmdbToken:  strings.TrimSpace(opts.TMDBToken),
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

func pickCover(banner, extraLarge, large string) (url string, hasBanner bool) {
	if b := strings.TrimSpace(banner); b != "" {
		return b, true
	}
	if x := strings.TrimSpace(extraLarge); x != "" {
		return x, false
	}
	if l := strings.TrimSpace(large); l != "" {
		return l, false
	}
	return "", false
}

// pickMangaCover prefers vertical portrait cover art (extraLarge -> large) for 2:3 Manga posters.
func pickMangaCover(extraLarge, large, banner string) (url string, hasBanner bool) {
	if x := strings.TrimSpace(extraLarge); x != "" {
		return x, strings.TrimSpace(banner) != ""
	}
	if l := strings.TrimSpace(large); l != "" {
		return l, strings.TrimSpace(banner) != ""
	}
	if b := strings.TrimSpace(banner); b != "" {
		return b, true
	}
	return "", false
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

// Search returns up to 6 ranked candidate matches for the given category and query.
func (c *Client) Search(ctx context.Context, category models.MainCategory, query string) ([]Candidate, error) {
	q := strings.TrimSpace(query)
	if !models.ValidCategories[category] {
		return nil, &BadRequestError{Msg: fmt.Sprintf("invalid category %q", category)}
	}
	if q == "" {
		return nil, &BadRequestError{Msg: "query parameter q is required"}
	}

	switch category {
	case models.CategoryAnime:
		return c.searchAniList(ctx, "ANIME", "", q, models.CategoryAnime)
	case models.CategoryManga:
		return c.searchAniList(ctx, "MANGA", "", q, models.CategoryManga)
	case models.CategoryMovie:
		if c.tmdbToken != "" {
			return c.searchTMDBMovies(ctx, q)
		}
		return c.searchMoviesFallback(ctx, q)
	default:
		return nil, &BadRequestError{Msg: fmt.Sprintf("unsupported category %q", category)}
	}
}

// GetDetail fetches full enriched metadata including multi-season resolution for anime.
func (c *Client) GetDetail(ctx context.Context, category models.MainCategory, provider, externalID string) (Detail, error) {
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
	case "itunes":
		return c.getITunesMovieDetail(ctx, id)
	case "tmdb":
		if c.tmdbToken == "" {
			return Detail{}, &BadRequestError{Msg: "TMDB token not configured"}
		}
		return c.getTMDBMovieDetail(ctx, id)
	default:
		return Detail{}, &BadRequestError{Msg: fmt.Sprintf("unsupported provider %q", provider)}
	}
}

// ============================================================
// AniList GraphQL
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
	Year *int `json:"year"`
}

type aniListMedia struct {
	ID              int          `json:"id"`
	Type            string       `json:"type"`
	Title           aniListTitle `json:"title"`
	BannerImage     string       `json:"bannerImage"`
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
			} `json:"node"`
		} `json:"edges"`
	} `json:"relations"`
}

func (c *Client) postAniList(ctx context.Context, query string, variables map[string]any, dst any) error {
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

	if resp.StatusCode == http.StatusTooManyRequests {
		return &RateLimitError{
			Provider:   "anilist",
			RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After")),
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

const aniListSearchAnimeQuery = `
query ($search: String, $type: MediaType, $format: MediaFormat, $perPage: Int) {
  Page(perPage: $perPage) {
    media(search: $search, type: $type, format: $format, sort: SEARCH_MATCH) {
      id
      type
      title { english romaji native }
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
    }
  }
}`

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
	if err := c.postAniList(ctx, aniListSearchAnimeQuery, vars, &raw); err != nil {
		return nil, err
	}

	out := make([]Candidate, 0, len(raw.Data.Page.Media))
	for _, m := range raw.Data.Page.Media {
		var cover string
		var hasBanner bool
		if targetCat == models.CategoryManga {
			cover, hasBanner = pickMangaCover(m.CoverImage.ExtraLarge, m.CoverImage.Large, m.BannerImage)
		} else {
			cover, hasBanner = pickCover(m.BannerImage, m.CoverImage.ExtraLarge, m.CoverImage.Large)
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
			AltTitles:       collectAltTitles(m.Title.English, m.Title.Romaji, m.Title.Native),
			Year:            year,
			Format:          m.Format,
			CountryOfOrigin: m.CountryOfOrigin,
			Subcategory:     sub,
			CoverURL:        cover,
			HasBannerImage:  hasBanner,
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

	// Walk PREQUEL backwards to find root season.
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
			// If rate limited during chain walk, stop cleanly rather than failing whole lookup.
			var rl *RateLimitError
			if errors.As(err, &rl) {
				break
			}
			break
		}
		cur = prevMedia
	}

	// Walk SEQUEL forward collecting seasons in chronological order.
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
	var cover string
	var hasBanner bool
	if category == models.CategoryManga {
		cover, hasBanner = pickMangaCover(m.CoverImage.ExtraLarge, m.CoverImage.Large, m.BannerImage)
	} else {
		cover, hasBanner = pickCover(m.BannerImage, m.CoverImage.ExtraLarge, m.CoverImage.Large)
	}
	year := 0
	if m.SeasonYear != nil && *m.SeasonYear > 0 {
		year = *m.SeasonYear
	} else if m.StartDate.Year != nil && *m.StartDate.Year > 0 {
		year = *m.StartDate.Year
	}

	detail := Detail{
		Provider:           "anilist",
		ID:                 strconv.Itoa(m.ID),
		Category:           category,
		Title:              pickTitle(m.Title.English, m.Title.Romaji),
		AltTitles:          collectAltTitles(m.Title.English, m.Title.Romaji, m.Title.Native),
		Year:               year,
		Format:             m.Format,
		CountryOfOrigin:    m.CountryOfOrigin,
		CoverURL:           cover,
		HasBannerImage:     hasBanner,
		Labels:             cleanLabels(m.Genres),
		Parts:              []DetailPart{},
		RelatedExternalIDs: collectRelatedIDs(m),
	}

	switch category {
	case models.CategoryAnime:
		detail.Subcategory = MapAnimeSubcategory(m.Format, m.Duration)
		parts, seasonIDs, err := c.resolveAnimeSeasons(ctx, m)
		if err != nil {
			return Detail{}, err
		}
		detail.Parts = parts
		detail.SeasonExternalIDs = seasonIDs
	case models.CategoryManga:
		detail.Subcategory = MapMangaSubcategory(m.Format, m.CountryOfOrigin)
		detail.Parts = []DetailPart{{Label: "Main Story", Current: 0, Total: m.Chapters, Order: 0}}
	case models.CategoryMovie:
		detail.Subcategory = "Anime"
		detail.Parts = []DetailPart{}
	}

	return detail, nil
}

// ============================================================
// Movies: iTunes Search API (Zero-Key) & TMDB (Optional Token)
// ============================================================

func upgradeITunesArtwork(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.Replace(s, "100x100bb", "1200x1200bb", 1)
	s = strings.Replace(s, "60x60bb", "1200x1200bb", 1)
	return s
}

func (c *Client) searchMoviesFallback(ctx context.Context, q string) ([]Candidate, error) {
	// Query both AniList (anime movies) and iTunes Search API (English/Tamil/general).
	aniResults, aniErr := c.searchAniList(ctx, "ANIME", "MOVIE", q, models.CategoryMovie)
	itResults, itErr := c.searchITunesMovies(ctx, q)

	if aniErr != nil && itErr != nil {
		return nil, aniErr
	}

	merged := make([]Candidate, 0, maxCandidates)
	// Interleave or take top results from both so anime and live-action both appear.
	maxLen := len(aniResults)
	if len(itResults) > maxLen {
		maxLen = len(itResults)
	}
	for i := 0; i < maxLen && len(merged) < maxCandidates; i++ {
		if i < len(aniResults) {
			merged = append(merged, aniResults[i])
		}
		if i < len(itResults) && len(merged) < maxCandidates {
			merged = append(merged, itResults[i])
		}
	}
	return merged, nil
}

type iTunesResult struct {
	TrackID          int    `json:"trackId"`
	TrackName        string `json:"trackName"`
	ArtworkURL100    string `json:"artworkUrl100"`
	PrimaryGenreName string `json:"primaryGenreName"`
	ReleaseDate      string `json:"releaseDate"`
	Country          string `json:"country"`
}

func inferITunesMovieSubcategory(genre, title string) string {
	g := strings.ToLower(genre)
	if strings.Contains(g, "anime") {
		return "Anime"
	}
	if strings.Contains(g, "tamil") || strings.Contains(strings.ToLower(title), "tamil") {
		return "Tamil"
	}
	return "English"
}

func parseYear(dateStr string) int {
	if len(dateStr) >= 4 {
		if y, err := strconv.Atoi(dateStr[:4]); err == nil && y > 1800 {
			return y
		}
	}
	return 0
}

func (c *Client) searchITunesMovies(ctx context.Context, q string) ([]Candidate, error) {
	u, err := url.Parse(c.iTunesURL)
	if err != nil {
		return nil, err
	}
	params := u.Query()
	params.Set("media", "movie")
	params.Set("limit", "5")
	params.Set("term", q)
	u.RawQuery = params.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "HiggsWatch/1.0")

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, &RateLimitError{Provider: "itunes", RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("itunes HTTP %d", resp.StatusCode)
	}

	var parsed struct {
		Results []iTunesResult `json:"results"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return nil, fmt.Errorf("decode itunes response: %w", err)
	}

	out := make([]Candidate, 0, len(parsed.Results))
	for _, r := range parsed.Results {
		if r.TrackID == 0 || strings.TrimSpace(r.TrackName) == "" {
			continue
		}
		labels := []string{}
		if g := strings.TrimSpace(r.PrimaryGenreName); g != "" {
			labels = append(labels, g)
		}
		out = append(out, Candidate{
			Provider:        "itunes",
			ID:              strconv.Itoa(r.TrackID),
			Category:        models.CategoryMovie,
			Title:           strings.TrimSpace(r.TrackName),
			Year:            parseYear(r.ReleaseDate),
			Format:          "MOVIE",
			CountryOfOrigin: r.Country,
			Subcategory:     inferITunesMovieSubcategory(r.PrimaryGenreName, r.TrackName),
			CoverURL:        upgradeITunesArtwork(r.ArtworkURL100),
			Labels:          cleanLabels(labels),
		})
	}
	return out, nil
}

func (c *Client) getITunesMovieDetail(ctx context.Context, id string) (Detail, error) {
	u, err := url.Parse(c.iTunesURL)
	if err != nil {
		return Detail{}, err
	}
	// Derive lookup URL from search URL (same host in prod and tests).
	u.Path = strings.Replace(u.Path, "/search", "/lookup", 1)
	params := u.Query()
	params.Set("id", id)
	u.RawQuery = params.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return Detail{}, err
	}
	req.Header.Set("User-Agent", "HiggsWatch/1.0")

	resp, err := c.http.Do(req)
	if err != nil {
		return Detail{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return Detail{}, &RateLimitError{Provider: "itunes", RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return Detail{}, err
	}
	var parsed struct {
		Results []iTunesResult `json:"results"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return Detail{}, err
	}
	if len(parsed.Results) == 0 {
		return Detail{}, &NotFoundError{Msg: fmt.Sprintf("itunes movie %s not found", id)}
	}
	r := parsed.Results[0]
	labels := []string{}
	if g := strings.TrimSpace(r.PrimaryGenreName); g != "" {
		labels = append(labels, g)
	}
	return Detail{
		Provider:        "itunes",
		ID:              strconv.Itoa(r.TrackID),
		Category:        models.CategoryMovie,
		Title:           strings.TrimSpace(r.TrackName),
		Year:            parseYear(r.ReleaseDate),
		Format:          "MOVIE",
		CountryOfOrigin: r.Country,
		Subcategory:     inferITunesMovieSubcategory(r.PrimaryGenreName, r.TrackName),
		CoverURL:        upgradeITunesArtwork(r.ArtworkURL100),
		Labels:          cleanLabels(labels),
		Parts:           []DetailPart{},
	}, nil
}

// TMDB (optional Bearer token)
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
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.tmdbToken)
	req.Header.Set("Accept", "application/json")

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return nil, &RateLimitError{Provider: "tmdb", RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("tmdb HTTP %d", resp.StatusCode)
	}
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
	if err := json.Unmarshal(data, &parsed); err != nil {
		return nil, err
	}

	out := make([]Candidate, 0, maxCandidates)
	for _, r := range parsed.Results {
		if len(out) >= maxCandidates {
			break
		}
		cover := ""
		hasBanner := false
		if r.BackdropPath != "" {
			cover = "https://image.tmdb.org/t/p/w1280" + r.BackdropPath
			hasBanner = true
		} else if r.PosterPath != "" {
			cover = "https://image.tmdb.org/t/p/w1280" + r.PosterPath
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
			HasBannerImage:  hasBanner,
		})
	}
	return out, nil
}

func (c *Client) getTMDBMovieDetail(ctx context.Context, id string) (Detail, error) {
	u := fmt.Sprintf("%s/movie/%s", c.tmdbURL, url.PathEscape(id))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return Detail{}, err
	}
	req.Header.Set("Authorization", "Bearer "+c.tmdbToken)
	req.Header.Set("Accept", "application/json")

	resp, err := c.http.Do(req)
	if err != nil {
		return Detail{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return Detail{}, &RateLimitError{Provider: "tmdb", RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	if resp.StatusCode == http.StatusNotFound {
		return Detail{}, &NotFoundError{Msg: fmt.Sprintf("tmdb movie %s not found", id)}
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return Detail{}, err
	}
	var r struct {
		ID               int    `json:"id"`
		Title            string `json:"title"`
		OriginalLanguage string `json:"original_language"`
		ReleaseDate      string `json:"release_date"`
		BackdropPath     string `json:"backdrop_path"`
		PosterPath       string `json:"poster_path"`
		Genres           []struct {
			ID   int    `json:"id"`
			Name string `json:"name"`
		} `json:"genres"`
	}
	if err := json.Unmarshal(data, &r); err != nil {
		return Detail{}, err
	}
	genreIDs := make([]int, 0, len(r.Genres))
	genreNames := make([]string, 0, len(r.Genres))
	for _, g := range r.Genres {
		genreIDs = append(genreIDs, g.ID)
		genreNames = append(genreNames, g.Name)
	}
	cover := ""
	hasBanner := false
	if r.BackdropPath != "" {
		cover = "https://image.tmdb.org/t/p/w1280" + r.BackdropPath
		hasBanner = true
	} else if r.PosterPath != "" {
		cover = "https://image.tmdb.org/t/p/w1280" + r.PosterPath
	}
	return Detail{
		Provider:        "tmdb",
		ID:              strconv.Itoa(r.ID),
		Category:        models.CategoryMovie,
		Title:           r.Title,
		Year:            parseYear(r.ReleaseDate),
		Format:          "MOVIE",
		CountryOfOrigin: strings.ToUpper(r.OriginalLanguage),
		Subcategory:     mapTMDBSubcategory(r.OriginalLanguage, genreIDs),
		CoverURL:        cover,
		HasBannerImage:  hasBanner,
		Labels:          cleanLabels(genreNames),
		Parts:           []DetailPart{},
	}, nil
}
