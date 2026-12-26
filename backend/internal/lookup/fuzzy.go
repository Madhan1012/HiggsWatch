package lookup

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"

	"higgswatch/internal/models"
)

var (
	fuzzyNoiseRe    = regexp.MustCompile(`(?i)\b(?:season\s*\d+|s\d+|part\s*\d+|cour\s*\d+|ep\.?\s*\d+|chapter\s*\d+)\b|\(\d{4}\)|\[[^\]]*\]`)
	fuzzyNonAlnumRe = regexp.MustCompile(`[^\p{L}\p{N}\s]+`)
)

var fuzzyStopWords = map[string]bool{
	"the": true, "of": true, "in": true, "on": true, "at": true, "to": true,
	"a": true, "an": true, "and": true, "no": true, "wa": true, "ni": true,
	"de": true, "ga": true, "wo": true, "for": true, "with": true, "as": true,
}

func normalizeFuzzy(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.ReplaceAll(s, "'", "")
	s = strings.ReplaceAll(s, "’", "")
	s = fuzzyNonAlnumRe.ReplaceAllString(s, " ")
	return strings.Join(strings.Fields(s), " ")
}

// buildFuzzyFallbacks produces at most 2 concise fallback queries for misspelled
// or noisy titles while keeping provider request counts strictly bounded.
func buildFuzzyFallbacks(raw string) []string {
	cleaned := strings.TrimSpace(fuzzyNoiseRe.ReplaceAllString(raw, " "))
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	normRaw := normalizeFuzzy(raw)
	normCleaned := normalizeFuzzy(cleaned)

	out := []string{}
	seen := map[string]bool{normRaw: true, "": true}
	add := func(cand string) {
		cand = strings.TrimSpace(cand)
		nc := normalizeFuzzy(cand)
		if nc == "" || len([]rune(nc)) < 3 || seen[nc] {
			return
		}
		seen[nc] = true
		out = append(out, cand)
	}

	// 1) Noise-stripped query (e.g. "Attack on Titan (2013) Season 2" -> "Attack on Titan").
	if normCleaned != normRaw {
		add(cleaned)
	}

	tokens := strings.Fields(normCleaned)
	var sig []string
	for _, t := range tokens {
		if len([]rune(t)) >= 3 && !fuzzyStopWords[t] {
			sig = append(sig, t)
		}
	}

	// 2) For multi-word misspelled queries (e.g. "atack on titan", "jujutu kaisen"),
	// try the last significant token first (usually the distinctive anchor word),
	// then the longest significant token.
	if len(sig) >= 2 {
		add(sig[len(sig)-1])
		longest := sig[0]
		for _, t := range sig[1:] {
			if len([]rune(t)) > len([]rune(longest)) {
				longest = t
			}
		}
		add(longest)
		// Also try a prefix of the first significant token if still needed.
		r0 := []rune(sig[0])
		if len(r0) >= 5 {
			add(string(r0[:4]))
		}
	} else if len(sig) == 1 {
		// Single-word typo (e.g. "freren", "narutoo", "blech"): try trimmed prefixes.
		r := []rune(sig[0])
		if len(r) >= 6 {
			add(string(r[:len(r)-2]))
		}
		if len(r) >= 4 {
			add(string(r[:3]))
		}
	}

	if len(out) > 2 {
		out = out[:2]
	}
	return out
}

// fuzzySimilarity scores two strings in [0, 1] combining Levenshtein ratio and token overlap.
func fuzzySimilarity(a, b string) float64 {
	na, nb := normalizeFuzzy(a), normalizeFuzzy(b)
	if na == "" || nb == "" {
		return 0
	}
	if na == nb {
		return 1
	}
	ra, rb := []rune(na), []rune(nb)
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

	setA := map[string]bool{}
	tokA := strings.Fields(na)
	tokB := strings.Fields(nb)
	for _, t := range tokA {
		setA[t] = true
	}
	inter := 0
	seenB := map[string]bool{}
	for _, t := range tokB {
		if setA[t] && !seenB[t] {
			inter++
			seenB[t] = true
		}
	}
	dice := 0.0
	if len(tokA)+len(tokB) > 0 {
		dice = 2 * float64(inter) / float64(len(tokA)+len(tokB))
	}
	bonus := 0.0
	if strings.Contains(nb, na) || strings.Contains(na, nb) {
		bonus = 0.1
	}
	score := 0.6*lev + 0.4*dice + bonus
	if score > 1 {
		return 1
	}
	return score
}

// SearchFuzzy tries standard Search first; if 0 candidates are returned (and no
// rate-limit error occurred), runs at most 2 bounded fallback queries and re-ranks
// the results by fuzzy similarity to the original user query.
func (c *Client) SearchFuzzy(ctx context.Context, category models.MainCategory, query string) ([]Candidate, error) {
	list, err := c.Search(ctx, category, query)
	if err != nil || len(list) > 0 {
		return list, err
	}

	fallbacks := buildFuzzyFallbacks(query)
	if len(fallbacks) == 0 {
		return list, nil
	}

	seen := map[string]bool{}
	var combined []Candidate
	for _, fb := range fallbacks {
		sub, fbErr := c.Search(ctx, category, fb)
		if fbErr != nil {
			var rl *RateLimitError
			if errors.As(fbErr, &rl) {
				if len(combined) > 0 {
					break
				}
				return nil, fbErr
			}
			continue
		}
		for _, item := range sub {
			k := item.Provider + ":" + item.ID
			if seen[k] {
				continue
			}
			seen[k] = true
			combined = append(combined, item)
		}
		if len(combined) >= maxCandidates {
			break
		}
	}

	if len(combined) == 0 {
		return combined, nil
	}

	sort.SliceStable(combined, func(i, j int) bool {
		return fuzzySimilarity(query, combined[i].Title) > fuzzySimilarity(query, combined[j].Title)
	})
	if len(combined) > maxCandidates {
		combined = combined[:maxCandidates]
	}
	return combined, nil
}
