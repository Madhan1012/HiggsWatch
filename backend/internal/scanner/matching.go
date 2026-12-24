package scanner

import (
	"math"
	"strings"
	"unicode"
)

// NormalizeTitle lowercases and strips punctuation to alphanumeric space-separated tokens.
func NormalizeTitle(s string) string {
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

func levenshtein(a, b string) int {
	ra := []rune(a)
	rb := []rune(b)
	if len(ra) == 0 {
		return len(rb)
	}
	if len(rb) == 0 {
		return len(ra)
	}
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
			del := prev[j] + 1
			ins := cur[j-1] + 1
			sub := prev[j-1] + cost
			m := del
			if ins < m {
				m = ins
			}
			if sub < m {
				m = sub
			}
			cur[j] = m
		}
		prev, cur = cur, prev
	}
	return prev[len(rb)]
}

func tokenOverlap(a, b string) float64 {
	ta := strings.Fields(a)
	tb := strings.Fields(b)
	if len(ta) == 0 || len(tb) == 0 {
		return 0
	}
	setA := make(map[string]bool, len(ta))
	for _, t := range ta {
		setA[t] = true
	}
	setB := make(map[string]bool, len(tb))
	for _, t := range tb {
		setB[t] = true
	}
	inter := 0
	for t := range setA {
		if setB[t] {
			inter++
		}
	}
	union := len(setA) + len(setB) - inter
	if union == 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

// SimilarityScore returns [0, 1] combining exact match, Levenshtein ratio, and token overlap.
func SimilarityScore(query string, names ...string) float64 {
	qn := NormalizeTitle(query)
	if qn == "" {
		return 0
	}
	best := 0.0
	for _, raw := range names {
		cn := NormalizeTitle(raw)
		if cn == "" {
			continue
		}
		if qn == cn {
			return 1.0
		}
		dist := levenshtein(qn, cn)
		maxLen := math.Max(float64(len([]rune(qn))), float64(len([]rune(cn))))
		lev := 1.0 - float64(dist)/maxLen
		tok := tokenOverlap(qn, cn)
		score := 0.55*lev + 0.45*tok
		if score > best {
			best = score
		}
	}
	return best
}
