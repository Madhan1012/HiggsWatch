package api

import (
	"strings"
	"unicode"
)

const musicDedupeDurationToleranceSec = 2

// normalizeMusicField produces a comparison key for track title/artist matching:
// lowercased Unicode letters and digits, apostrophes stripped, punctuation collapsed
// to single spaces.
func normalizeMusicField(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	lastSpace := true
	for _, r := range s {
		switch r {
		case '\'', '\u2019', '\u2018', '`':
			continue
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(unicode.ToLower(r))
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}

type musicMatchKey struct {
	title  string
	artist string
}

// trackMatchKey returns the normalized (title, artist) key and true only when
// the track has confident metadata (non-empty title, real artist, positive duration).
// When false, callers must treat the track as unsure and never merge it.
func trackMatchKey(t musicTrackDTO) (musicMatchKey, bool) {
	if t.DurationSec <= 0 {
		return musicMatchKey{}, false
	}
	title := normalizeMusicField(t.Title)
	artist := normalizeMusicField(t.Artist)
	if title == "" || artist == "" || artist == "local folder" || artist == "unknown artist" {
		return musicMatchKey{}, false
	}
	return musicMatchKey{title: title, artist: artist}, true
}

func durationsMatch(a, b int) bool {
	if a <= 0 || b <= 0 {
		return false
	}
	d := a - b
	if d < 0 {
		d = -d
	}
	return d <= musicDedupeDurationToleranceSec
}

// mergeLocalWithJellyfin returns a playable local copy enriched with Jellyfin's
// artwork (and fallback album metadata) when the local track has none.
func mergeLocalWithJellyfin(local, jf musicTrackDTO) musicTrackDTO {
	merged := local
	if strings.TrimSpace(merged.ArtworkURL) == "" && strings.TrimSpace(jf.ArtworkURL) != "" {
		merged.ArtworkURL = jf.ArtworkURL
	}
	if strings.TrimSpace(merged.Album) == "" && strings.TrimSpace(jf.Album) != "" {
		merged.Album = jf.Album
	}
	if strings.TrimSpace(merged.AlbumID) == "" && strings.TrimSpace(jf.AlbumID) != "" {
		merged.AlbumID = jf.AlbumID
	}
	if merged.TrackNumber == 0 && jf.TrackNumber > 0 {
		merged.TrackNumber = jf.TrackNumber
	}
	return merged
}

// mergeAndDedupeMusicTracks combines Jellyfin and local tracks so any song that
// exists in both sources (matching normalized title, artist, and duration within 2s)
// appears once, plays the local copy, and keeps Jellyfin's artwork if the local copy
// has none. Uncertain tracks (missing artist/title/duration) are never merged.
func mergeAndDedupeMusicTracks(jfTracks, localTracks []musicTrackDTO) []musicTrackDTO {
	if len(jfTracks) == 0 {
		return localTracks
	}
	if len(localTracks) == 0 {
		return jfTracks
	}

	// Index local tracks by normalized (title, artist).
	localByKey := make(map[musicMatchKey][]int, len(localTracks))
	for i, lt := range localTracks {
		if k, ok := trackMatchKey(lt); ok {
			localByKey[k] = append(localByKey[k], i)
		}
	}

	usedLocal := make([]bool, len(localTracks))
	out := make([]musicTrackDTO, 0, len(jfTracks)+len(localTracks))

	for _, jt := range jfTracks {
		k, ok := trackMatchKey(jt)
		if !ok {
			out = append(out, jt)
			continue
		}
		matchedIdx := -1
		for _, idx := range localByKey[k] {
			if usedLocal[idx] {
				continue
			}
			if durationsMatch(jt.DurationSec, localTracks[idx].DurationSec) {
				matchedIdx = idx
				break
			}
		}
		if matchedIdx >= 0 {
			usedLocal[matchedIdx] = true
			out = append(out, mergeLocalWithJellyfin(localTracks[matchedIdx], jt))
		} else {
			out = append(out, jt)
		}
	}

	// Append remaining local-only tracks.
	for i, lt := range localTracks {
		if !usedLocal[i] {
			out = append(out, lt)
		}
	}
	return out
}

// preferLocalInJellyfinPlaylist replaces tracks in a Jellyfin playlist with their
// matching local playable copy (preserving Jellyfin artwork if local has none and
// playlist track order/number). Deduplicates repeated matches only if the exact same
// local file would appear twice? No — a playlist keeps its own entries, each resolved
// to its local copy when matched.
func preferLocalInJellyfinPlaylist(jfTracks, localTracks []musicTrackDTO) []musicTrackDTO {
	if len(jfTracks) == 0 || len(localTracks) == 0 {
		return jfTracks
	}
	localByKey := make(map[musicMatchKey][]int, len(localTracks))
	for i, lt := range localTracks {
		if k, ok := trackMatchKey(lt); ok {
			localByKey[k] = append(localByKey[k], i)
		}
	}
	out := make([]musicTrackDTO, 0, len(jfTracks))
	for _, jt := range jfTracks {
		k, ok := trackMatchKey(jt)
		if !ok {
			out = append(out, jt)
			continue
		}
		matchedIdx := -1
		for _, idx := range localByKey[k] {
			if durationsMatch(jt.DurationSec, localTracks[idx].DurationSec) {
				matchedIdx = idx
				break
			}
		}
		if matchedIdx >= 0 {
			merged := mergeLocalWithJellyfin(localTracks[matchedIdx], jt)
			if jt.TrackNumber > 0 {
				merged.TrackNumber = jt.TrackNumber
			}
			out = append(out, merged)
		} else {
			out = append(out, jt)
		}
	}
	return out
}

// enrichLocalTracksWithJellyfinArt fills empty ArtworkURL on local tracks when a
// confident match exists in Jellyfin (normalized title, artist, duration ±2s).
func enrichLocalTracksWithJellyfinArt(localTracks, jfTracks []musicTrackDTO) []musicTrackDTO {
	if len(localTracks) == 0 || len(jfTracks) == 0 {
		return localTracks
	}
	jfByKey := make(map[musicMatchKey][]int, len(jfTracks))
	for i, jt := range jfTracks {
		if strings.TrimSpace(jt.ArtworkURL) == "" {
			continue
		}
		if k, ok := trackMatchKey(jt); ok {
			jfByKey[k] = append(jfByKey[k], i)
		}
	}
	out := make([]musicTrackDTO, len(localTracks))
	copy(out, localTracks)
	for i, lt := range out {
		if strings.TrimSpace(lt.ArtworkURL) != "" {
			continue
		}
		k, ok := trackMatchKey(lt)
		if !ok {
			continue
		}
		for _, idx := range jfByKey[k] {
			if durationsMatch(lt.DurationSec, jfTracks[idx].DurationSec) {
				out[i].ArtworkURL = jfTracks[idx].ArtworkURL
				if out[i].AlbumID == "" {
					out[i].AlbumID = jfTracks[idx].AlbumID
				}
				break
			}
		}
	}
	return out
}
