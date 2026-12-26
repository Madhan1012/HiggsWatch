package youtube

import (
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var (
	extraNumberedRe = regexp.MustCompile(`(?i)\b(OAD|OVA)\s*\d+`)
	seasonLabelRe   = regexp.MustCompile(`(?i)\bSeason\s*(\d+)`)
)

// PartInfo describes one HiggsWatch part for multi-season distribution.
type PartInfo struct {
	ID    string
	Label string
	Order int
	Total *int
}

// PlaylistGroup is the set of local episodes assigned to one part.
type PlaylistGroup struct {
	PartID   string
	Episodes []Episode
}

func seasonFromLabel(label string) int {
	m := seasonLabelRe.FindStringSubmatch(label)
	if m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
			return n
		}
	}
	return 1 // e.g. "Main Story" is season 1
}

func isSpinOffTitle(title string) bool {
	// "Show: The Subtitle - Episode 01" -> prefix before " - Episode" contains ':'.
	idx := strings.Index(title, " - Episode")
	if idx < 0 {
		idx = strings.Index(title, " - EP ")
	}
	if idx <= 0 {
		return false
	}
	prefix := title[:idx]
	// Main titles with a colon in the series name itself (e.g. "Re:ZERO") have the
	// colon immediately followed by more title words with no space after the
	// series segment... the spin-off pattern is ": " introducing a subtitle.
	return strings.Contains(prefix, ": ")
}

// DistributeEpisodes assigns resolved playlist episodes to HiggsWatch parts
// for multi-season mega-playlists (e.g. Muse Asia's combined Slime playlist).
// Overall-numbered episodes map through cumulative part totals; explicit
// S#E# tags map to the matching season part(s). OAD/OVA extras, spin-offs,
// movies (unnumbered) and clips are skipped.
func DistributeEpisodes(in []Episode, parts []PartInfo) []PlaylistGroup {
	if len(parts) == 0 {
		return nil
	}
	sorted := append([]PartInfo(nil), parts...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Order < sorted[j].Order })

	// Cumulative offsets (only trustworthy while all previous totals are known).
	offsets := make([]int, len(sorted))
	known := make([]bool, len(sorted))
	running := 0
	prefixKnown := true
	for i, p := range sorted {
		offsets[i] = running
		known[i] = prefixKnown
		if p.Total != nil {
			running += *p.Total
		} else {
			prefixKnown = false
		}
	}
	seasonOf := make(map[int][]int) // season num -> part indexes
	for i, p := range sorted {
		s := seasonFromLabel(p.Label)
		seasonOf[s] = append(seasonOf[s], i)
	}

	rangePart := func(overall int) (int, int, bool) {
		for i, p := range sorted {
			if !known[i] || p.Total == nil {
				continue
			}
			if overall > offsets[i] && overall <= offsets[i]+*p.Total {
				return i, overall - offsets[i], true
			}
		}
		return 0, 0, false
	}

	groups := map[string]*PlaylistGroup{}
	seen := map[string]map[int]bool{}
	explicitSeasonTagged := map[string]bool{}
	add := func(partIdx, local int, ep Episode, explicitTag bool) {
		if local <= 0 {
			return
		}
		pid := sorted[partIdx].ID
		if seen[pid] == nil {
			seen[pid] = map[int]bool{}
		}
		if seen[pid][local] {
			return
		}
		seen[pid][local] = true
		if explicitTag {
			explicitSeasonTagged[pid] = true
		}
		g := groups[pid]
		if g == nil {
			g = &PlaylistGroup{PartID: pid}
			groups[pid] = g
		}
		out := ep
		out.EpisodeNum = local
		g.Episodes = append(g.Episodes, out)
	}

	// Detect genuinely cumulative numbering across parts (e.g. mega-playlists
	// spanning multiple cours/seasons like Ep 1..50 with S2E01/S3E01 tags).
	// Guard against standalone single-season playlists that restart at Ep 01
	// (where overall == seasonEp, e.g. "Episode 01 (S2E01)..Episode 12 (S2E12)").
	isCumulative := false
	if sorted[0].Total != nil && *sorted[0].Total > 0 {
		p1Total := *sorted[0].Total
		for _, ep := range in {
			if !validVideoID(ep.VideoID) {
				continue
			}
			title := strings.TrimSpace(ep.Title)
			if title == "" || title == "[Private video]" || title == "[Deleted video]" ||
				extraNumberedRe.MatchString(title) || isSpinOffTitle(title) || IsNonEpisodeClip(title) {
				continue
			}
			overall := ep.OverallNum
			if overall == 0 {
				if n, ok := ExtractEpisodeNum(title); ok {
					overall = n
				}
			}
			seasonTag, seasonEp := ep.SeasonNum, ep.SeasonEpNum
			if seasonTag == 0 {
				if s, e, ok := ExtractSeasonTag(title); ok {
					seasonTag, seasonEp = s, e
				}
			}
			if overall > p1Total && (seasonTag == 0 || overall > seasonEp) {
				isCumulative = true
				break
			}
		}
	}

	for _, ep := range in {
		if !validVideoID(ep.VideoID) {
			continue
		}
		title := strings.TrimSpace(ep.Title)
		if title == "" || title == "[Private video]" || title == "[Deleted video]" {
			continue
		}
		if extraNumberedRe.MatchString(title) {
			continue // OAD/OVA extras are not main-season episodes
		}
		if isSpinOffTitle(title) {
			continue // e.g. ": The Slime Diaries - Episode 01"
		}
		if IsNonEpisodeClip(title) {
			continue
		}
		overall := ep.OverallNum
		if overall == 0 {
			if n, ok := ExtractEpisodeNum(title); ok {
				overall = n
			}
		}
		seasonTag, seasonEp := ep.SeasonNum, ep.SeasonEpNum
		if seasonTag == 0 {
			if s, e, ok := ExtractSeasonTag(title); ok {
				seasonTag, seasonEp = s, e
			}
		}
		// When numbering is genuinely cumulative across parts (multi-cour/mega
		// playlist), prefer cumulative overall ranges over S#E# tags so cour
		// splits labeled Season 1..4 map cleanly without dropping seasons.
		if isCumulative && overall > 0 {
			if idx, local, ok := rangePart(overall); ok {
				add(idx, local, ep, seasonTag > 0)
				continue
			}
		}
		if seasonTag > 0 {
			cands := seasonOf[seasonTag]
			if len(cands) == 0 {
				continue
			}
			if len(cands) == 1 {
				local := seasonEp
				if local <= 0 && overall > 0 {
					local = overall - offsets[cands[0]]
				}
				add(cands[0], local, ep, true)
				continue
			}
			// Split season (multiple parts share a season number): use overall ranges.
			if idx, local, ok := rangePart(overall); ok {
				add(idx, local, ep, true)
				continue
			}
			add(cands[0], seasonEp, ep, true)
			continue
		}
		if overall > 0 {
			if idx, local, ok := rangePart(overall); ok {
				add(idx, local, ep, false)
				continue
			}
			if len(sorted) == 1 {
				add(0, overall, ep, false)
			}
			continue
		}
		// Unnumbered entries are skipped in distribution mode.
	}

	// Block minor cross-season spillover (e.g. 3 extra specials numbered 23-25
	// spilling into Season 2 of a 25-ep season) unless explicit S#E# tags were
	// present or the spilled episodes meet the minimum coverage floor.
	hasLaterFullPart := false
	for i := 1; i < len(sorted); i++ {
		if g, ok := groups[sorted[i].ID]; ok {
			if okFloor, _ := CheckCoverageFloor(len(g.Episodes), sorted[i].Total); okFloor {
				hasLaterFullPart = true
				break
			}
		}
	}

	out := make([]PlaylistGroup, 0, len(groups))
	for i, p := range sorted {
		if g, ok := groups[p.ID]; ok {
			if i > 0 && !explicitSeasonTagged[p.ID] && !hasLaterFullPart && len(explicitSeasonTagged) == 0 {
				if okFloor, _ := CheckCoverageFloor(len(g.Episodes), p.Total); !okFloor {
					continue
				}
			}
			sort.Slice(g.Episodes, func(a, b int) bool { return g.Episodes[a].EpisodeNum < g.Episodes[b].EpisodeNum })
			out = append(out, *g)
		}
	}
	return out
}

// IsMegaPlaylist reports whether a resolved playlist spans beyond a single
// part: explicit season tags or overall numbers exceeding the first part total.
func IsMegaPlaylist(eps []Episode, parts []PartInfo) bool {
	if len(parts) == 0 {
		return false
	}
	sorted := append([]PartInfo(nil), parts...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Order < sorted[j].Order })
	for _, ep := range eps {
		if ep.SeasonNum > 0 {
			if s, _, ok := ExtractSeasonTag(ep.Title); ok && s > 0 {
				return true
			}
			if ep.SeasonNum > 0 {
				return true
			}
		}
	}
	if sorted[0].Total != nil {
		for _, ep := range eps {
			overall := ep.OverallNum
			if overall == 0 {
				if n, ok := ExtractEpisodeNum(ep.Title); ok {
					overall = n
				}
			}
			if overall > *sorted[0].Total {
				return true
			}
		}
	}
	return false
}
