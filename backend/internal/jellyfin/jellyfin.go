// Package jellyfin is a lean read-only Jellyfin 12+ REST client.
// It never proxies video; it only resolves library item/episode IDs.
package jellyfin

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	maxBodyBytes = 2 << 20 // 2 MiB response cap
	userAgent    = "HiggsWatch/1.2"
)

// Config holds Jellyfin connection settings (API key stays server-side).
type Config struct {
	Enabled     bool
	InternalURL string
	PublicURL   string
	APIKey      string
	ServerID    string
	UserID      string
}

// Item is a Jellyfin Series/Movie/Episode.
type Item struct {
	ID             string            `json:"Id"`
	Name           string            `json:"Name"`
	Type           string            `json:"Type"`
	ProductionYear *int              `json:"ProductionYear"`
	ProviderIDs    map[string]string `json:"ProviderIds"`
	IndexNumber    *int              `json:"IndexNumber"`
	ParentIndexNum *int              `json:"ParentIndexNumber"`
	ParentID       string            `json:"ParentId"`
	SeasonID       string            `json:"SeasonId"`
	SeriesID       string            `json:"SeriesId"`
	RunTimeTicks   *int64            `json:"RunTimeTicks"`
}

// Candidate is a clean search result for the frontend.
type Candidate struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Year      *int   `json:"year,omitempty"`
	Type      string `json:"type"`
	TMDBID    string `json:"tmdbId,omitempty"`
	AniListID string `json:"anilistId,omitempty"`
}

// Episode is a mapped Jellyfin episode.
type Episode struct {
	SeasonNum   int
	EpisodeNum  int
	ItemID      string
	SeasonID    string
	Title       string
	DurationSec *int
}

// Client is a bounded, stateless Jellyfin client.
type Client struct {
	http *http.Client
}

// NewClient constructs a Client with a 5s timeout by default.
func NewClient() *Client {
	return &Client{http: &http.Client{Timeout: 5 * time.Second}}
}

// AuthHeader returns the exact Jellyfin 12+ MediaBrowser authorization header.
func AuthHeader(apiKey string) string {
	return "MediaBrowser Token=\"" + apiKey + "\", Client=\"HiggsWatch\", Device=\"Server\", DeviceId=\"higgswatch-local\", Version=\"1.2\""
}

func base(cfg Config) string {
	u := strings.TrimRight(strings.TrimSpace(cfg.InternalURL), "/")
	if u == "" {
		u = "http://127.0.0.1:8096"
	}
	return u
}

func (c *Client) get(ctx context.Context, cfg Config, path string, out any, auth bool) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base(cfg)+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", userAgent)
	if auth {
		if strings.TrimSpace(cfg.APIKey) == "" {
			return fmt.Errorf("jellyfin API key not configured")
		}
		req.Header.Set("Authorization", AuthHeader(cfg.APIKey))
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return fmt.Errorf("jellyfin GET %s: HTTP %d", path, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
	if err != nil {
		return err
	}
	if out != nil {
		if err := json.Unmarshal(body, out); err != nil {
			return fmt.Errorf("jellyfin decode %s: %w", path, err)
		}
	}
	return nil
}

type itemsResponse struct {
	Items []Item `json:"Items"`
	Total int    `json:"TotalRecordCount"`
}

// PublicInfo is GET /System/Info/Public (no auth).
type PublicInfo struct {
	ID         string `json:"Id"`
	ServerName string `json:"ServerName"`
}

// TestResult is the outcome of a connection test.
type TestResult struct {
	OK                  bool   `json:"ok"`
	ServerName          string `json:"serverName"`
	ServerID            string `json:"serverId"`
	UserID              string `json:"userId,omitempty"`
	LibrariesCount      int    `json:"librariesCount"`
	SeriesCount         int    `json:"seriesCount"`
	MoviesCount         int    `json:"moviesCount"`
	MusicPlaylistsCount int    `json:"musicPlaylistsCount"`
	MusicAlbumsCount    int    `json:"musicAlbumsCount"`
	MusicTracksCount    int    `json:"musicTracksCount"`
	Error               string `json:"error,omitempty"`
}

// TestConnection verifies public info then the API key via VirtualFolders,
// and best-effort collects library and music playlist counts.
func (c *Client) TestConnection(ctx context.Context, cfg Config) TestResult {
	var info PublicInfo
	if err := c.get(ctx, cfg, "/System/Info/Public", &info, false); err != nil {
		return TestResult{OK: false, Error: "Jellyfin unreachable: " + err.Error()}
	}
	var folders []json.RawMessage
	if err := c.get(ctx, cfg, "/Library/VirtualFolders", &folders, true); err != nil {
		return TestResult{OK: false, ServerName: info.ServerName, ServerID: info.ID, Error: "Jellyfin API key rejected or server error: " + err.Error()}
	}
	res := TestResult{
		OK:             true,
		ServerName:     info.ServerName,
		ServerID:       info.ID,
		LibrariesCount: len(folders),
	}
	if uid, err := c.ResolveUserID(ctx, cfg); err == nil && uid != "" {
		res.UserID = uid
		cfg.UserID = uid
	}
	// Best-effort counts via /Items/Counts (Jellyfin 10.8+ / 12+).
	var counts struct {
		MovieCount  int `json:"MovieCount"`
		SeriesCount int `json:"SeriesCount"`
		AlbumCount  int `json:"AlbumCount"`
		SongCount   int `json:"SongCount"`
	}
	if err := c.get(ctx, cfg, "/Items/Counts", &counts, true); err == nil {
		res.MoviesCount = counts.MovieCount
		res.SeriesCount = counts.SeriesCount
		res.MusicAlbumsCount = counts.AlbumCount
		res.MusicTracksCount = counts.SongCount
	}
	if playlists, err := c.ListMusicPlaylists(ctx, cfg); err == nil {
		res.MusicPlaylistsCount = len(playlists)
	}
	return res
}

func providerID(item Item, wanted string) string {
	for k, v := range item.ProviderIDs {
		if strings.EqualFold(k, wanted) {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func toCandidate(it Item) Candidate {
	return Candidate{
		ID: it.ID, Name: it.Name, Year: it.ProductionYear, Type: it.Type,
		TMDBID: providerID(it, "tmdb"), AniListID: providerID(it, "anilist"),
	}
}

// Search queries Series or Movie items by term.
func (c *Client) Search(ctx context.Context, cfg Config, q, category string) ([]Candidate, error) {
	types := "Series"
	if strings.EqualFold(category, "movie") {
		types = "Movie"
	}
	path := "/Items?Recursive=true&SearchTerm=" + url.QueryEscape(q) +
		"&IncludeItemTypes=" + types + "&Fields=ProviderIds,ProductionYear&Limit=10&EnableImages=false"
	var resp itemsResponse
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, err
	}
	out := make([]Candidate, 0, len(resp.Items))
	for _, it := range resp.Items {
		out = append(out, toCandidate(it))
	}
	return out, nil
}

// ListLibraryItems returns all Series and Movie items.
func (c *Client) ListLibraryItems(ctx context.Context, cfg Config) ([]Item, error) {
	path := "/Items?Recursive=true&IncludeItemTypes=Series,Movie&Fields=ProviderIds,ProductionYear&Limit=1000&EnableImages=false"
	var resp itemsResponse
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, err
	}
	return resp.Items, nil
}

// GetItem fetches one item by ID, preferring /Users/{userId}/Items/{id} for Jellyfin 10.9+/12+.
func (c *Client) GetItem(ctx context.Context, cfg Config, id string) (Item, error) {
	var it Item
	if uid, err := c.ResolveUserID(ctx, cfg); err == nil && uid != "" {
		path := "/Users/" + url.PathEscape(uid) + "/Items/" + url.PathEscape(id) + "?Fields=ProviderIds,ProductionYear"
		if err := c.get(ctx, cfg, path, &it, true); err == nil {
			return it, nil
		}
	}
	err := c.get(ctx, cfg, "/Items/"+url.PathEscape(id)+"?Fields=ProviderIds,ProductionYear", &it, true)
	return it, err
}

// GetEpisodes returns mapped episodes for a Series.
func (c *Client) GetEpisodes(ctx context.Context, cfg Config, seriesID string) ([]Episode, error) {
	path := "/Shows/" + url.PathEscape(seriesID) + "/Episodes?Fields=IndexNumber,ParentIndexNumber&Recursive=true&EnableImages=false"
	var resp itemsResponse
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, err
	}
	var out []Episode
	for _, it := range resp.Items {
		if it.IndexNumber == nil || it.ParentIndexNum == nil {
			continue
		}
		ep := Episode{
			SeasonNum: *it.ParentIndexNum, EpisodeNum: *it.IndexNumber,
			ItemID: it.ID, SeasonID: it.SeasonID, Title: it.Name,
		}
		if it.RunTimeTicks != nil && *it.RunTimeTicks > 0 {
			secs := int(*it.RunTimeTicks / 10_000_000)
			ep.DurationSec = &secs
		}
		out = append(out, ep)
	}
	return out, nil
}

// EntryCandidate is the minimal HiggsWatch entry shape needed for matching.
type EntryCandidate struct {
	ID        string
	Title     string
	AltTitles []string
	TMDBID    *int
	AniListID *int
}

// MatchItem finds an entry for a Jellyfin item: exact provider IDs first,
// then normalized title (or alt title) similarity >= 0.85.
func MatchItem(item Item, entries []EntryCandidate) (string, bool) {
	tmdb := providerID(item, "tmdb")
	ani := providerID(item, "anilist")
	if tmdb != "" {
		if n, err := strconv.Atoi(tmdb); err == nil {
			for _, e := range entries {
				if e.TMDBID != nil && *e.TMDBID == n {
					return e.ID, true
				}
			}
		}
	}
	if ani != "" {
		if n, err := strconv.Atoi(ani); err == nil {
			for _, e := range entries {
				if e.AniListID != nil && *e.AniListID == n {
					return e.ID, true
				}
			}
		}
	}
	best := 0.0
	bestID := ""
	for _, e := range entries {
		score := TitleSimilarity(e.Title, item.Name)
		for _, alt := range e.AltTitles {
			if s := TitleSimilarity(alt, item.Name); s > score {
				score = s
			}
		}
		if score > best {
			best, bestID = score, e.ID
		}
	}
	if best >= 0.85 {
		return bestID, true
	}
	return "", false
}

// NormalizeTitle lowercases and keeps alphanumeric tokens.
func NormalizeTitle(s string) string {
	var b strings.Builder
	lastSpace := true
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if r == '\'' || r == '’' {
			continue // Journey's -> journeys (no token split)
		}
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r > 127 {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}

// TitleSimilarity combines Levenshtein ratio and token overlap in [0,1].
func TitleSimilarity(a, b string) float64 {
	na, nb := NormalizeTitle(a), NormalizeTitle(b)
	if na == "" || nb == "" {
		return 0
	}
	if na == nb {
		return 1
	}
	ra, rb := []rune(na), []rune(nb)
	// Levenshtein
	prev := make([]int, len(rb)+1)
	cur := make([]int, len(rb)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		cur[0] = i
		for j := 1; j <= len(rb); j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			m := prev[j] + 1
			if cur[j-1]+1 < m {
				m = cur[j-1] + 1
			}
			if prev[j-1]+cost < m {
				m = prev[j-1] + cost
			}
			cur[j] = m
		}
		prev, cur = cur, prev
	}
	maxLen := float64(len(ra))
	if float64(len(rb)) > maxLen {
		maxLen = float64(len(rb))
	}
	lev := 1 - float64(prev[len(rb)])/maxLen
	// Token Dice overlap.
	set := map[string]int{}
	for _, tok := range strings.Fields(na) {
		set[tok]++
	}
	inter := 0
	seenB := map[string]bool{}
	for _, tok := range strings.Fields(nb) {
		if set[tok] > 0 && !seenB[tok] {
			inter++
			seenB[tok] = true
		}
	}
	ta := float64(len(strings.Fields(na)))
	tb := float64(len(strings.Fields(nb)))
	dice := 0.0
	if ta+tb > 0 {
		dice = 2 * float64(inter) / (ta + tb)
	}
	return 0.55*lev + 0.45*dice
}
