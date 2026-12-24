package scanner

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"higgswatch/internal/lookup"
	"higgswatch/internal/models"
	"higgswatch/internal/service"
)

// ReviewItem is a pending low-confidence / unmatched item stored in scanner_review_queue.
type ReviewItem struct {
	MediaID    string              `json:"mediaId"`
	Title      string              `json:"title"`
	Category   models.MainCategory `json:"category"`
	SectionID  string              `json:"sectionId"`
	QueryUsed  string              `json:"queryUsed"`
	Candidates []lookup.Candidate  `json:"candidates"`
	UpdatedAt  string              `json:"updatedAt"`
}

func (s *Scanner) upsertReviewQueue(mediaID, queryUsed string, candidates []lookup.Candidate) {
	if len(candidates) > 3 {
		candidates = candidates[:3]
	}
	raw, err := json.Marshal(candidates)
	if err != nil {
		raw = []byte("[]")
	}
	_, _ = s.db.Exec(`
		INSERT INTO scanner_review_queue (media_id, query_used, candidates_json, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(media_id) DO UPDATE SET
			query_used = excluded.query_used,
			candidates_json = excluded.candidates_json,
			updated_at = excluded.updated_at
	`, mediaID, queryUsed, string(raw), models.NowISO())
}

// ListReviewQueue returns all pending review items joined with live media metadata.
func (s *Scanner) ListReviewQueue() ([]ReviewItem, error) {
	rows, err := s.db.Query(`
		SELECT q.media_id, m.title, m.category, m.section_id, q.query_used, q.candidates_json, q.updated_at
		FROM scanner_review_queue q
		JOIN media m ON m.id = q.media_id
		ORDER BY q.updated_at DESC, m.title ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []ReviewItem{}
	for rows.Next() {
		var it ReviewItem
		var cat, rawCands string
		if err := rows.Scan(&it.MediaID, &it.Title, &cat, &it.SectionID, &it.QueryUsed, &rawCands, &it.UpdatedAt); err != nil {
			return nil, err
		}
		it.Category = models.MainCategory(cat)
		it.Candidates = []lookup.Candidate{}
		_ = json.Unmarshal([]byte(rawCands), &it.Candidates)
		out = append(out, it)
	}
	return out, rows.Err()
}

// SearchReviewCandidates runs a user-edited query for a review item without modifying the DB.
func (s *Scanner) SearchReviewCandidates(ctx context.Context, mediaID, query string) ([]lookup.Candidate, error) {
	entry, err := s.svc.GetMedia(mediaID)
	if err != nil {
		return nil, err
	}
	cfg := s.loadConfig()
	opts := lookup.QueryOptions{
		Priority:   splitPriority(cfg.CoverSourcePriority[string(entry.Category)]),
		PreferVol1: cfg.MangaDexPreferVol1,
	}
	q := strings.TrimSpace(query)
	if q == "" {
		q = entry.Title
	}
	results, err := s.lookup.SearchWithOptions(ctx, entry.Category, q, opts)
	if err != nil {
		return nil, err
	}
	if len(results) > 5 {
		results = results[:5]
	}
	return results, nil
}

// DismissReview removes an item from scanner_review_queue without altering media.
func (s *Scanner) DismissReview(mediaID string) error {
	_, err := s.db.Exec(`DELETE FROM scanner_review_queue WHERE media_id = ?`, mediaID)
	return err
}

// ResolveReviewInput defines payload for POST /api/v1/scanner/review/{mediaId}/resolve.
type ResolveReviewInput struct {
	Provider        string       `json:"provider"`
	ExternalID      string       `json:"externalId"`
	FixDisplayTitle bool         `json:"fixDisplayTitle"`
	Fields          *FieldConfig `json:"fields"`
}

// ResolveReview pins the chosen external ID, applies selected fields non-destructively,
// optionally fixes display title, clears review queue entry, and returns the updated entry.
func (s *Scanner) ResolveReview(ctx context.Context, mediaID string, in ResolveReviewInput) (models.MediaEntry, error) {
	entry, err := s.svc.GetMedia(mediaID)
	if err != nil {
		return models.MediaEntry{}, err
	}
	cfg := s.loadConfig()
	fields := cfg.Fields
	if in.Fields != nil {
		fields = *in.Fields
		if fields.UpdateAll {
			fields = AllFieldsEnabled()
		}
	}

	detail, err := s.lookup.GetDetailWithOptions(ctx, entry.Category, in.Provider, in.ExternalID, lookup.QueryOptions{
		PreferVol1: cfg.MangaDexPreferVol1,
	})
	if err != nil {
		return models.MediaEntry{}, err
	}

	updated, _, err := s.applyDetailToEntry(entry, detail, fields, cfg.ForceOverwriteManual || s.overrideForce, in.FixDisplayTitle)
	if err != nil {
		return models.MediaEntry{}, err
	}
	_, _ = s.db.Exec(`DELETE FROM scanner_review_queue WHERE media_id = ?`, mediaID)
	return updated, nil
}

func (s *Scanner) pinIDPatch(patch *service.UpdateMediaInput, provider, extID string) {
	switch strings.ToLower(provider) {
	case "anilist":
		if id, err := strconv.Atoi(extID); err == nil && id > 0 {
			patch.AniListID = &id
		}
	case "mangadex":
		if strings.TrimSpace(extID) != "" {
			id := strings.TrimSpace(extID)
			patch.MangaDexID = &id
		}
	case "tmdb":
		if id, err := strconv.Atoi(extID); err == nil && id > 0 {
			patch.TMDBID = &id
		}
	}
}
