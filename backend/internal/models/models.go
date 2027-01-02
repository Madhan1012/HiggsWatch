package models

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const StateVersion = 3

// MainCategory matches frontend MainCategory.
type MainCategory string

const (
	CategoryAnime MainCategory = "anime"
	CategoryManga MainCategory = "manga"
	CategoryMovie MainCategory = "movie"
)

var ValidCategories = map[MainCategory]bool{
	CategoryAnime: true,
	CategoryManga: true,
	CategoryMovie: true,
}

var AllCategories = []MainCategory{
	CategoryAnime,
	CategoryManga,
	CategoryMovie,
}

var ValidRatings = map[string]bool{
	"Unrated":   true,
	"Slop":      true,
	"Good Slop": true,
	"Decent":    true,
	"Good":      true,
	"Nice":      true,
	"Best":      true,
	"Goated":    true,
	"Cinema":    true,
}

var ValidIcons = map[string]bool{
	"play":     true,
	"bookmark": true,
	"clock":    true,
	"pause":    true,
	"repeat":   true,
	"check":    true,
	"xcircle":  true,
	"flame":    true,
	"sparkles": true,
	"star":     true,
	"heart":    true,
	"book":     true,
	"film":     true,
	"tv":       true,
	"layers":   true,
	"archive":  true,
	"flag":     true,
	"zap":      true,
}

var ValidSwatches = map[string]bool{
	"white":  true,
	"blue":   true,
	"green":  true,
	"orange": true,
	"red":    true,
	"purple": true,
	"pink":   true,
	"teal":   true,
	"indigo": true,
	"gray":   true,
}

var ValidQuickSlots = map[string]bool{
	"to_watch": true,
	"watching": true,
	"rewatch":  true,
}

// CategorySection matches frontend CategorySection JSON shape.
type CategorySection struct {
	ID              string       `json:"id"`
	Category        MainCategory `json:"category"`
	Name            string       `json:"name"`
	Icon            string       `json:"icon"`
	Color           string       `json:"color"`
	Order           int          `json:"order"`
	IsRewatchColumn bool         `json:"isRewatchColumn,omitempty"`
	QuickSlot       string       `json:"quickSlot,omitempty"`
}

// SubcategoryRecord represents a row in the subcategories table (used by API CRUD).
type SubcategoryRecord struct {
	ID       string       `json:"id"`
	Category MainCategory `json:"category"`
	Name     string       `json:"name"`
	Order    int          `json:"order"`
}

// PartEpisode is one cached episode -> source ID mapping for a part.
// Populated only when episode rows exist, keeping bootstrap payloads lean.
type PartEpisode struct {
	EpisodeNum        int    `json:"episodeNum"`
	Title             string `json:"title,omitempty"`
	YouTubeVideoID    string `json:"youtubeVideoId,omitempty"`
	JellyfinEpisodeID string `json:"jellyfinEpisodeId,omitempty"`
	DurationSec       *int   `json:"durationSec,omitempty"`
}

// PartSuwayomiLink links a manga part to a Suwayomi Local Source manga.
type PartSuwayomiLink struct {
	MangaID  int    `json:"mangaId"`
	MangaURL string `json:"mangaUrl"`
}

// PartChapter is one cached Suwayomi Local Source chapter mapped to a manga part.
type PartChapter struct {
	ChapterID  int     `json:"chapterId"`
	ChapterNum float64 `json:"chapterNum"`
	Title      string  `json:"title"`
	PageCount  int     `json:"pageCount"`
	ChapterURL string  `json:"chapterUrl,omitempty"`
}

// MediaPart matches frontend MediaPart JSON shape.
type MediaPart struct {
	ID                  string            `json:"id"`
	Label               string            `json:"label"`
	Current             float64           `json:"current"`
	Total               *int              `json:"total"`
	StreamURL           string            `json:"streamUrl,omitempty"`
	Order               int               `json:"order"`
	YouTubePlaylistID   string            `json:"youtubePlaylistId,omitempty"`
	YouTubeChannel      string            `json:"youtubeChannel,omitempty"`
	YouTubeSourceLocked bool              `json:"youtubeSourceLocked,omitempty"`
	JellyfinSeasonID    string            `json:"jellyfinSeasonId,omitempty"`
	Episodes            []PartEpisode     `json:"episodes,omitempty"`
	SuwayomiLink        *PartSuwayomiLink `json:"suwayomiLink,omitempty"`
}

// MediaEntry matches frontend MediaEntry JSON shape.
type MediaEntry struct {
	ID                 string       `json:"id"`
	Title              string       `json:"title"`
	Category           MainCategory `json:"category"`
	Subcategory        string       `json:"subcategory"`
	SectionID          string       `json:"sectionId"`
	IsHome             bool         `json:"isHome"`
	IsBanner           bool         `json:"isBanner"`
	IsRewatch          bool         `json:"isRewatch"`
	Labels             []string     `json:"labels"`
	Rating             string       `json:"rating"`
	CoverURL           string       `json:"coverUrl,omitempty"`
	BannerURL          string       `json:"bannerUrl,omitempty"`
	CoverSource        string       `json:"coverSource,omitempty"`
	BannerSource       string       `json:"bannerSource,omitempty"`
	ArtworkFlags       []string     `json:"artworkFlags,omitempty"`
	LastScannedAt      string       `json:"lastScannedAt,omitempty"`
	Position           int          `json:"position"`
	AniListID          *int         `json:"anilistId,omitempty"`
	MangaDexID         string       `json:"mangadexId,omitempty"`
	TMDBID             *int         `json:"tmdbId,omitempty"`
	NextAiringEp       *int         `json:"nextAiringEp,omitempty"`
	NextAiringAt       *int64       `json:"nextAiringAt,omitempty"`
	LatestChapter      *float64     `json:"latestChapter,omitempty"`
	MangaUpdatesID     *int         `json:"mangaupdatesId,omitempty"`
	ChapterCountSource string       `json:"chapterCountSource,omitempty"`
	FallbackCoverURL   string       `json:"fallbackCoverUrl,omitempty"`
	StreamURL          string       `json:"streamUrl,omitempty"`
	JellyfinItemID     string       `json:"jellyfinItemId,omitempty"`
	YouTubeVideoID     string       `json:"youtubeVideoId,omitempty"`
	AltTitles          []string     `json:"altTitles,omitempty"`
	Synopsis           string       `json:"synopsis,omitempty"`
	ReleaseYear        *int         `json:"releaseYear,omitempty"`
	Notes              string       `json:"notes,omitempty"`
	Parts              []MediaPart  `json:"parts"`
	RelatedIDs         []string     `json:"relatedIds"`
	CreatedAt          string       `json:"createdAt"`
	UpdatedAt          string       `json:"updatedAt"`
}

// Preferences matches the synced client preferences stored in SQLite.
type Preferences struct {
	Theme                         string `json:"theme"`
	DefaultHomeQuickSlot          string `json:"defaultHomeQuickSlot"`
	DefaultCategoryFilterRailOpen bool   `json:"defaultCategoryFilterRailOpen"`
	SidebarCollapsed              bool   `json:"sidebarCollapsed"`
	LastExportedAt                string `json:"lastExportedAt,omitempty"`
	HomeLayoutJSON                string `json:"homeLayoutJson,omitempty"`
	MusicEnabled                  bool   `json:"musicEnabled"`
	MusicJellyfinEnabled          bool   `json:"musicJellyfinEnabled"`
	MusicLocalEnabled             bool   `json:"musicLocalEnabled"`
	MusicLocalDir                 string  `json:"musicLocalDir,omitempty"`
	MusicDefaultBitrate           int     `json:"musicDefaultBitrate"`
	MangaCacheDir                 string  `json:"mangaCacheDir,omitempty"`
	MangaCacheMaxGB               float64 `json:"mangaCacheMaxGb"`
	PlaybackAutoplayNext          bool    `json:"playbackAutoplayNext"`
	PlaybackAudioLang             string  `json:"playbackAudioLang,omitempty"`
	PlaybackSubtitleLang          string  `json:"playbackSubtitleLang,omitempty"`
	PlaybackQuality               string  `json:"playbackQuality,omitempty"`
}

// BootstrapPayload is returned by GET /api/v1/bootstrap.
type BootstrapPayload struct {
	Version       int                       `json:"version"`
	Entries       []MediaEntry              `json:"entries"`
	Sections      []CategorySection         `json:"sections"`
	Subcategories map[MainCategory][]string `json:"subcategories"`
	Preferences   Preferences               `json:"preferences"`
}

// ExportPayload is returned by GET /api/v1/export and accepted by POST /api/v1/import.
type ExportPayload struct {
	Version       int                       `json:"version"`
	ExportedAt    string                    `json:"exportedAt"`
	Entries       []MediaEntry              `json:"entries"`
	Sections      []CategorySection         `json:"sections"`
	Subcategories map[MainCategory][]string `json:"subcategories"`
	Preferences   *Preferences              `json:"preferences,omitempty"`
}

// GenerateID creates a prefixed random identifier.
func GenerateID(prefix string) string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return fmt.Sprintf("%s_%s_%s", prefix, fmt.Sprintf("%x", time.Now().UnixMilli()), hex.EncodeToString(b))
}

// NowISO returns the current UTC timestamp in RFC3339 format.
func NowISO() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}

// ValidArtworkSources lists permitted provenance tags.
var ValidArtworkSources = map[string]bool{
	"":         true,
	"anilist":  true,
	"mangadex": true,
	"tmdb":     true,
	"fanart":   true,
	"manual":   true,
}

// ComputeArtworkFlags returns canonical missing artwork flags for a media item.
func ComputeArtworkFlags(coverURL, bannerURL string) []string {
	flags := []string{}
	if strings.TrimSpace(coverURL) == "" {
		flags = append(flags, "missing_official_cover")
	}
	if strings.TrimSpace(bannerURL) == "" {
		flags = append(flags, "missing_official_banner")
	}
	return flags
}

// ValidateOptionalURL verifies an optional URL is empty or uses http/https scheme.
func ValidateOptionalURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid URL: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("URL must use http:// or https:// scheme with a valid host")
	}
	return u.String(), nil
}

// ValidateYouTubeVideoID checks an optional 11-char YouTube video ID.
func ValidateYouTubeVideoID(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return "", nil
	}
	if len(v) != 11 {
		return "", fmt.Errorf("invalid YouTube video ID %q", v)
	}
	for _, r := range v {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return "", fmt.Errorf("invalid YouTube video ID %q", v)
		}
	}
	return v, nil
}

// ValidateYouTubePlaylistID checks an optional playlist ID (12-64 chars).
func ValidateYouTubePlaylistID(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return "", nil
	}
	if len(v) < 12 || len(v) > 64 {
		return "", fmt.Errorf("invalid YouTube playlist ID %q", v)
	}
	for _, r := range v {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return "", fmt.Errorf("invalid YouTube playlist ID %q", v)
		}
	}
	return v, nil
}

// ValidateJellyfinID checks an optional Jellyfin item/season/episode ID.
func ValidateJellyfinID(raw string) (string, error) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return "", nil
	}
	if len(v) > 64 {
		return "", fmt.Errorf("invalid Jellyfin ID %q", v)
	}
	for _, r := range v {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return "", fmt.Errorf("invalid Jellyfin ID %q", v)
		}
	}
	return v, nil
}

// thumbnailHosts are YouTube/Jellyfin image hosts that must never be stored
// as cover/banner artwork (the official artwork pipeline only ever emits the
// strict 4-domain CDN allow-list; manual pastes of video thumbnails are rejected).
var thumbnailHosts = map[string]bool{
	"i.ytimg.com":     true,
	"img.youtube.com": true,
	"yt3.ggpht.com":   true,
	"yt4.ggpht.com":   true,
}

// ValidateCoverURL validates an optional artwork URL and additionally rejects
// known video-thumbnail hosts (YouTube/Jellyfin thumbnails are never artwork).
func ValidateCoverURL(raw string) (string, error) {
	v, err := ValidateOptionalURL(raw)
	if err != nil || v == "" {
		return v, err
	}
	u, err := url.Parse(v)
	if err != nil {
		return "", err
	}
	host := strings.ToLower(u.Hostname())
	if thumbnailHosts[host] || strings.HasSuffix(host, ".ytimg.com") || strings.HasSuffix(host, ".ggpht.com") {
		return "", fmt.Errorf("video thumbnail URLs cannot be used as cover/banner artwork")
	}
	return v, nil
}
