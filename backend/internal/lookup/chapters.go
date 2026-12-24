package lookup

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"
)

const (
	defaultMangaUpdatesURL = "https://api.mangaupdates.com/v1"
	mangaUpdatesUserAgent  = "HiggsWatch/1.1 (+local-personal-tracker)"
	maxSaneChapterNumber   = 5000.0
)

// ChapterResult holds resolved chapter count metadata (NEVER contains image URLs).
type ChapterResult struct {
	LatestChapter  float64
	Completed      bool
	MangaUpdatesID int
	Source         string // anilist | mangaupdates | mangadex
}

// ResolveMangaChapterQuery provides inputs for ResolveMangaLatestChapter.
type ResolveMangaChapterQuery struct {
	Title          string
	MangaType      string // Manga | Manhwa | Manhua | Novel
	AniListStatus  string
	AniListChs     *int
	MangaUpdatesID *int
	MangaDexID     string
}

func normChapterTitle(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	lastSpace := true
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}

func chapterTitleScore(query string, names []string) float64 {
	qn := normChapterTitle(query)
	if qn == "" {
		return 0
	}
	best := 0.0
	for _, raw := range names {
		cn := normChapterTitle(raw)
		if cn == "" {
			continue
		}
		if qn == cn {
			return 1.0
		}
		if strings.Contains(cn, qn) || strings.Contains(qn, cn) {
			ratio := float64(min(len(qn), len(cn))) / float64(max(len(qn), len(cn)))
			if sc := 0.72 + 0.25*ratio; sc > best {
				best = sc
			}
		}
		// Simple token Jaccard fallback.
		qt := strings.Fields(qn)
		ct := strings.Fields(cn)
		if len(qt) > 0 && len(ct) > 0 {
			setQ := map[string]bool{}
			for _, t := range qt {
				setQ[t] = true
			}
			inter := 0
			setC := map[string]bool{}
			for _, t := range ct {
				if !setC[t] {
					setC[t] = true
					if setQ[t] {
						inter++
					}
				}
			}
			union := len(setQ) + len(setC) - inter
			if union > 0 {
				if sc := float64(inter) / float64(union); sc > best {
					best = sc
				}
			}
		}
	}
	return best
}

// ParseMangaDexAggregateHighest returns the highest valid numeric chapter (ignoring "none" and > 5000).
func ParseMangaDexAggregateHighest(body []byte) (float64, bool) {
	var parsed struct {
		Volumes map[string]struct {
			Chapters map[string]struct {
				Chapter string `json:"chapter"`
			} `json:"chapters"`
		} `json:"volumes"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return 0, false
	}
	best := 0.0
	found := false
	for _, vol := range parsed.Volumes {
		for key, ch := range vol.Chapters {
			raw := strings.TrimSpace(ch.Chapter)
			if raw == "" {
				raw = strings.TrimSpace(key)
			}
			if raw == "" || strings.EqualFold(raw, "none") {
				continue
			}
			val, err := strconv.ParseFloat(raw, 64)
			if err != nil || math.IsNaN(val) || math.IsInf(val, 0) || val <= 0 || val > maxSaneChapterNumber {
				continue
			}
			if val > best {
				best = val
				found = true
			}
		}
	}
	return best, found
}

// FetchMangaDexAggregateHighest queries GET /manga/{id}/aggregate for the highest released chapter.
func (c *Client) FetchMangaDexAggregateHighest(ctx context.Context, mangaDexID string) (float64, bool, error) {
	id := strings.TrimSpace(mangaDexID)
	if id == "" {
		return 0, false, nil
	}
	u := fmt.Sprintf("%s/manga/%s/aggregate", c.mangaDexURL, url.PathEscape(id))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, false, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", mangaUpdatesUserAgent)

	resp, err := c.http.Do(req)
	if err != nil {
		return 0, false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return 0, false, &RateLimitError{Provider: "mangadex", RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return 0, false, fmt.Errorf("mangadex aggregate HTTP %d", resp.StatusCode)
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return 0, false, err
	}
	val, ok := ParseMangaDexAggregateHighest(data)
	return val, ok, nil
}

type muSeriesRecord struct {
	SeriesID      int     `json:"series_id"`
	Title         string  `json:"title"`
	Type          string  `json:"type"`
	LatestChapter float64 `json:"latest_chapter"`
	Completed     bool    `json:"completed"`
	Status        string  `json:"status"`
	Associated    []struct {
		Title string `json:"title"`
	} `json:"associated"`
	// Intentionally NO image field decoded or stored (strict 4-domain artwork policy).
}

func (c *Client) fetchMangaUpdatesByID(ctx context.Context, id int) (*ChapterResult, error) {
	u := fmt.Sprintf("%s/series/%d", c.mangaUpdatesURL, id)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", mangaUpdatesUserAgent)

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable {
		return nil, &RateLimitError{Provider: "mangaupdates", RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("mangaupdates HTTP %d", resp.StatusCode)
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return nil, err
	}
	var rec muSeriesRecord
	if err := json.Unmarshal(data, &rec); err != nil {
		return nil, err
	}
	if rec.LatestChapter <= 0 || rec.LatestChapter > maxSaneChapterNumber {
		return nil, nil
	}
	done := rec.Completed || strings.Contains(strings.ToLower(rec.Status), "complete")
	return &ChapterResult{
		LatestChapter:  rec.LatestChapter,
		Completed:      done,
		MangaUpdatesID: rec.SeriesID,
		Source:         "mangaupdates",
	}, nil
}

func (c *Client) searchMangaUpdates(ctx context.Context, title, mangaType string) (*ChapterResult, error) {
	body, _ := json.Marshal(map[string]any{
		"search":  strings.TrimSpace(title),
		"perpage": 5,
	})
	u := fmt.Sprintf("%s/series/search", c.mangaUpdatesURL)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", mangaUpdatesUserAgent)

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusServiceUnavailable {
		return nil, &RateLimitError{Provider: "mangaupdates", RetryAfter: parseRetryAfter(resp.Header.Get("Retry-After"))}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("mangaupdates search HTTP %d", resp.StatusCode)
	}
	data, err := readBodyLimited(resp)
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Results []struct {
			Record muSeriesRecord `json:"record"`
		} `json:"results"`
	}
	if err := json.Unmarshal(data, &parsed); err != nil {
		return nil, err
	}

	bestScore := 0.0
	var bestRec *muSeriesRecord
	wantType := strings.ToLower(strings.TrimSpace(mangaType))
	for i := range parsed.Results {
		rec := &parsed.Results[i].Record
		if rec.SeriesID <= 0 || rec.LatestChapter <= 0 || rec.LatestChapter > maxSaneChapterNumber {
			continue
		}
		names := []string{rec.Title}
		for _, a := range rec.Associated {
			names = append(names, a.Title)
		}
		sc := chapterTitleScore(title, names)
		if wantType != "" && strings.EqualFold(rec.Type, wantType) {
			sc += 0.05
		}
		if sc > bestScore {
			bestScore = sc
			bestRec = rec
		}
	}
	if bestRec == nil || bestScore < 0.78 {
		return nil, nil
	}
	done := bestRec.Completed || strings.Contains(strings.ToLower(bestRec.Status), "complete")
	return &ChapterResult{
		LatestChapter:  bestRec.LatestChapter,
		Completed:      done,
		MangaUpdatesID: bestRec.SeriesID,
		Source:         "mangaupdates",
	}, nil
}

// ResolveMangaLatestChapter applies AniList -> MangaUpdates v1 -> MangaDex aggregate priority.
// Strictly ignores all image URLs from MangaUpdates.
func (c *Client) ResolveMangaLatestChapter(ctx context.Context, q ResolveMangaChapterQuery) (*ChapterResult, error) {
	// Step A: Finished AniList chapter count.
	if strings.EqualFold(q.AniListStatus, "FINISHED") && q.AniListChs != nil && *q.AniListChs > 0 {
		return &ChapterResult{
			LatestChapter: float64(*q.AniListChs),
			Completed:     true,
			Source:        "anilist",
		}, nil
	}

	// Step B: MangaUpdates v1 (pinned ID fast path, else search).
	if q.MangaUpdatesID != nil && *q.MangaUpdatesID > 0 {
		if res, err := c.fetchMangaUpdatesByID(ctx, *q.MangaUpdatesID); err == nil && res != nil {
			return res, nil
		}
	} else if strings.TrimSpace(q.Title) != "" {
		res, err := c.searchMangaUpdates(ctx, q.Title, q.MangaType)
		if res != nil {
			return res, nil
		}
		if _, isRL := err.(*RateLimitError); isRL {
			return nil, err
		}
	}

	// Step C: MangaDex aggregate fallback.
	if strings.TrimSpace(q.MangaDexID) != "" {
		if highest, ok, err := c.FetchMangaDexAggregateHighest(ctx, q.MangaDexID); err == nil && ok {
			return &ChapterResult{
				LatestChapter: highest,
				Completed:     false,
				Source:        "mangadex",
			}, nil
		}
	}

	return nil, nil
}
