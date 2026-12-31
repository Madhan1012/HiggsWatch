package jellyfin

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// MediaStream describes an audio or subtitle track returned by PlaybackInfo.
type MediaStream struct {
	Index        int    `json:"index"`
	Type         string `json:"type"`
	Language     string `json:"language,omitempty"`
	DisplayTitle string `json:"displayTitle,omitempty"`
	Codec        string `json:"codec,omitempty"`
	Channels     int    `json:"channels,omitempty"`
	IsDefault    bool   `json:"isDefault,omitempty"`
	IsExternal   bool   `json:"isExternal,omitempty"`
}

// PlaybackInfo is the lean server-side summary for a Jellyfin video item.
type PlaybackInfo struct {
	ItemID         string        `json:"itemId"`
	MediaSourceID  string        `json:"mediaSourceId"`
	DurationSec    int           `json:"durationSec,omitempty"`
	Container      string        `json:"container,omitempty"`
	VideoWidth     int           `json:"videoWidth,omitempty"`
	VideoHeight    int           `json:"videoHeight,omitempty"`
	VideoCodec     string        `json:"videoCodec,omitempty"`
	VideoBitrate   int           `json:"videoBitrate,omitempty"`
	AudioTracks    []MediaStream `json:"audioTracks"`
	SubtitleTracks []MediaStream `json:"subtitleTracks"`
}

// MusicPlaylist is a read-only Jellyfin Music Playlist summary.
type MusicPlaylist struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	TrackCount  int    `json:"trackCount"`
	DurationSec int    `json:"durationSec,omitempty"`
	HasArtwork  bool   `json:"hasArtwork"`
	Overview    string `json:"overview,omitempty"`
}

// MusicAlbum is a read-only Jellyfin Music Album summary.
type MusicAlbum struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Artist      string `json:"artist,omitempty"`
	Year        *int   `json:"year,omitempty"`
	TrackCount  int    `json:"trackCount"`
	DurationSec int    `json:"durationSec,omitempty"`
	HasArtwork  bool   `json:"hasArtwork"`
}

// MusicArtist is a read-only Jellyfin Music Artist summary.
type MusicArtist struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	AlbumCount int    `json:"albumCount,omitempty"`
	TrackCount int    `json:"trackCount,omitempty"`
	HasArtwork bool   `json:"hasArtwork"`
}

// MusicTrack is a read-only Jellyfin Audio item.
type MusicTrack struct {
	ID            string `json:"id"`
	Title         string `json:"title"`
	Artist        string `json:"artist,omitempty"`
	Album         string `json:"album,omitempty"`
	AlbumID       string `json:"albumId,omitempty"`
	TrackNumber   int    `json:"trackNumber,omitempty"`
	DurationSec   int    `json:"durationSec,omitempty"`
	HasArtwork    bool   `json:"hasArtwork"`
	HasOwnArtwork bool   `json:"hasOwnArtwork,omitempty"`
}

// ResolveUserID returns cfg.UserID if set, else queries GET /Users and returns the first user's ID.
func (c *Client) ResolveUserID(ctx context.Context, cfg Config) (string, error) {
	if strings.TrimSpace(cfg.UserID) != "" {
		return strings.TrimSpace(cfg.UserID), nil
	}
	var users []struct {
		ID string `json:"Id"`
	}
	if err := c.get(ctx, cfg, "/Users", &users, true); err != nil {
		return "", err
	}
	if len(users) == 0 || strings.TrimSpace(users[0].ID) == "" {
		return "", fmt.Errorf("no Jellyfin users found")
	}
	return strings.TrimSpace(users[0].ID), nil
}

// GetPlaybackInfo fetches MediaSourceId, audio tracks, and subtitle tracks for a video item.
func (c *Client) GetPlaybackInfo(ctx context.Context, cfg Config, itemID string) (PlaybackInfo, error) {
	uid, _ := c.ResolveUserID(ctx, cfg)
	path := "/Items/" + url.PathEscape(itemID) + "/PlaybackInfo"
	if uid != "" {
		path += "?UserId=" + url.QueryEscape(uid)
	}
	var raw struct {
		MediaSources []struct {
			ID           string `json:"Id"`
			Container    string `json:"Container"`
			RunTimeTicks *int64 `json:"RunTimeTicks"`
			MediaStreams []struct {
				Index        int    `json:"Index"`
				Type         string `json:"Type"`
				Language     string `json:"Language"`
				DisplayTitle string `json:"DisplayTitle"`
				Title        string `json:"Title"`
				Codec        string `json:"Codec"`
				Channels     int    `json:"Channels"`
				Width        int    `json:"Width"`
				Height       int    `json:"Height"`
				BitRate      int    `json:"BitRate"`
				IsDefault    bool   `json:"IsDefault"`
				IsExternal   bool   `json:"IsExternal"`
			} `json:"MediaStreams"`
		} `json:"MediaSources"`
	}
	if err := c.get(ctx, cfg, path, &raw, true); err != nil {
		return PlaybackInfo{}, err
	}
	info := PlaybackInfo{
		ItemID:         itemID,
		MediaSourceID:  itemID,
		AudioTracks:    []MediaStream{},
		SubtitleTracks: []MediaStream{},
	}
	if len(raw.MediaSources) == 0 {
		return info, nil
	}
	src := raw.MediaSources[0]
	if strings.TrimSpace(src.ID) != "" {
		info.MediaSourceID = strings.TrimSpace(src.ID)
	}
	info.Container = src.Container
	if src.RunTimeTicks != nil && *src.RunTimeTicks > 0 {
		info.DurationSec = int(*src.RunTimeTicks / 10_000_000)
	}
	for _, st := range src.MediaStreams {
		title := strings.TrimSpace(st.DisplayTitle)
		if title == "" {
			title = strings.TrimSpace(st.Title)
		}
		if title == "" {
			title = strings.ToUpper(strings.TrimSpace(st.Language))
		}
		if title == "" {
			title = fmt.Sprintf("Track %d", st.Index)
		}
		ms := MediaStream{
			Index:        st.Index,
			Type:         st.Type,
			Language:     st.Language,
			DisplayTitle: title,
			Codec:        st.Codec,
			Channels:     st.Channels,
			IsDefault:    st.IsDefault,
			IsExternal:   st.IsExternal,
		}
		switch strings.ToLower(st.Type) {
		case "video":
			if info.VideoWidth == 0 && st.Width > 0 {
				info.VideoWidth = st.Width
			}
			if info.VideoHeight == 0 && st.Height > 0 {
				info.VideoHeight = st.Height
			}
			if info.VideoCodec == "" && strings.TrimSpace(st.Codec) != "" {
				info.VideoCodec = strings.TrimSpace(st.Codec)
			}
			if info.VideoBitrate == 0 && st.BitRate > 0 {
				info.VideoBitrate = st.BitRate
			}
		case "audio":
			info.AudioTracks = append(info.AudioTracks, ms)
		case "subtitle":
			info.SubtitleTracks = append(info.SubtitleTracks, ms)
		}
	}
	return info, nil
}

type musicItemRaw struct {
	ID           string            `json:"Id"`
	Name         string            `json:"Name"`
	Type         string            `json:"Type"`
	MediaType    string            `json:"MediaType"`
	Overview     string            `json:"Overview"`
	Album        string            `json:"Album"`
	AlbumID      string            `json:"AlbumId"`
	AlbumArtist  string            `json:"AlbumArtist"`
	Artists      []string          `json:"Artists"`
	ChildCount   int               `json:"ChildCount"`
	IndexNumber  *int              `json:"IndexNumber"`
	ProductionYr *int              `json:"ProductionYear"`
	RunTimeTicks *int64            `json:"RunTimeTicks"`
	ImageTags    map[string]string `json:"ImageTags"`
	AlbumPrimary string            `json:"AlbumPrimaryImageTag"`
	ItemCounts   *struct {
		SongCount  int `json:"SongCount"`
		AlbumCount int `json:"AlbumCount"`
	} `json:"ItemCounts"`
}

type musicItemsResp struct {
	Items []musicItemRaw `json:"Items"`
	Total int            `json:"TotalRecordCount"`
}

func ticksToSec(t *int64) int {
	if t == nil || *t <= 0 {
		return 0
	}
	return int(*t / 10_000_000)
}

func firstArtist(artists []string, albumArtist string) string {
	if len(artists) > 0 && strings.TrimSpace(artists[0]) != "" {
		return strings.Join(artists, ", ")
	}
	return strings.TrimSpace(albumArtist)
}

func hasOwnPrimaryArt(it musicItemRaw) bool {
	return len(it.ImageTags) > 0 && strings.TrimSpace(it.ImageTags["Primary"]) != ""
}

func hasPrimaryArt(it musicItemRaw) bool {
	return hasOwnPrimaryArt(it) || strings.TrimSpace(it.AlbumPrimary) != ""
}

func (c *Client) userItemsPrefix(ctx context.Context, cfg Config) (string, string) {
	uid, _ := c.ResolveUserID(ctx, cfg)
	if uid != "" {
		return "/Users/" + url.PathEscape(uid) + "/Items", uid
	}
	return "/Items", ""
}

// ListMusicPlaylists returns audio/music playlists from Jellyfin.
func (c *Client) ListMusicPlaylists(ctx context.Context, cfg Config) ([]MusicPlaylist, error) {
	prefix, _ := c.userItemsPrefix(ctx, cfg)
	path := prefix + "?IncludeItemTypes=Playlist&Recursive=true&SortBy=SortName&Fields=ItemCounts,ChildCount,Genres,Overview,PrimaryImageAspectRatio&Limit=200"
	var resp musicItemsResp
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, err
	}
	out := make([]MusicPlaylist, 0, len(resp.Items))
	for _, it := range resp.Items {
		// Exclude explicitly video playlists; keep Audio or generic playlists.
		if strings.EqualFold(it.MediaType, "Video") {
			continue
		}
		count := it.ChildCount
		if count == 0 && it.ItemCounts != nil {
			count = it.ItemCounts.SongCount
		}
		out = append(out, MusicPlaylist{
			ID:          it.ID,
			Name:        it.Name,
			TrackCount:  count,
			DurationSec: ticksToSec(it.RunTimeTicks),
			HasArtwork:  hasPrimaryArt(it),
			Overview:    strings.TrimSpace(it.Overview),
		})
	}
	return out, nil
}

// GetPlaylistTracks returns ordered audio tracks in a Jellyfin playlist.
func (c *Client) GetPlaylistTracks(ctx context.Context, cfg Config, playlistID string) ([]MusicTrack, error) {
	_, uid := c.userItemsPrefix(ctx, cfg)
	path := "/Playlists/" + url.PathEscape(playlistID) + "/Items?Fields=Artists,Album,AlbumId,RunTimeTicks,IndexNumber&Limit=500"
	if uid != "" {
		path += "&UserId=" + url.QueryEscape(uid)
	}
	var resp musicItemsResp
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, err
	}
	return mapMusicTracks(resp.Items), nil
}

// ListMusicAlbums returns paginated music albums.
func (c *Client) ListMusicAlbums(ctx context.Context, cfg Config, q string, limit, offset int) ([]MusicAlbum, int, error) {
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	if offset < 0 {
		offset = 0
	}
	prefix, _ := c.userItemsPrefix(ctx, cfg)
	path := prefix + "?IncludeItemTypes=MusicAlbum&Recursive=true&SortBy=SortName&Fields=Artists,AlbumArtist,ProductionYear,ChildCount,RunTimeTicks&Limit=" +
		strconv.Itoa(limit) + "&StartIndex=" + strconv.Itoa(offset)
	if strings.TrimSpace(q) != "" {
		path += "&SearchTerm=" + url.QueryEscape(strings.TrimSpace(q))
	}
	var resp musicItemsResp
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, 0, err
	}
	out := make([]MusicAlbum, 0, len(resp.Items))
	for _, it := range resp.Items {
		out = append(out, MusicAlbum{
			ID:          it.ID,
			Name:        it.Name,
			Artist:      firstArtist(it.Artists, it.AlbumArtist),
			Year:        it.ProductionYr,
			TrackCount:  it.ChildCount,
			DurationSec: ticksToSec(it.RunTimeTicks),
			HasArtwork:  hasPrimaryArt(it),
		})
	}
	return out, resp.Total, nil
}

// GetAlbumTracks returns ordered audio tracks in a Jellyfin album.
func (c *Client) GetAlbumTracks(ctx context.Context, cfg Config, albumID string) ([]MusicTrack, error) {
	prefix, _ := c.userItemsPrefix(ctx, cfg)
	path := prefix + "?ParentId=" + url.QueryEscape(albumID) + "&IncludeItemTypes=Audio&SortBy=ParentIndexNumber,IndexNumber,SortName&Fields=Artists,Album,AlbumId,RunTimeTicks,IndexNumber&Limit=500"
	var resp musicItemsResp
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, err
	}
	return mapMusicTracks(resp.Items), nil
}

// ListMusicArtists returns paginated music artists.
func (c *Client) ListMusicArtists(ctx context.Context, cfg Config, q string, limit, offset int) ([]MusicArtist, int, error) {
	if limit <= 0 || limit > 200 {
		limit = 60
	}
	if offset < 0 {
		offset = 0
	}
	_, uid := c.userItemsPrefix(ctx, cfg)
	path := "/Artists/AlbumArtists?SortBy=SortName&Fields=ItemCounts,ChildCount&Limit=" +
		strconv.Itoa(limit) + "&StartIndex=" + strconv.Itoa(offset)
	if uid != "" {
		path += "&UserId=" + url.QueryEscape(uid)
	}
	if strings.TrimSpace(q) != "" {
		path += "&SearchTerm=" + url.QueryEscape(strings.TrimSpace(q))
	}
	var resp musicItemsResp
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, 0, err
	}
	out := make([]MusicArtist, 0, len(resp.Items))
	for _, it := range resp.Items {
		albums, songs := 0, 0
		if it.ItemCounts != nil {
			albums = it.ItemCounts.AlbumCount
			songs = it.ItemCounts.SongCount
		}
		out = append(out, MusicArtist{
			ID:         it.ID,
			Name:       it.Name,
			AlbumCount: albums,
			TrackCount: songs,
			HasArtwork: hasPrimaryArt(it),
		})
	}
	return out, resp.Total, nil
}

// GetArtistTracks returns audio tracks by a Jellyfin artist.
func (c *Client) GetArtistTracks(ctx context.Context, cfg Config, artistID string) ([]MusicTrack, error) {
	prefix, _ := c.userItemsPrefix(ctx, cfg)
	path := prefix + "?ArtistIds=" + url.QueryEscape(artistID) + "&IncludeItemTypes=Audio&Recursive=true&SortBy=Album,ParentIndexNumber,IndexNumber,SortName&Fields=Artists,Album,AlbumId,RunTimeTicks,IndexNumber&Limit=500"
	var resp musicItemsResp
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, err
	}
	return mapMusicTracks(resp.Items), nil
}

// ListMusicTracks returns paginated audio tracks (with optional search).
func (c *Client) ListMusicTracks(ctx context.Context, cfg Config, q string, limit, offset int) ([]MusicTrack, int, error) {
	if limit <= 0 || limit > 200 {
		limit = 80
	}
	if offset < 0 {
		offset = 0
	}
	prefix, _ := c.userItemsPrefix(ctx, cfg)
	path := prefix + "?IncludeItemTypes=Audio&Recursive=true&SortBy=SortName&Fields=Artists,Album,AlbumId,RunTimeTicks,IndexNumber&Limit=" +
		strconv.Itoa(limit) + "&StartIndex=" + strconv.Itoa(offset)
	if strings.TrimSpace(q) != "" {
		path += "&SearchTerm=" + url.QueryEscape(strings.TrimSpace(q))
	}
	var resp musicItemsResp
	if err := c.get(ctx, cfg, path, &resp, true); err != nil {
		return nil, 0, err
	}
	return mapMusicTracks(resp.Items), resp.Total, nil
}

// ListAllMusicTracks paginates ListMusicTracks in chunks of 200 (up to maxItems)
// so callers merging/deduplicating across sources never miss tracks past page 1.
func (c *Client) ListAllMusicTracks(ctx context.Context, cfg Config, q string, maxItems int) ([]MusicTrack, error) {
	if maxItems <= 0 {
		maxItems = 5000
	}
	const pageSize = 200
	var all []MusicTrack
	for offset := 0; offset < maxItems; offset += pageSize {
		batch, total, err := c.ListMusicTracks(ctx, cfg, q, pageSize, offset)
		if err != nil {
			if len(all) > 0 {
				return all, nil
			}
			return nil, err
		}
		all = append(all, batch...)
		if len(batch) < pageSize || (total > 0 && len(all) >= total) {
			break
		}
	}
	return all, nil
}

func mapMusicTracks(items []musicItemRaw) []MusicTrack {
	out := make([]MusicTrack, 0, len(items))
	for _, it := range items {
		if strings.EqualFold(it.MediaType, "Video") || strings.EqualFold(it.Type, "Video") {
			continue
		}
		num := 0
		if it.IndexNumber != nil {
			num = *it.IndexNumber
		}
		ownArt := hasOwnPrimaryArt(it)
		out = append(out, MusicTrack{
			ID:            it.ID,
			Title:         it.Name,
			Artist:        firstArtist(it.Artists, it.AlbumArtist),
			Album:         it.Album,
			AlbumID:       it.AlbumID,
			TrackNumber:   num,
			DurationSec:   ticksToSec(it.RunTimeTicks),
			HasArtwork:    ownArt || strings.TrimSpace(it.AlbumPrimary) != "",
			HasOwnArtwork: ownArt,
		})
	}
	return out
}
