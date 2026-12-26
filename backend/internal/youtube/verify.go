package youtube

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"runtime/debug"
	"strings"
)

// VerifyVerdict is the outcome of Episode 1 watch-page verification.
type VerifyVerdict string

const (
	VerdictVerified   VerifyVerdict = "verified"
	VerdictASRPending VerifyVerdict = "asr_pending"
	VerdictRejected   VerifyVerdict = "rejected"
)

// VerifyResult captures playability and JP audio + ENG sub verification signals.
type VerifyResult struct {
	Verdict           VerifyVerdict
	Reason            string
	PlayabilityStatus string
	VideoTitle        string
	HasJaASR          bool
	HasManualEnSub    bool
	HasJPSubTag       bool
}

// Minimal typed struct for ytInitialPlayerResponse — skips all unused fields
// (streamingData, storyboards, playerConfig, etc.) to keep RAM minimal.
type ytPlayerResponse struct {
	PlayabilityStatus struct {
		Status string `json:"status"`
		Reason string `json:"reason"`
	} `json:"playabilityStatus"`
	VideoDetails struct {
		Title string `json:"title"`
	} `json:"videoDetails"`
	Captions struct {
		PlayerCaptionsTracklistRenderer struct {
			CaptionTracks []struct {
				LanguageCode string `json:"languageCode"`
				Kind         string `json:"kind"`
				VssID        string `json:"vssId"`
			} `json:"captionTracks"`
		} `json:"playerCaptionsTracklistRenderer"`
	} `json:"captions"`
}

var nonJaASRLangs = []string{"en", "hi", "ta", "te", "ml", "kn", "zh", "id", "th", "vi", "tl"}

func isLangPrefix(code, prefix string) bool {
	c := strings.ToLower(strings.TrimSpace(code))
	return c == prefix || strings.HasPrefix(c, prefix+"-") || strings.HasPrefix(c, prefix+"_")
}

// ParsePlayerResponseForVerify decodes ytInitialPlayerResponse from a watch
// page HTML body using minimal typed structs and evaluates playability +
// JP audio + ENG sub signals.
func ParsePlayerResponseForVerify(html []byte, playlistHasEnTag bool) (VerifyResult, error) {
	return ParsePlayerResponseForVerifyWithOpts(html, playlistHasEnTag, false)
}

// ParsePlayerResponseForVerifyWithOpts decodes ytInitialPlayerResponse and
// evaluates playability + JP audio + ENG sub signals. When burnedInEnSub is
// true (e.g. Muse Asia, which hard-subs English directly into the video),
// ja ASR + playability OK + clean denylist passes without requiring a soft
// English caption track or literal "[English Sub]" title tag.
func ParsePlayerResponseForVerifyWithOpts(html []byte, playlistHasEnTag, burnedInEnSub bool) (VerifyResult, error) {
	js, err := extractBalancedJSON(html, []byte("var ytInitialPlayerResponse ="), []byte("ytInitialPlayerResponse ="))
	if err != nil {
		return VerifyResult{}, err
	}
	var pr ytPlayerResponse
	if err := json.Unmarshal(js, &pr); err != nil {
		return VerifyResult{}, fmt.Errorf("ytInitialPlayerResponse JSON: %w", err)
	}

	status := strings.TrimSpace(pr.PlayabilityStatus.Status)
	title := strings.TrimSpace(pr.VideoDetails.Title)
	res := VerifyResult{
		PlayabilityStatus: status,
		VideoTitle:        title,
	}

	// 1. Playability gate: require OK (drop UNPLAYABLE, geo-blocks, LOGIN_REQUIRED / ULTRA).
	if status != "OK" {
		res.Verdict = VerdictRejected
		reason := strings.TrimSpace(pr.PlayabilityStatus.Reason)
		if reason == "" {
			reason = status
		}
		res.Reason = "unplayable:" + reason
		return res, nil
	}

	// 2. Re-run negative dub/non-English/clip denylist on Ep 1 title.
	if IsRejectedTitle(title) {
		res.Verdict = VerdictRejected
		res.Reason = "rejected_ep1_title"
		return res, nil
	}

	// 3. Evaluate captionTracks + title tags (never streamingData.audioTrack).
	tracks := pr.Captions.PlayerCaptionsTracklistRenderer.CaptionTracks
	var hasJaASR, hasNonJaASR, hasManualEnSub bool
	for _, tr := range tracks {
		lc := strings.ToLower(strings.TrimSpace(tr.LanguageCode))
		kind := strings.ToLower(strings.TrimSpace(tr.Kind))
		if kind == "asr" {
			if isLangPrefix(lc, "ja") {
				hasJaASR = true
			} else {
				for _, bad := range nonJaASRLangs {
					if isLangPrefix(lc, bad) {
						hasNonJaASR = true
						break
					}
				}
			}
		} else if isLangPrefix(lc, "en") {
			hasManualEnSub = true
		}
	}

	hasJPSubTag := playlistHasEnTag || burnedInEnSub || reEnSubTag.MatchString(title) || strings.Contains(title, "日語原聲")
	res.HasJaASR = hasJaASR
	res.HasManualEnSub = hasManualEnSub
	res.HasJPSubTag = hasJPSubTag

	if hasNonJaASR && !hasJaASR {
		res.Verdict = VerdictRejected
		res.Reason = "non_ja_audio_asr"
		return res, nil
	}
	if hasJaASR && (hasManualEnSub || hasJPSubTag) {
		res.Verdict = VerdictVerified
		res.Reason = "verified"
		return res, nil
	}
	if len(tracks) == 0 && hasJPSubTag {
		res.Verdict = VerdictASRPending
		res.Reason = "asr_pending"
		return res, nil
	}

	res.Verdict = VerdictRejected
	res.Reason = "unverified_audio_or_sub"
	return res, nil
}

// VerifyFirstEpisode fetches the Episode 1 watch page and verifies India
// playability + JP audio + ENG sub signals with bounded memory.
func (c *Client) VerifyFirstEpisode(ctx context.Context, videoID string, playlistHasEnTag bool) (VerifyResult, error) {
	return c.VerifyFirstEpisodeWithOpts(ctx, videoID, playlistHasEnTag, false)
}

// VerifyFirstEpisodeWithOpts fetches the Episode 1 watch page and verifies
// playability + JP audio + ENG sub signals, honoring burnedInEnSub for Muse Asia.
func (c *Client) VerifyFirstEpisodeWithOpts(ctx context.Context, videoID string, playlistHasEnTag, burnedInEnSub bool) (VerifyResult, error) {
	if !validVideoID(videoID) {
		return VerifyResult{}, fmt.Errorf("invalid video ID %q", videoID)
	}
	u := c.base + "/watch?v=" + url.QueryEscape(videoID)
	body, err := c.fetchChecked(ctx, u)
	if err != nil {
		return VerifyResult{}, err
	}
	res, perr := ParsePlayerResponseForVerifyWithOpts(body, playlistHasEnTag, burnedInEnSub)
	body = nil
	debug.FreeOSMemory()
	return res, perr
}

// PlayabilityCheckResult is a lightweight playability-only outcome used for
// Episode 2 paywall/ULTRA spot-checks and license-alive probes.
type PlayabilityCheckResult struct {
	Playable      bool
	Status        string
	Reason        string
	IsMembersOnly bool
}

// ParsePlayabilityOnly decodes playabilityStatus from a watch-page HTML body.
func ParsePlayabilityOnly(html []byte) (PlayabilityCheckResult, error) {
	js, err := extractBalancedJSON(html, []byte("var ytInitialPlayerResponse ="), []byte("ytInitialPlayerResponse ="))
	if err != nil {
		return PlayabilityCheckResult{}, err
	}
	var pr struct {
		PlayabilityStatus struct {
			Status string `json:"status"`
			Reason string `json:"reason"`
		} `json:"playabilityStatus"`
	}
	if err := json.Unmarshal(js, &pr); err != nil {
		return PlayabilityCheckResult{}, fmt.Errorf("ytInitialPlayerResponse JSON: %w", err)
	}
	status := strings.TrimSpace(pr.PlayabilityStatus.Status)
	reason := strings.TrimSpace(pr.PlayabilityStatus.Reason)
	lower := strings.ToLower(status + " " + reason)
	isMembers := strings.Contains(lower, "member") || strings.Contains(lower, "ultra") ||
		strings.Contains(lower, "join this channel") || status == "LOGIN_REQUIRED"
	return PlayabilityCheckResult{
		Playable:      status == "OK",
		Status:        status,
		Reason:        reason,
		IsMembersOnly: isMembers,
	}, nil
}

// CheckVideoPlayable fetches a watch page and verifies playabilityStatus == "OK".
func (c *Client) CheckVideoPlayable(ctx context.Context, videoID string) (PlayabilityCheckResult, error) {
	if !validVideoID(videoID) {
		return PlayabilityCheckResult{}, fmt.Errorf("invalid video ID %q", videoID)
	}
	u := c.base + "/watch?v=" + url.QueryEscape(videoID)
	body, err := c.fetchChecked(ctx, u)
	if err != nil {
		return PlayabilityCheckResult{}, err
	}
	res, perr := ParsePlayabilityOnly(body)
	body = nil
	debug.FreeOSMemory()
	return res, perr
}
