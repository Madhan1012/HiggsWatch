package lookup

import (
	"testing"
)

func TestBuildFuzzyFallbacks(t *testing.T) {
	fb1 := buildFuzzyFallbacks("atack on titan")
	if len(fb1) == 0 || fb1[0] != "titan" {
		t.Fatalf("expected 'titan' as first fallback for 'atack on titan', got %v", fb1)
	}
	fb2 := buildFuzzyFallbacks("jujutu kaisen")
	if len(fb2) == 0 || fb2[0] != "kaisen" {
		t.Fatalf("expected 'kaisen' as first fallback for 'jujutu kaisen', got %v", fb2)
	}
	fb3 := buildFuzzyFallbacks("Attack on Titan (2013) Season 2")
	if len(fb3) == 0 || fb3[0] != "Attack on Titan" {
		t.Fatalf("expected noise-stripped fallback first, got %v", fb3)
	}
	fb4 := buildFuzzyFallbacks("freren")
	if len(fb4) == 0 || len(fb4) > 2 {
		t.Fatalf("expected 1-2 fallbacks for single-word typo, got %v", fb4)
	}
}

func TestFuzzySimilarityRanksIntendedTitleFirst(t *testing.T) {
	s1 := fuzzySimilarity("atack on titan", "Attack on Titan")
	s2 := fuzzySimilarity("atack on titan", "Teen Titans Go!")
	if s1 <= s2 {
		t.Fatalf("expected Attack on Titan (%f) > Teen Titans Go! (%f)", s1, s2)
	}
	j1 := fuzzySimilarity("jujutu kaisen", "Jujutsu Kaisen")
	j2 := fuzzySimilarity("jujutu kaisen", "Kaisen Senki")
	if j1 <= j2 {
		t.Fatalf("expected Jujutsu Kaisen (%f) > Kaisen Senki (%f)", j1, j2)
	}
}
