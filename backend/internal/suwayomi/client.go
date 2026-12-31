// Package suwayomi is a typed, read-only GraphQL client for Suwayomi-Server's
// Local Source (sourceId == "0"). Every chapter list, page list, and cover
// request enforces sourceId == "0" through a single shared guard.
package suwayomi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	// LocalSourceID is Suwayomi's built-in Local Source identifier.
	LocalSourceID = "0"

	DefaultBaseURL = "http://127.0.0.1:4567"
	maxBodyBytes   = 4 << 20 // 4 MiB response cap
	maxSourcePages = 100
	userAgent      = "HiggsWatch/2.0"
)

// ErrNotLocalSource is returned whenever a requested manga or chapter does not
// belong to Suwayomi's Local Source (sourceId == "0").
var ErrNotLocalSource = errors.New("suwayomi item is not from Local Source (sourceId != 0)")

// Config holds Suwayomi connection settings.
type Config struct {
	Enabled bool
	URL     string
}

// LocalManga represents a series from Suwayomi Local Source (sourceId == "0").
type LocalManga struct {
	ID           int    `json:"id"`
	Title        string `json:"title"`
	URL          string `json:"url"`
	SourceID     string `json:"sourceId"`
	ThumbnailURL string `json:"thumbnailUrl,omitempty"`
}

// Chapter represents one local chapter returned by Suwayomi.
type Chapter struct {
	ID            int     `json:"id"`
	Name          string  `json:"name"`
	ChapterNumber float64 `json:"chapterNumber"`
	PageCount     int     `json:"pageCount"`
	SourceOrder   int     `json:"sourceOrder"`
	URL           string  `json:"url"`
}

// ChapterPagesResult holds the validated page paths for one local chapter.
type ChapterPagesResult struct {
	ChapterID     int
	MangaID       int
	SourceID      string
	Name          string
	ChapterNumber float64
	PageCount     int
	Pages         []string
}

// TestResult describes the outcome of a Suwayomi connection test.
type TestResult struct {
	OK              bool   `json:"ok"`
	ServerName      string `json:"serverName,omitempty"`
	Version         string `json:"version,omitempty"`
	LocalSourcePath string `json:"localSourcePath,omitempty"`
	LocalSeries     int    `json:"localSeries"`
	Error           string `json:"error,omitempty"`
}

// EnsureLocalSource is the single shared guard enforcing Suwayomi Local Source only.
func EnsureLocalSource(sourceID string) error {
	if strings.TrimSpace(sourceID) != LocalSourceID {
		return fmt.Errorf("%w: got %q", ErrNotLocalSource, strings.TrimSpace(sourceID))
	}
	return nil
}

// BaseURL normalizes cfg.URL, falling back to DefaultBaseURL.
func BaseURL(cfg Config) string {
	u := strings.TrimRight(strings.TrimSpace(cfg.URL), "/")
	if u == "" {
		return DefaultBaseURL
	}
	return u
}

// Client is a bounded, stateless Suwayomi GraphQL client.
type Client struct {
	http *http.Client
}

// NewClient constructs a Client with bounded timeouts.
func NewClient() *Client {
	return &Client{
		http: &http.Client{
			Timeout: 20 * time.Second,
			Transport: &http.Transport{
				ResponseHeaderTimeout: 15 * time.Second,
				IdleConnTimeout:       60 * time.Second,
				MaxIdleConnsPerHost:   4,
			},
		},
	}
}

type graphQLRequest struct {
	Query     string `json:"query"`
	Variables any    `json:"variables,omitempty"`
}

type graphQLError struct {
	Message string `json:"message"`
}

type graphQLResponse struct {
	Data   json.RawMessage `json:"data"`
	Errors []graphQLError  `json:"errors"`
}

func (c *Client) doGraphQL(ctx context.Context, cfg Config, query string, variables any, out any) error {
	payload, err := json.Marshal(graphQLRequest{
		Query:     query,
		Variables: variables,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, BaseURL(cfg)+"/api/graphql", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", userAgent)

	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("suwayomi unreachable: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 32<<10))
		return fmt.Errorf("suwayomi HTTP %d", resp.StatusCode)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes+1))
	if err != nil {
		return fmt.Errorf("suwayomi read body: %w", err)
	}
	if len(raw) > maxBodyBytes {
		return fmt.Errorf("suwayomi response exceeded %d bytes", maxBodyBytes)
	}

	var env graphQLResponse
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("suwayomi decode response: %w", err)
	}
	if len(env.Errors) > 0 {
		return fmt.Errorf("suwayomi GraphQL error: %s", env.Errors[0].Message)
	}
	if out != nil && len(env.Data) > 0 {
		if err := json.Unmarshal(env.Data, out); err != nil {
			return fmt.Errorf("suwayomi decode data: %w", err)
		}
	}
	return nil
}

// GetManga fetches basic metadata for a manga by ID and verifies it belongs to Local Source.
func (c *Client) GetManga(ctx context.Context, cfg Config, mangaID int) (LocalManga, error) {
	if mangaID <= 0 {
		return LocalManga{}, fmt.Errorf("invalid mangaId %d", mangaID)
	}
	const q = `query($id: Int!) {
		manga(id: $id) {
			id
			title
			url
			sourceId
			thumbnailUrl
		}
	}`
	var data struct {
		Manga *LocalManga `json:"manga"`
	}
	if err := c.doGraphQL(ctx, cfg, q, map[string]int{"id": mangaID}, &data); err != nil {
		return LocalManga{}, err
	}
	if data.Manga == nil || data.Manga.ID == 0 {
		return LocalManga{}, fmt.Errorf("suwayomi manga %d not found", mangaID)
	}
	if err := EnsureLocalSource(data.Manga.SourceID); err != nil {
		return LocalManga{}, err
	}
	return *data.Manga, nil
}

// FetchLocalMangas pages through fetchSourceManga(source: "0") and returns all Local Source series.
func (c *Client) FetchLocalMangas(ctx context.Context, cfg Config) ([]LocalManga, error) {
	const q = `mutation($page: Int!) {
		fetchSourceManga(input: { source: "0", page: $page, type: POPULAR }) {
			hasNextPage
			mangas {
				id
				title
				url
				sourceId
				thumbnailUrl
			}
		}
	}`
	seen := map[int]bool{}
	var all []LocalManga
	for page := 1; page <= maxSourcePages; page++ {
		var data struct {
			FetchSourceManga struct {
				HasNextPage bool         `json:"hasNextPage"`
				Mangas      []LocalManga `json:"mangas"`
			} `json:"fetchSourceManga"`
		}
		if err := c.doGraphQL(ctx, cfg, q, map[string]int{"page": page}, &data); err != nil {
			return nil, err
		}
		batch := data.FetchSourceManga.Mangas
		if len(batch) == 0 {
			break
		}
		added := 0
		for _, m := range batch {
			if err := EnsureLocalSource(m.SourceID); err != nil {
				return nil, err
			}
			if seen[m.ID] {
				continue
			}
			seen[m.ID] = true
			all = append(all, m)
			added++
		}
		if !data.FetchSourceManga.HasNextPage || added == 0 {
			break
		}
	}
	return all, nil
}

// FetchMangaChapters verifies sourceId == "0" BEFORE refreshing chapters on disk
// via fetchMangaAndChapters, then re-verifies sourceId == "0" on the response.
func (c *Client) FetchMangaChapters(ctx context.Context, cfg Config, mangaID int) (LocalManga, []Chapter, error) {
	// Pre-check sourceId == "0" so we never invoke fetchMangaAndChapters on an online extension.
	manga, err := c.GetManga(ctx, cfg, mangaID)
	if err != nil {
		return LocalManga{}, nil, err
	}

	const q = `mutation($id: Int!) {
		fetchMangaAndChapters(input: { id: $id, fetchManga: false, fetchChapters: true }) {
			manga {
				id
				title
				url
				sourceId
				thumbnailUrl
			}
			chapters {
				id
				name
				chapterNumber
				pageCount
				sourceOrder
				url
			}
		}
	}`
	var data struct {
		FetchMangaAndChapters struct {
			Manga    LocalManga `json:"manga"`
			Chapters []Chapter  `json:"chapters"`
		} `json:"fetchMangaAndChapters"`
	}
	if err := c.doGraphQL(ctx, cfg, q, map[string]int{"id": mangaID}, &data); err != nil {
		return LocalManga{}, nil, err
	}
	if data.FetchMangaAndChapters.Manga.ID != 0 {
		if err := EnsureLocalSource(data.FetchMangaAndChapters.Manga.SourceID); err != nil {
			return LocalManga{}, nil, err
		}
		manga = data.FetchMangaAndChapters.Manga
	}
	return manga, data.FetchMangaAndChapters.Chapters, nil
}

// FetchChapterPages verifies the chapter's manga has sourceId == "0" BEFORE calling
// fetchChapterPages, then re-verifies sourceId == "0" on the response.
func (c *Client) FetchChapterPages(ctx context.Context, cfg Config, chapterID int) (ChapterPagesResult, error) {
	if chapterID <= 0 {
		return ChapterPagesResult{}, fmt.Errorf("invalid chapterId %d", chapterID)
	}
	const preQ = `query($id: Int!) {
		chapter(id: $id) {
			id
			manga {
				id
				sourceId
			}
		}
	}`
	var pre struct {
		Chapter *struct {
			ID    int `json:"id"`
			Manga struct {
				ID       int    `json:"id"`
				SourceID string `json:"sourceId"`
			} `json:"manga"`
		} `json:"chapter"`
	}
	if err := c.doGraphQL(ctx, cfg, preQ, map[string]int{"id": chapterID}, &pre); err != nil {
		return ChapterPagesResult{}, err
	}
	if pre.Chapter == nil || pre.Chapter.ID == 0 {
		return ChapterPagesResult{}, fmt.Errorf("suwayomi chapter %d not found", chapterID)
	}
	if err := EnsureLocalSource(pre.Chapter.Manga.SourceID); err != nil {
		return ChapterPagesResult{}, err
	}

	const q = `mutation($cid: Int!) {
		fetchChapterPages(input: { chapterId: $cid }) {
			chapter {
				id
				name
				chapterNumber
				pageCount
				manga {
					id
					sourceId
				}
			}
			pages
		}
	}`
	var data struct {
		FetchChapterPages struct {
			Chapter struct {
				ID            int     `json:"id"`
				Name          string  `json:"name"`
				ChapterNumber float64 `json:"chapterNumber"`
				PageCount     int     `json:"pageCount"`
				Manga         struct {
					ID       int    `json:"id"`
					SourceID string `json:"sourceId"`
				} `json:"manga"`
			} `json:"chapter"`
			Pages []string `json:"pages"`
		} `json:"fetchChapterPages"`
	}
	if err := c.doGraphQL(ctx, cfg, q, map[string]int{"cid": chapterID}, &data); err != nil {
		return ChapterPagesResult{}, err
	}
	ch := data.FetchChapterPages.Chapter
	if err := EnsureLocalSource(ch.Manga.SourceID); err != nil {
		return ChapterPagesResult{}, err
	}
	return ChapterPagesResult{
		ChapterID:     ch.ID,
		MangaID:       ch.Manga.ID,
		SourceID:      ch.Manga.SourceID,
		Name:          ch.Name,
		ChapterNumber: ch.ChapterNumber,
		PageCount:     len(data.FetchChapterPages.Pages),
		Pages:         data.FetchChapterPages.Pages,
	}, nil
}

// TestConnection verifies Suwayomi reachability and counts Local Source series.
func (c *Client) TestConnection(ctx context.Context, cfg Config) TestResult {
	const q = `query {
		aboutServer { name version }
		settings { localSourcePath }
	}`
	var data struct {
		AboutServer struct {
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"aboutServer"`
		Settings struct {
			LocalSourcePath string `json:"localSourcePath"`
		} `json:"settings"`
	}
	if err := c.doGraphQL(ctx, cfg, q, nil, &data); err != nil {
		return TestResult{OK: false, Error: err.Error()}
	}
	mangas, err := c.FetchLocalMangas(ctx, cfg)
	if err != nil {
		return TestResult{
			OK:              false,
			ServerName:      data.AboutServer.Name,
			Version:         data.AboutServer.Version,
			LocalSourcePath: data.Settings.LocalSourcePath,
			Error:           err.Error(),
		}
	}
	return TestResult{
		OK:              true,
		ServerName:      data.AboutServer.Name,
		Version:         data.AboutServer.Version,
		LocalSourcePath: data.Settings.LocalSourcePath,
		LocalSeries:     len(mangas),
	}
}
