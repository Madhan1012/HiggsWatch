package lookup

import (
	"context"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"higgswatch/internal/models"
)

const (
	franchiseMaxNodes = 25
	franchiseMaxHops  = 8
	franchiseBatchSz  = 25
)

var (
	trailingSeason1Re = regexp.MustCompile(`(?i)\s+(?:season\s*1|1st\s+season|s1)\s*$`)
	partNumRe         = regexp.MustCompile(`(?i)(?:\bpart\s*(\d+)\b|\bcour\s*(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s+(?:part|cour)\b)`)
)

func stripTrailingSeason1(title string) string {
	cleaned := strings.TrimSpace(trailingSeason1Re.ReplaceAllString(strings.TrimSpace(title), ""))
	if cleaned == "" {
		return strings.TrimSpace(title)
	}
	return cleaned
}

func detectPartNumber(eng, romaji string) int {
	for _, raw := range []string{eng, romaji} {
		m := partNumRe.FindStringSubmatch(raw)
		if len(m) == 0 {
			continue
		}
		for _, g := range m[1:] {
			if g != "" {
				if n, err := strconv.Atoi(g); err == nil && n >= 1 && n <= 10 {
					return n
				}
			}
		}
	}
	return 0
}

func formatDisplayLabel(format string) string {
	switch strings.ToUpper(strings.TrimSpace(format)) {
	case "TV":
		return "TV"
	case "TV_SHORT":
		return "TV Short"
	case "MOVIE":
		return "Movie"
	case "SPECIAL":
		return "Special"
	case "OVA":
		return "OVA"
	case "ONA":
		return "ONA"
	case "MUSIC":
		return "Music"
	case "MANGA":
		return "Manga"
	case "NOVEL":
		return "Novel"
	case "ONE_SHOT":
		return "One-Shot"
	default:
		return strings.TrimSpace(format)
	}
}

func isMainLineSerializedFormat(format string) bool {
	switch strings.ToUpper(strings.TrimSpace(format)) {
	case "TV", "TV_SHORT", "ONA":
		return true
	default:
		return false
	}
}

func startDateTuple(d aniListDate) (int, int, int) {
	y, mo, dy := 9999, 12, 31
	if d.Year != nil && *d.Year > 0 {
		y = *d.Year
	}
	if d.Month != nil && *d.Month > 0 {
		mo = *d.Month
	}
	if d.Day != nil && *d.Day > 0 {
		dy = *d.Day
	}
	return y, mo, dy
}

func compareChronological(a, b *aniListMedia) bool {
	ya, ma, da := startDateTuple(a.StartDate)
	yb, mb, db := startDateTuple(b.StartDate)
	if ya == 9999 && a.SeasonYear != nil && *a.SeasonYear > 0 {
		ya = *a.SeasonYear
	}
	if yb == 9999 && b.SeasonYear != nil && *b.SeasonYear > 0 {
		yb = *b.SeasonYear
	}
	if ya != yb {
		return ya < yb
	}
	if ma != mb {
		return ma < mb
	}
	if da != db {
		return da < db
	}
	return a.ID < b.ID
}

const aniListBatchQuery = `
query ($ids: [Int]) {
  Page(page: 1, perPage: 25) {
    media(id_in: $ids, type: ANIME) {
      id
      type
      format
      status
      episodes
      duration
      seasonYear
      startDate { year month day }
      title { english romaji native }
      synonyms
      bannerImage
      coverImage { extraLarge large }
      genres
      countryOfOrigin
      nextAiringEpisode { episode airingAt }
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

func (c *Client) batchFetchAniListAnime(ctx context.Context, ids []int) (map[int]*aniListMedia, error) {
	out := make(map[int]*aniListMedia, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	for start := 0; start < len(ids); start += franchiseBatchSz {
		end := start + franchiseBatchSz
		if end > len(ids) {
			end = len(ids)
		}
		var raw struct {
			Data struct {
				Page struct {
					Media []*aniListMedia `json:"media"`
				} `json:"Page"`
			} `json:"data"`
		}
		if err := c.postAniList(ctx, aniListBatchQuery, map[string]any{"ids": ids[start:end]}, &raw); err != nil {
			return out, err
		}
		for _, m := range raw.Data.Page.Media {
			if m != nil && m.ID > 0 {
				out[m.ID] = m
			}
		}
	}
	return out, nil
}

// LabelChronologicalSeasons assigns format-aware chronological labels:
//   - TV / TV_SHORT / ONA -> Season 1, Season 2 Part 1, Season 2 Part 2, Season 3...
//   - MOVIE -> Movie (or Movie 1, Movie 2 when multiple movies exist)
//   - OVA -> OVA (or OVA 1, OVA 2 when multiple OVAs exist)
//   - SPECIAL -> Special (or Special 1, Special 2 when multiple specials exist)
func LabelChronologicalSeasons(chain []*aniListMedia) []DetailPart {
	if len(chain) == 0 {
		return nil
	}

	movieTotal, ovaTotal, specialTotal := 0, 0, 0
	for _, s := range chain {
		switch strings.ToUpper(strings.TrimSpace(s.Format)) {
		case "MOVIE":
			movieTotal++
		case "OVA":
			ovaTotal++
		case "SPECIAL":
			specialTotal++
		}
	}

	labels := make([]string, len(chain))
	seasonNums := make([]int, len(chain))
	partNums := make([]int, len(chain))
	curSeason := 0
	prevSerializedIdx := -1
	movieIdx, ovaIdx, specialIdx := 0, 0, 0

	for i, s := range chain {
		f := strings.ToUpper(strings.TrimSpace(s.Format))
		switch f {
		case "MOVIE":
			movieIdx++
			if movieTotal > 1 {
				labels[i] = "Movie " + strconv.Itoa(movieIdx)
			} else {
				labels[i] = "Movie"
			}
			continue
		case "OVA":
			ovaIdx++
			if ovaTotal > 1 {
				labels[i] = "OVA " + strconv.Itoa(ovaIdx)
			} else {
				labels[i] = "OVA"
			}
			continue
		case "SPECIAL":
			specialIdx++
			if specialTotal > 1 {
				labels[i] = "Special " + strconv.Itoa(specialIdx)
			} else {
				labels[i] = "Special"
			}
			continue
		}

		pn := detectPartNumber(s.Title.English, s.Title.Romaji)
		if prevSerializedIdx >= 0 && pn >= 2 {
			// Explicitly Part 2/3 of the preceding serialized season.
			seasonNums[i] = curSeason
			partNums[i] = pn
			if partNums[prevSerializedIdx] == 0 {
				partNums[prevSerializedIdx] = 1
			}
		} else {
			curSeason++
			seasonNums[i] = curSeason
			partNums[i] = 0
		}
		prevSerializedIdx = i
	}

	parts := make([]DetailPart, len(chain))
	for i, s := range chain {
		label := labels[i]
		if label == "" {
			if partNums[i] > 0 {
				label = "Season " + strconv.Itoa(seasonNums[i]) + " Part " + strconv.Itoa(partNums[i])
			} else {
				label = "Season " + strconv.Itoa(seasonNums[i])
			}
		}
		parts[i] = DetailPart{
			Label:   label,
			Current: 0,
			Total:   s.Episodes,
			Order:   i,
		}
	}
	return parts
}

type franchiseResult struct {
	Root         *aniListMedia
	BannerSource *aniListMedia
	Parts        []DetailPart
	SeasonIDs    []string
	RelatedIDs   []string
	NextAiringEp *int
	NextAiringAt *int64
}

// resolveAnimeFranchise performs a cycle-guarded BFS over PREQUEL/SEQUEL edges ONLY,
// stepping through MOVIE/OVA/SPECIAL bridges without adding them as parts.
func (c *Client) resolveAnimeFranchise(ctx context.Context, start *aniListMedia) (franchiseResult, error) {
	graph := map[int]*aniListMedia{start.ID: start}
	visited := map[int]bool{start.ID: true}
	frontier := []int{start.ID}
	relatedSet := map[string]bool{}

	for hops := 0; hops < franchiseMaxHops && len(frontier) > 0 && len(visited) < franchiseMaxNodes; hops++ {
		nextIDs := []int{}
		seenNext := map[int]bool{}
		for _, id := range frontier {
			node := graph[id]
			if node == nil || node.Relations == nil {
				continue
			}
			for _, edge := range node.Relations.Edges {
				rt := strings.ToUpper(strings.TrimSpace(edge.RelationType))
				nf := strings.ToUpper(strings.TrimSpace(edge.Node.Format))
				nt := strings.ToUpper(strings.TrimSpace(edge.Node.Type))
				if edge.Node.ID != node.ID && (rt == "ADAPTATION" || rt == "SIDE_STORY" || nf == "MOVIE") {
					relatedSet[strconv.Itoa(edge.Node.ID)] = true
				}
				// Strictly follow PREQUEL/SEQUEL within ANIME only.
				if nt != "ANIME" || (rt != "PREQUEL" && rt != "SEQUEL") {
					continue
				}
				// Skip MUSIC nodes entirely; step through MOVIE/OVA/SPECIAL bridges.
				if nf == "MUSIC" {
					continue
				}
				nid := edge.Node.ID
				if nid <= 0 || visited[nid] || seenNext[nid] {
					continue
				}
				if len(visited)+len(nextIDs) >= franchiseMaxNodes {
					break
				}
				seenNext[nid] = true
				nextIDs = append(nextIDs, nid)
			}
		}
		if len(nextIDs) == 0 {
			break
		}
		for _, nid := range nextIDs {
			visited[nid] = true
		}
		fetched, err := c.batchFetchAniListAnime(ctx, nextIDs)
		if err != nil {
			// Fall back cleanly to whatever nodes are already in graph.
			break
		}
		frontier = nextIDs[:0]
		for _, nid := range nextIDs {
			if m, ok := fetched[nid]; ok {
				graph[nid] = m
				frontier = append(frontier, nid)
			}
		}
	}

	// Collect released/airing main-line serialized formats (TV, TV_SHORT, ONA).
	mainLine := []*aniListMedia{}
	for _, m := range graph {
		if !isMainLineSerializedFormat(m.Format) {
			continue
		}
		if isUnreleasedOrCancelled(m.Status) {
			continue
		}
		if m.Episodes == nil && !strings.EqualFold(m.Status, "RELEASING") {
			continue
		}
		mainLine = append(mainLine, m)
	}

	// Standalone OVA/Special/Movie fallback if zero main-line nodes exist.
	var parts []DetailPart
	var seasonIDs []string
	var root *aniListMedia

	if len(mainLine) == 0 {
		root = start
		label := "Season 1"
		switch strings.ToUpper(start.Format) {
		case "OVA":
			label = "OVA"
		case "SPECIAL":
			label = "Special"
		}
		parts = []DetailPart{{Label: label, Current: 0, Total: start.Episodes, Order: 0}}
		seasonIDs = []string{strconv.Itoa(start.ID)}
	} else {
		sort.SliceStable(mainLine, func(i, j int) bool {
			return compareChronological(mainLine[i], mainLine[j])
		})
		root = mainLine[0]
		parts = LabelChronologicalSeasons(mainLine)
		seasonIDs = make([]string, len(mainLine))
		for i, m := range mainLine {
			seasonIDs[i] = strconv.Itoa(m.ID)
		}
	}

	// Banner: root's banner if present, else first collected season with a bannerImage.
	bannerSrc := root
	if strings.TrimSpace(bannerSrc.BannerImage) == "" {
		for _, m := range mainLine {
			if strings.TrimSpace(m.BannerImage) != "" {
				bannerSrc = m
				break
			}
		}
	}

	// Next airing episode: from the latest RELEASING season in the franchise.
	var nextEp *int
	var nextAt *int64
	for i := len(mainLine) - 1; i >= 0; i-- {
		m := mainLine[i]
		if m.NextAiringEpisode != nil && m.NextAiringEpisode.Episode > 0 && m.NextAiringEpisode.AiringAt > 0 {
			ep := m.NextAiringEpisode.Episode
			at := m.NextAiringEpisode.AiringAt
			nextEp = &ep
			nextAt = &at
			break
		}
	}

	relatedIDs := make([]string, 0, len(relatedSet))
	for rid := range relatedSet {
		relatedIDs = append(relatedIDs, rid)
	}
	sort.Strings(relatedIDs)

	return franchiseResult{
		Root:         root,
		BannerSource: bannerSrc,
		Parts:        parts,
		SeasonIDs:    seasonIDs,
		RelatedIDs:   relatedIDs,
		NextAiringEp: nextEp,
		NextAiringAt: nextAt,
	}, nil
}

// collapseAnimeSearchResults deduplicates seasons of the same franchise into one root candidate,
// excludes MOVIE/MUSIC results, and down-ranks OVA/SPECIAL unless query asks for them.
func collapseAnimeSearchResults(raw []aniListMedia, query string) []Candidate {
	qLow := strings.ToLower(strings.TrimSpace(query))
	wantsOVA := strings.Contains(qLow, "ova") || strings.Contains(qLow, "oad") || strings.Contains(qLow, "special")

	filtered := make([]aniListMedia, 0, len(raw))
	byID := map[int]aniListMedia{}
	for _, m := range raw {
		f := strings.ToUpper(strings.TrimSpace(m.Format))
		if f == "MOVIE" || f == "MUSIC" {
			continue
		}
		if isUnreleasedOrCancelled(m.Status) {
			continue
		}
		filtered = append(filtered, m)
		byID[m.ID] = m
	}

	// Build union-find over PREQUEL/SEQUEL edges present in the shallow 1-hop relations.
	parent := map[int]int{}
	var find func(int) int
	find = func(x int) int {
		if _, ok := parent[x]; !ok {
			parent[x] = x
		}
		if parent[x] != x {
			parent[x] = find(parent[x])
		}
		return parent[x]
	}
	union := func(a, b int) {
		ra, rb := find(a), find(b)
		if ra != rb {
			parent[ra] = rb
		}
	}

	for _, m := range filtered {
		find(m.ID)
		if m.Relations == nil {
			continue
		}
		for _, edge := range m.Relations.Edges {
			rt := strings.ToUpper(strings.TrimSpace(edge.RelationType))
			nt := strings.ToUpper(strings.TrimSpace(edge.Node.Type))
			if nt == "ANIME" && (rt == "PREQUEL" || rt == "SEQUEL") && edge.Node.ID > 0 {
				union(m.ID, edge.Node.ID)
			}
		}
	}

	groups := map[int][]aniListMedia{}
	groupOrder := []int{}
	for _, m := range filtered {
		rootKey := find(m.ID)
		if _, exists := groups[rootKey]; !exists {
			groupOrder = append(groupOrder, rootKey)
		}
		groups[rootKey] = append(groups[rootKey], m)
	}

	type rankedCand struct {
		cand Candidate
		rank int
		idx  int
	}
	ranked := make([]rankedCand, 0, len(groupOrder))

	for idx, rk := range groupOrder {
		members := groups[rk]
		// Pick earliest main-line TV/TV_SHORT/ONA member as representative root.
		sort.SliceStable(members, func(i, j int) bool {
			mi := isMainLineSerializedFormat(members[i].Format)
			mj := isMainLineSerializedFormat(members[j].Format)
			if mi != mj {
				return mi
			}
			a, b := members[i], members[j]
			return compareChronological(&a, &b)
		})
		rep := members[0]
		hasMulti := len(members) > 1
		if !hasMulti && rep.Relations != nil {
			for _, edge := range rep.Relations.Edges {
				rt := strings.ToUpper(edge.RelationType)
				nf := strings.ToUpper(edge.Node.Format)
				if (rt == "SEQUEL" || rt == "PREQUEL") && isMainLineSerializedFormat(nf) && !isUnreleasedOrCancelled(edge.Node.Status) {
					hasMulti = true
					break
				}
			}
		}

		year := 0
		if rep.SeasonYear != nil && *rep.SeasonYear > 0 {
			year = *rep.SeasonYear
		} else if rep.StartDate.Year != nil && *rep.StartDate.Year > 0 {
			year = *rep.StartDate.Year
		}
		cover := pickAniListPortraitCandidate(rep.CoverImage.ExtraLarge, rep.CoverImage.Large)
		banner := strings.TrimSpace(rep.BannerImage)
		subtitle := formatDisplayLabel(rep.Format)
		if year > 0 {
			subtitle += " · " + strconv.Itoa(year)
		}
		if hasMulti {
			subtitle += " · Multi-Season"
		} else if rep.Episodes != nil && *rep.Episodes > 0 {
			subtitle += " · " + strconv.Itoa(*rep.Episodes) + " ep"
		}

		rank := 0
		f := strings.ToUpper(rep.Format)
		if !wantsOVA && (f == "OVA" || f == "SPECIAL") {
			rank = 1 // down-rank below TV/ONA
		}

		_ = byID
		ranked = append(ranked, rankedCand{
			cand: Candidate{
				Provider:        "anilist",
				ID:              strconv.Itoa(rep.ID),
				Category:        models.CategoryAnime,
				Title:           stripTrailingSeason1(pickTitle(rep.Title.English, rep.Title.Romaji)),
				AltTitles:       appendUniqueStrings(collectAltTitles(rep.Title.English, rep.Title.Romaji, rep.Title.Native), rep.Synonyms),
				Year:            year,
				Format:          rep.Format,
				CountryOfOrigin: rep.CountryOfOrigin,
				Subcategory:     MapAnimeSubcategory(rep.Format, rep.Duration),
				CoverURL:        cover,
				CoverSource:     "anilist",
				BannerURL:       banner,
				BannerSource:    "anilist",
				HasBannerImage:  banner != "",
				Episodes:        rep.Episodes,
				Labels:          cleanLabels(rep.Genres),
				Status:          rep.Status,
				Subtitle:        subtitle,
			},
			rank: rank,
			idx:  idx,
		})
	}

	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].rank != ranked[j].rank {
			return ranked[i].rank < ranked[j].rank
		}
		return ranked[i].idx < ranked[j].idx
	})

	out := make([]Candidate, 0, len(ranked))
	for _, r := range ranked {
		out = append(out, r.cand)
		if len(out) >= maxCandidates {
			break
		}
	}
	return out
}
