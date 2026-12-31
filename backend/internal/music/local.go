// Package music provides a lightweight read-only local audio folder scanner
// and path-safe file resolver for Go stdlib http.ServeContent streaming.
package music

import (
	"encoding/base64"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

var (
	ErrInvalidTrackID = errors.New("invalid local track id")
	ErrOutsideRoot    = errors.New("path escapes configured music root")
	ErrNotFound       = errors.New("local music item not found")
)

var allowedAudioExts = map[string]bool{
	".mp3":  true,
	".m4a":  true,
	".opus": true,
	".flac": true,
	".ogg":  true,
	".wav":  true,
}

var leadingTrackNumRe = regexp.MustCompile(`^\s*\d{1,3}\s*[-._)\]]+\s*`)

// LocalPlaylist represents a directory of audio files inside the configured root.
type LocalPlaylist struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	TrackCount int    `json:"trackCount"`
	RelDir     string `json:"-"`
}

// LocalTrack represents a single audio file inside the configured root.
type LocalTrack struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Artist      string `json:"artist,omitempty"`
	Album       string `json:"album,omitempty"`
	TrackNumber int    `json:"trackNumber,omitempty"`
	DurationSec int    `json:"durationSec,omitempty"`
	RelPath     string `json:"-"`
}

func encodeRel(rel string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(filepath.ToSlash(rel)))
}

func decodeRel(id string) (string, error) {
	if id == "" || len(id) > 1024 {
		return "", ErrInvalidTrackID
	}
	raw, err := base64.RawURLEncoding.DecodeString(id)
	if err != nil {
		return "", ErrInvalidTrackID
	}
	s := string(raw)
	if s == "" || strings.Contains(s, "\x00") || strings.Contains(s, "\\") {
		return "", ErrInvalidTrackID
	}
	for _, seg := range strings.Split(s, "/") {
		if seg == ".." {
			return "", ErrOutsideRoot
		}
	}
	return s, nil
}

func cleanTrackTitle(filename string) string {
	base := strings.TrimSuffix(filename, filepath.Ext(filename))
	cleaned := strings.TrimSpace(leadingTrackNumRe.ReplaceAllString(base, ""))
	if cleaned == "" {
		return base
	}
	return cleaned
}

func isAudioFile(name string) bool {
	return allowedAudioExts[strings.ToLower(filepath.Ext(name))]
}

func resolveRoot(rootDir string) (string, error) {
	trimmed := strings.TrimSpace(rootDir)
	if trimmed == "" {
		return "", ErrNotFound
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", err
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(real)
	if err != nil || !info.IsDir() {
		return "", ErrNotFound
	}
	return real, nil
}

// ScanLocalFolder walks rootDir read-only and returns folder-based playlists and tracks.
func ScanLocalFolder(rootDir string) ([]LocalPlaylist, []LocalTrack, error) {
	root, err := resolveRoot(rootDir)
	if err != nil {
		return nil, nil, err
	}

	byDir := map[string][]LocalTrack{}
	var allTracks []LocalTrack
	const maxTracks = 5000

	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return nil // skip unreadable subdirectories gracefully
		}
		if d.IsDir() {
			if strings.HasPrefix(d.Name(), ".") && p != root {
				return filepath.SkipDir
			}
			return nil
		}
		if len(allTracks) >= maxTracks {
			return filepath.SkipAll
		}
		if !isAudioFile(d.Name()) {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		dir := filepath.ToSlash(filepath.Dir(rel))
		if dir == "." {
			dir = ""
		}
		album := filepath.Base(root)
		if dir != "" {
			album = filepath.Base(dir)
		}
		title := cleanTrackTitle(d.Name())
		artist := "Local Folder"
		meta := ReadAudioMetadata(p)
		if meta.Title != "" {
			title = meta.Title
		}
		if meta.Artist != "" {
			artist = meta.Artist
		}
		if meta.Album != "" {
			album = meta.Album
		}
		tr := LocalTrack{
			ID:          encodeRel(relSlash),
			Title:       title,
			Artist:      artist,
			Album:       album,
			DurationSec: meta.DurationSec,
			RelPath:     relSlash,
		}
		byDir[dir] = append(byDir[dir], tr)
		allTracks = append(allTracks, tr)
		return nil
	})
	if err != nil {
		return nil, nil, err
	}

	var dirs []string
	for d := range byDir {
		dirs = append(dirs, d)
	}
	sort.Strings(dirs)

	playlists := make([]LocalPlaylist, 0, len(dirs))
	for _, d := range dirs {
		tracks := byDir[d]
		sort.Slice(tracks, func(i, j int) bool { return tracks[i].RelPath < tracks[j].RelPath })
		name := filepath.Base(root)
		id := encodeRel(".")
		if d != "" {
			name = d
			id = encodeRel(d)
		}
		playlists = append(playlists, LocalPlaylist{
			ID:         id,
			Name:       name,
			TrackCount: len(tracks),
			RelDir:     d,
		})
	}

	sort.Slice(allTracks, func(i, j int) bool { return allTracks[i].RelPath < allTracks[j].RelPath })
	return playlists, allTracks, nil
}

// ListLocalPlaylistTracks returns ordered tracks inside a specific local folder playlist ID.
func ListLocalPlaylistTracks(rootDir, playlistID string) ([]LocalTrack, error) {
	relDir, err := decodeRel(playlistID)
	if err != nil {
		return nil, err
	}
	if relDir == "." {
		relDir = ""
	}
	_, all, err := ScanLocalFolder(rootDir)
	if err != nil {
		return nil, err
	}
	var out []LocalTrack
	for _, tr := range all {
		d := filepath.ToSlash(filepath.Dir(tr.RelPath))
		if d == "." {
			d = ""
		}
		if d == relDir {
			tr.TrackNumber = len(out) + 1
			out = append(out, tr)
		}
	}
	return out, nil
}

// ResolveLocalFile validates trackID strictly inside rootDir (preventing path traversal
// and symlink escapes) and returns the safe absolute path to an allowed audio file.
func ResolveLocalFile(rootDir, trackID string) (string, error) {
	root, err := resolveRoot(rootDir)
	if err != nil {
		return "", err
	}
	rel, err := decodeRel(trackID)
	if err != nil {
		return "", err
	}
	joined := filepath.Join(root, filepath.FromSlash(rel))
	realPath, err := filepath.EvalSymlinks(joined)
	if err != nil {
		return "", ErrNotFound
	}
	rootPrefix := root + string(filepath.Separator)
	if !strings.HasPrefix(realPath, rootPrefix) {
		return "", ErrOutsideRoot
	}
	info, err := os.Stat(realPath)
	if err != nil || info.IsDir() || !isAudioFile(info.Name()) {
		return "", ErrNotFound
	}
	return realPath, nil
}
