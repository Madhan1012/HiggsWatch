package youtube

import (
	"fmt"
	"testing"
)

func TestDistributeEpisodes_SpyXFamilyFourPartCourSplit(t *testing.T) {
	parts := []PartInfo{
		{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(13)},
		{ID: "p2", Label: "Season 2", Order: 1, Total: intPtr(12)},
		{ID: "p3", Label: "Season 3", Order: 2, Total: intPtr(12)},
		{ID: "p4", Label: "Season 4", Order: 3, Total: intPtr(13)},
	}
	var eps []Episode
	for i := 1; i <= 50; i++ {
		vid := fmt.Sprintf("spyxVid%04d", i)
		title := fmt.Sprintf("SPY×FAMILY - Episode %02d [English Sub]", i)
		var sNum, sEp int
		if i >= 26 && i <= 37 {
			sNum, sEp = 2, i-25
			title = fmt.Sprintf("SPY×FAMILY - Episode %02d (S2E%02d) [English Sub]", i, sEp)
		} else if i >= 38 {
			sNum, sEp = 3, i-37
			title = fmt.Sprintf("SPY×FAMILY - Episode %02d (S3E%02d) [English Sub]", i, sEp)
		}
		eps = append(eps, Episode{
			EpisodeNum:  i,
			VideoID:     vid,
			Title:       title,
			SeasonNum:   sNum,
			SeasonEpNum: sEp,
			OverallNum:  i,
		})
	}

	groups := DistributeEpisodes(eps, parts)
	if len(groups) != 4 {
		t.Fatalf("expected 4 groups, got %d", len(groups))
	}
	wantCounts := []int{13, 12, 12, 13}
	wantFirst := []string{"spyxVid0001", "spyxVid0014", "spyxVid0026", "spyxVid0038"}
	wantLast := []string{"spyxVid0013", "spyxVid0025", "spyxVid0037", "spyxVid0050"}
	for i, g := range groups {
		if len(g.Episodes) != wantCounts[i] {
			t.Errorf("part %s: count=%d, want %d", g.PartID, len(g.Episodes), wantCounts[i])
		}
		if g.Episodes[0].VideoID != wantFirst[i] || g.Episodes[0].EpisodeNum != 1 {
			t.Errorf("part %s first ep=%+v, want vid=%s ep=1", g.PartID, g.Episodes[0], wantFirst[i])
		}
		last := g.Episodes[len(g.Episodes)-1]
		if last.VideoID != wantLast[i] || last.EpisodeNum != wantCounts[i] {
			t.Errorf("part %s last ep=%+v, want vid=%s ep=%d", g.PartID, last, wantLast[i], wantCounts[i])
		}
	}
}

func TestDistributeEpisodes_SlimeFivePartsUnchanged(t *testing.T) {
	parts := []PartInfo{
		{ID: "s1", Label: "Season 1", Order: 0, Total: intPtr(24)},
		{ID: "s2p1", Label: "Season 2 Part 1", Order: 1, Total: intPtr(12)},
		{ID: "s2p2", Label: "Season 2 Part 2", Order: 2, Total: intPtr(12)},
		{ID: "s3", Label: "Season 3", Order: 3, Total: intPtr(24)},
		{ID: "s4", Label: "Season 4", Order: 4, Total: intPtr(24)},
	}
	var eps []Episode
	for i := 1; i <= 79; i++ {
		eps = append(eps, Episode{
			EpisodeNum: i,
			VideoID:    fmt.Sprintf("slimeV%05d", i),
			Title:      fmt.Sprintf("That Time I Got Reincarnated as a Slime - Episode %02d [English Sub]", i),
			OverallNum: i,
		})
	}
	groups := DistributeEpisodes(eps, parts)
	want := []int{24, 12, 12, 24, 7}
	if len(groups) != len(want) {
		t.Fatalf("expected %d groups, got %d", len(want), len(groups))
	}
	for i, g := range groups {
		if len(g.Episodes) != want[i] {
			t.Errorf("part %s: count=%d, want %d", g.PartID, len(g.Episodes), want[i])
		}
	}
}

func TestDistributeEpisodes_StandaloneSeason2NotMappedToSeason1(t *testing.T) {
	parts := []PartInfo{
		{ID: "p1", Label: "Season 1", Order: 0, Total: intPtr(12)},
		{ID: "p2", Label: "Season 2", Order: 1, Total: intPtr(12)},
	}
	var eps []Episode
	for i := 1; i <= 12; i++ {
		eps = append(eps, Episode{
			EpisodeNum:  i,
			VideoID:     fmt.Sprintf("s2Only%05d", i),
			Title:       fmt.Sprintf("Some Show - Episode %02d (S2E%02d) [English Sub]", i, i),
			SeasonNum:   2,
			SeasonEpNum: i,
			OverallNum:  i,
		})
	}
	groups := DistributeEpisodes(eps, parts)
	if len(groups) != 1 || groups[0].PartID != "p2" || len(groups[0].Episodes) != 12 {
		t.Fatalf("expected standalone S2 playlist to map only to p2 (12 eps), got %+v", groups)
	}
}

func TestDistributeEpisodes_BlocksMinorCrossSeasonSpillover(t *testing.T) {
	// Assassination Classroom S1 (22 eps) + 3 extra specials numbered 23-25 must NOT
	// spill into Season 2 (25 eps, coverage floor = 7).
	parts := []PartInfo{
		{ID: "s1", Label: "Season 1", Order: 0, Total: intPtr(22)},
		{ID: "s2", Label: "Season 2", Order: 1, Total: intPtr(25)},
	}
	var eps []Episode
	for i := 1; i <= 25; i++ {
		eps = append(eps, Episode{
			EpisodeNum: i,
			VideoID:    fmt.Sprintf("assCl%06d", i),
			Title:      fmt.Sprintf("Assassination Classroom - Episode %02d [English Sub]", i),
			OverallNum: i,
		})
	}
	groups := DistributeEpisodes(eps, parts)
	if len(groups) != 1 || groups[0].PartID != "s1" || len(groups[0].Episodes) != 22 {
		t.Fatalf("expected minor spillover into s2 blocked, got %+v", groups)
	}
}
