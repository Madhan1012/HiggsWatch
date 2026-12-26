package youtube

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"higgswatch/internal/lookup"
)

// ErrRateLimited is returned when YouTube responds with HTTP 429 or a /sorry/index redirect.
var ErrRateLimited = errors.New("youtube rate limited or anti-bot redirect")

// OfficialChannel describes a verified official anime YouTube channel.
type OfficialChannel struct {
	ID              string
	Name            string
	Tier            int  // 1=Muse Asia, 2=Ani-One Asia, 3=Muse India, 4=Ani-One India
	IndiaFallback   bool
	PreferFlatView1 bool // Ani-One Asia default /playlists tab is shelf-structured
}

// VerifiedOfficialChannels lists the allowed official channels in priority order.
// Excluded dub/non-English regional channels are never listed here.
var VerifiedOfficialChannels = []OfficialChannel{
	{ID: "UCGbshtvS9t-8CW11W7TooQg", Name: "Muse Asia", Tier: 1},
	{ID: "UC0wNSTMWIL3qaorLx0jie6A", Name: "Ani-One Asia", Tier: 2, PreferFlatView1: true},
	{ID: "UCYYhAzgWuxPauRXdPpLAX3Q", Name: "Muse India", Tier: 3, IndiaFallback: true},
	{ID: "UC67pLBZ_z4Gd46t6mW7uHjA", Name: "Ani-One India", Tier: 4, IndiaFallback: true},
}

// ActiveChannels returns the enabled channels respecting includeIndia.
func ActiveChannels(includeIndia bool) []OfficialChannel {
	out := make([]OfficialChannel, 0, len(VerifiedOfficialChannels))
	for _, ch := range VerifiedOfficialChannels {
		if ch.IndiaFallback && !includeIndia {
			continue
		}
		out = append(out, ch)
	}
	return out
}

// CatalogPlaylist is one normalized, non-dub playlist discovered from an official channel.
type CatalogPlaylist struct {
	PlaylistID   string
	ChannelID    string
	ChannelName  string
	ChannelTier  int
	RawTitle     string
	CleanTitle   string
	AltTitle     string
	SeasonHint   *int
	IsMega       bool
	FirstVideoID string
	VideoCount   int
	HasEnTag     bool
	Ep1Status    string
	VerifiedAt   string
}

// CatalogSyncOptions controls incremental vs full channel pagination.
type CatalogSyncOptions struct {
	Incremental bool
	ExistingIDs map[string]bool
}

// NormalizedPlaylist holds the parsed metadata from a raw playlist title.
type NormalizedPlaylist struct {
	CleanTitle string
	AltTitle   string
	SeasonHint *int
	IsMega     bool
	HasEnTag   bool
}

const (
	defaultCatalogMaxPages = 15
	defaultCatalogPace     = 3500 * time.Millisecond // >= 3.5s anti-ban pacing, strictly concurrency = 1
)

var (
	reInnertubeKey = regexp.MustCompile(`"INNERTUBE_API_KEY":"([^"]+)"`)
	reClientVer    = regexp.MustCompile(`"INNERTUBE_CLIENT_VERSION":"([^"]+)"`)
	reVideoCount   = regexp.MustCompile(`(\d+)`)

	// Negative denylist for dubs, non-English languages, members-only, and non-episode clips.
	reRejectedPhrase = regexp.MustCompile(`(?i)\b(?:english\s+dub|chinese\s+dub|hindi|tamil|telugu|malayalam|kannada|bangla|marathi|mandarin|cantonese|indonesian|bahasa|thai|vietnamese|tagalog|ultra|members?\s+only|pv|trailer|teaser|clips?|highlight|marathon|compilation|explained|opening|ending|op|ed|ost|reaction)\b`)
	reAnyDub         = regexp.MustCompile(`(?i)\bdub\b`)
	reJPDub          = regexp.MustCompile(`(?i)\b(?:jp|japanese)\s+dub\b`)

	// Positive English subtitle tags.
	reEnSubTag = regexp.MustCompile(`(?i)(?:english\s+sub|en\s+sub|eng\s+sub|multi-?sub|en\s+sub\s*/\s*jp\s+dub)`)

	// Mega-playlist markers.
	reMegaTag = regexp.MustCompile(`(?i)(?:full\s+series|all\s+seasons|season\s*1\s*[-–~]\s*\d|s1\s*[-–~]\s*s?\d)`)

	// Season hint extraction patterns.
	reSeasonWord   = regexp.MustCompile(`(?i)\bseason\s*[-:]?\s*(\d{1,2})\b`)
	reSeasonOrd    = regexp.MustCompile(`(?i)\b(\d{1,2})(?:nd|rd|th)\s+season\b`)
	reSeasonShort  = regexp.MustCompile(`(?i)(?:^|[\s(\[|/\-])S(\d{1,2})(?:$|[\s)\]|/\-])`)
	rePartCour     = regexp.MustCompile(`(?i)\b(?:part|cour)\s*(\d{1,2})\b`)
	reRomanSeason  = regexp.MustCompile(`(?:^|\s)(II|III|IV|V)(?:$|[\s)\]|/\-:,!])`)
	reSequelX      = regexp.MustCompile(`\s+X(?:$|[\s\[\(|])`)
	reSeasonDate   = regexp.MustCompile(`(?i)\[\s*20\d{2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s*\]`)
	reBracketTags  = regexp.MustCompile(`(?i)[\[\(]\s*(?:english\s+sub|en\s+sub|eng\s+sub|multi-?sub|full\s+series|all\s+seasons|en\s+sub\s*/\s*jp\s+dub|jp\s+dub|muse\s+(?:in|asia)|ani-?one\s*(?:asia|india)?|s\d{1,2}|season\s*\d{1,2})\s*[\]\)]`)
	reChannelTail  = regexp.MustCompile(`(?i)(?:【[^】]*】|\|\s*muse\s*(?:in|asia)\b|\|\s*ani-?one\s*(?:asia|india)?\b)`)
	reParenAlias   = regexp.MustCompile(`\(([^()]{2,80})\)`)
	reCJK          = regexp.MustCompile(`[\p{Han}\p{Hiragana}\p{Katakana}]+`)
	reMultiSpace   = regexp.MustCompile(`\s+`)
)

// IsRejectedTitle reports whether a playlist or video title matches the dub,
// non-English, members-only, or clip denylist. "JP Dub" / "Japanese Dub" is allowed.
func IsRejectedTitle(raw string) bool {
	s := strings.TrimSpace(raw)
	if s == "" {
		return true
	}
	if reRejectedPhrase.MatchString(s) {
		return true
	}
	// Reject standalone "Dub" unless every occurrence is "JP Dub" or "Japanese Dub".
	if reAnyDub.MatchString(s) {
		stripped := reJPDub.ReplaceAllString(s, "")
		if reAnyDub.MatchString(stripped) {
			return true
		}
	}
	return false
}

// NormalizePlaylistTitle cleans official channel playlist titles and extracts
// alternate parenthetical titles, season hints, mega flags, and EN sub tags.
func NormalizePlaylistTitle(raw string) NormalizedPlaylist {
	hasEn := reEnSubTag.MatchString(raw)
	isMega := reMegaTag.MatchString(raw)

	// Extract season hint from full raw string before stripping segments.
	var seasonHint *int
	if !isMega {
		for _, re := range []*regexp.Regexp{reSeasonWord, reSeasonOrd, reSeasonShort} {
			if m := re.FindStringSubmatch(raw); m != nil {
				if n, err := strconv.Atoi(m[1]); err == nil && n > 0 && n <= 20 {
					v := n
					seasonHint = &v
					break
				}
			}
		}
		if seasonHint == nil {
			if m := rePartCour.FindStringSubmatch(raw); m != nil {
				if n, err := strconv.Atoi(m[1]); err == nil && n > 0 && n <= 20 {
					v := n
					seasonHint = &v
				}
			}
		}
		if seasonHint == nil {
			if m := reRomanSeason.FindStringSubmatch(raw); m != nil {
				switch m[1] {
				case "II":
					v := 2
					seasonHint = &v
				case "III":
					v := 3
					seasonHint = &v
				case "IV":
					v := 4
					seasonHint = &v
				case "V":
					v := 5
					seasonHint = &v
				}
			}
		}
	}

	// Handle bilingual pipe-separated titles (e.g. Ani-One Asia "《ENG》|《ZH》").
	normalizedPipes := strings.ReplaceAll(raw, "｜", "|")
	segments := strings.Split(normalizedPipes, "|")
	bestSeg := raw
	bestLatin := -1
	for _, seg := range segments {
		cleaned := reChannelTail.ReplaceAllString(seg, "")
		cleaned = strings.NewReplacer("《", "", "》", "", "⟪", "", "⟫", "").Replace(cleaned)
		cleaned = strings.TrimSpace(cleaned)
		if cleaned == "" {
			continue
		}
		lower := strings.ToLower(cleaned)
		if strings.HasPrefix(lower, "muse ") || strings.HasPrefix(lower, "ani-one") ||
			reSeasonWord.MatchString(cleaned) && len(cleaned) <= 12 ||
			reSeasonShort.MatchString(cleaned) && len(cleaned) <= 5 {
			continue
		}
		latin := 0
		for _, r := range cleaned {
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
				latin++
			}
		}
		if latin > bestLatin {
			bestLatin = latin
			bestSeg = cleaned
		}
	}

	s := bestSeg
	s = reSeasonDate.ReplaceAllString(s, " ")
	s = reChannelTail.ReplaceAllString(s, " ")
	s = reBracketTags.ReplaceAllString(s, " ")
	s = strings.NewReplacer("《", "", "》", "", "⟪", "", "⟫", "").Replace(s)

	// Extract parenthetical alias (e.g., "School Babysitters (Gakuen Babysitters)").
	altTitle := ""
	if m := reParenAlias.FindStringSubmatch(s); m != nil {
		inner := strings.TrimSpace(m[1])
		if inner != "" && !reEnSubTag.MatchString(inner) && !reMegaTag.MatchString(inner) && !reSeasonShort.MatchString(inner) && !reSeasonWord.MatchString(inner) {
			altTitle = strings.TrimSpace(reMultiSpace.ReplaceAllString(strings.NewReplacer("×", " x ", "✕", " x ").Replace(inner), " "))
			s = strings.Replace(s, m[0], " ", 1)
		}
	}

	// Strip season suffixes from the clean base title.
	s = reSeasonWord.ReplaceAllString(s, " ")
	s = reSeasonOrd.ReplaceAllString(s, " ")
	s = reSeasonShort.ReplaceAllString(s, " ")
	s = rePartCour.ReplaceAllString(s, " ")
	s = reRomanSeason.ReplaceAllString(s, " ")
	if !isMega && seasonHint == nil && reSequelX.MatchString(s) {
		v := 2
		seasonHint = &v
		s = reSequelX.ReplaceAllString(s, " ")
	}
	s = reCJK.ReplaceAllString(s, " ")
	s = strings.NewReplacer("×", " x ", "✕", " x ").Replace(s)
	s = strings.TrimSpace(reMultiSpace.ReplaceAllString(s, " "))
	s = strings.TrimRight(s, " -–—:|/")
	s = strings.TrimLeft(s, " -–—:|/")
	s = strings.TrimSpace(s)

	return NormalizedPlaylist{
		CleanTitle: s,
		AltTitle:   altTitle,
		SeasonHint: seasonHint,
		IsMega:     isMega,
		HasEnTag:   hasEn,
	}
}

// --- Minimal typed JSON structs for streaming catalog extraction -----------

type ytTextRuns struct {
	SimpleText string `json:"simpleText"`
	Content    string `json:"content"`
	Runs       []struct {
		Text string `json:"text"`
	} `json:"runs"`
}

func (t ytTextRuns) String() string {
	if t.SimpleText != "" {
		return t.SimpleText
	}
	if t.Content != "" {
		return t.Content
	}
	if len(t.Runs) == 0 {
		return ""
	}
	var b strings.Builder
	for _, r := range t.Runs {
		b.WriteString(r.Text)
	}
	return b.String()
}

type ytLockupViewModel struct {
	ContentID   string `json:"contentId"`
	ContentType string `json:"contentType"`
	Metadata    struct {
		LockupMetadataViewModel struct {
			Title ytTextRuns `json:"title"`
		} `json:"lockupMetadataViewModel"`
	} `json:"metadata"`
	RendererContext struct {
		CommandContext struct {
			OnTap struct {
				InntertubeCommand struct {
					WatchEndpoint struct {
						VideoID string `json:"videoId"`
					} `json:"watchEndpoint"`
				} `json:"innertubeCommand"`
			} `json:"onTap"`
		} `json:"commandContext"`
	} `json:"rendererContext"`
	ContentImage struct {
		CollectionThumbnailViewModel struct {
			PrimaryThumbnail struct {
				ThumbnailViewModel struct {
					Overlays []struct {
						ThumbnailOverlayBadgeViewModel struct {
							ThumbnailBadges []struct {
								ThumbnailBadgeViewModel struct {
									Text string `json:"text"`
								} `json:"thumbnailBadgeViewModel"`
							} `json:"thumbnailBadges"`
						} `json:"thumbnailOverlayBadgeViewModel"`
					} `json:"overlays"`
				} `json:"thumbnailViewModel"`
			} `json:"primaryThumbnail"`
		} `json:"collectionThumbnailViewModel"`
	} `json:"contentImage"`
}

type ytGridPlaylistRenderer struct {
	PlaylistID          string     `json:"playlistId"`
	Title               ytTextRuns `json:"title"`
	VideoCountShortText ytTextRuns `json:"videoCountShortText"`
	VideoCountText      ytTextRuns `json:"videoCountText"`
	NavigationEndpoint  struct {
		WatchEndpoint struct {
			VideoID string `json:"videoId"`
		} `json:"watchEndpoint"`
	} `json:"navigationEndpoint"`
}

type ytPlaylistRenderer struct {
	PlaylistID         string     `json:"playlistId"`
	Title              ytTextRuns `json:"title"`
	VideoCount         string     `json:"videoCount"`
	NavigationEndpoint struct {
		WatchEndpoint struct {
			VideoID string `json:"videoId"`
		} `json:"watchEndpoint"`
	} `json:"navigationEndpoint"`
}

type ytContinuationItemRenderer struct {
	ContinuationEndpoint struct {
		ContinuationCommand struct {
			Token string `json:"token"`
		} `json:"continuationCommand"`
	} `json:"continuationEndpoint"`
}

type rawCatalogItem struct {
	PlaylistID   string
	Title        string
	FirstVideoID string
	VideoCount   int
}

func parseVideoCount(s string) int {
	m := reVideoCount.FindStringSubmatch(strings.ReplaceAll(s, ",", ""))
	if m == nil {
		return 0
	}
	n, _ := strconv.Atoi(m[1])
	return n
}

// skipJSONValue consumes one complete JSON value from dec without allocating.
func skipJSONValue(dec *json.Decoder) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	delim, ok := tok.(json.Delim)
	if !ok {
		return nil
	}
	depth := 1
	for depth > 0 {
		t, err := dec.Token()
		if err != nil {
			return err
		}
		if d, ok := t.(json.Delim); ok {
			switch d {
			case '{', '[':
				depth++
			case '}', ']':
				depth--
			}
		}
	}
	_ = delim
	return nil
}

// streamCatalogJSON streams a ytInitialData or /youtubei/v1/browse JSON byte
// slice with minimal heap allocation (zero map[string]any for the full tree),
// extracting playlist entries and continuation tokens.
func streamCatalogJSON(data []byte) ([]rawCatalogItem, []string, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	var items []rawCatalogItem
	var conts []string
	seenID := map[string]bool{}
	seenCont := map[string]bool{}

	var walk func() error
	walk = func() error {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		delim, ok := tok.(json.Delim)
		if !ok {
			return nil
		}
		switch delim {
		case '[':
			for dec.More() {
				if err := walk(); err != nil {
					return err
				}
			}
			_, err := dec.Token() // ']'
			return err
		case '{':
			for dec.More() {
				ktok, err := dec.Token()
				if err != nil {
					return err
				}
				key, _ := ktok.(string)
				switch key {
				case "lockupViewModel":
					var lv ytLockupViewModel
					if err := dec.Decode(&lv); err != nil {
						return err
					}
					if strings.Contains(lv.ContentType, "PLAYLIST") && validPlaylistID(lv.ContentID) && !seenID[lv.ContentID] {
						title := strings.TrimSpace(lv.Metadata.LockupMetadataViewModel.Title.String())
						if title != "" {
							vc := 0
							for _, ov := range lv.ContentImage.CollectionThumbnailViewModel.PrimaryThumbnail.ThumbnailViewModel.Overlays {
								for _, b := range ov.ThumbnailOverlayBadgeViewModel.ThumbnailBadges {
									if n := parseVideoCount(b.ThumbnailBadgeViewModel.Text); n > 0 {
										vc = n
										break
									}
								}
								if vc > 0 {
									break
								}
							}
							vid := lv.RendererContext.CommandContext.OnTap.InntertubeCommand.WatchEndpoint.VideoID
							if !validVideoID(vid) {
								vid = ""
							}
							seenID[lv.ContentID] = true
							items = append(items, rawCatalogItem{
								PlaylistID:   lv.ContentID,
								Title:        title,
								FirstVideoID: vid,
								VideoCount:   vc,
							})
						}
					}
				case "gridPlaylistRenderer":
					var gp ytGridPlaylistRenderer
					if err := dec.Decode(&gp); err != nil {
						return err
					}
					if validPlaylistID(gp.PlaylistID) && !seenID[gp.PlaylistID] {
						title := strings.TrimSpace(gp.Title.String())
						if title != "" {
							vc := parseVideoCount(gp.VideoCountShortText.String())
							if vc == 0 {
								vc = parseVideoCount(gp.VideoCountText.String())
							}
							vid := gp.NavigationEndpoint.WatchEndpoint.VideoID
							if !validVideoID(vid) {
								vid = ""
							}
							seenID[gp.PlaylistID] = true
							items = append(items, rawCatalogItem{
								PlaylistID:   gp.PlaylistID,
								Title:        title,
								FirstVideoID: vid,
								VideoCount:   vc,
							})
						}
					}
				case "playlistRenderer":
					var pr ytPlaylistRenderer
					if err := dec.Decode(&pr); err != nil {
						return err
					}
					if validPlaylistID(pr.PlaylistID) && !seenID[pr.PlaylistID] {
						title := strings.TrimSpace(pr.Title.String())
						if title != "" {
							vid := pr.NavigationEndpoint.WatchEndpoint.VideoID
							if !validVideoID(vid) {
								vid = ""
							}
							seenID[pr.PlaylistID] = true
							items = append(items, rawCatalogItem{
								PlaylistID:   pr.PlaylistID,
								Title:        title,
								FirstVideoID: vid,
								VideoCount:   parseVideoCount(pr.VideoCount),
							})
						}
					}
				case "continuationItemRenderer":
					var ci ytContinuationItemRenderer
					if err := dec.Decode(&ci); err != nil {
						return err
					}
					tok := strings.TrimSpace(ci.ContinuationEndpoint.ContinuationCommand.Token)
					if tok != "" && !seenCont[tok] {
						seenCont[tok] = true
						conts = append(conts, tok)
					}
				case "responseContext", "topbar", "trackingParams", "loggingDirectives", "frameworkUpdates", "microformat", "header", "metadata":
					// Skip heavy non-playlist subtrees without recursing.
					if err := skipJSONValue(dec); err != nil {
						return err
					}
				default:
					if err := walk(); err != nil {
						return err
					}
				}
			}
			_, err := dec.Token() // '}'
			return err
		}
		return nil
	}

	if err := walk(); err != nil && !errors.Is(err, io.EOF) {
		return items, conts, err
	}
	return items, conts, nil
}

// ParseChannelCatalogHTML extracts playlists, continuation tokens, and
// Innertube client credentials from a channel /playlists HTML page.
func ParseChannelCatalogHTML(html []byte) (items []rawCatalogItem, conts []string, apiKey, clientVer string, err error) {
	if m := reInnertubeKey.FindSubmatch(html); m != nil {
		apiKey = string(m[1])
	}
	clientVer = "2.20240501.00.00"
	if m := reClientVer.FindSubmatch(html); m != nil {
		clientVer = string(m[1])
	}
	js, err := ExtractYtInitialJSON(html)
	if err != nil {
		return nil, nil, apiKey, clientVer, err
	}
	items, conts, err = streamCatalogJSON(js)
	return items, conts, apiKey, clientVer, err
}

func (c *Client) paceCatalog(ctx context.Context) error {
	d := c.catalogPace
	if d <= 0 {
		return nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func (c *Client) fetchChecked(ctx context.Context, rawURL string) ([]byte, error) {
	if c.catalogPace > 0 {
		if err := lookup.SharedLimiter("youtube").Wait(ctx); err != nil {
			return nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	req.Header.Set("Cookie", "CONSENT=YES+cb; SOCS=CAI")
	resp, err := c.http.Do(req)
	if err != nil {
		if strings.Contains(err.Error(), "/sorry/index") || strings.Contains(err.Error(), "consent.youtube.com") {
			return nil, ErrRateLimited
		}
		return nil, err
	}
	defer resp.Body.Close()
	if resp.Request != nil && resp.Request.URL != nil &&
		(strings.Contains(resp.Request.URL.Path, "/sorry/index") ||
			strings.Contains(resp.Request.URL.Host, "consent.youtube.com")) {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, ErrRateLimited
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusForbidden {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, ErrRateLimited
	}
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, fmt.Errorf("youtube fetch %s: HTTP %d", rawURL, resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
}

func (c *Client) postBrowseContinuation(ctx context.Context, apiKey, clientVer, token string) ([]byte, error) {
	if c.catalogPace > 0 {
		if err := lookup.SharedLimiter("youtube").Wait(ctx); err != nil {
			return nil, err
		}
	}
	payload := struct {
		Context struct {
			Client struct {
				ClientName    string `json:"clientName"`
				ClientVersion string `json:"clientVersion"`
				HL            string `json:"hl"`
				GL            string `json:"gl"`
			} `json:"client"`
		} `json:"context"`
		Continuation string `json:"continuation"`
	}{Continuation: token}
	payload.Context.Client.ClientName = "WEB"
	payload.Context.Client.ClientVersion = clientVer
	payload.Context.Client.HL = "en"
	payload.Context.Client.GL = "IN"

	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	u := c.base + "/youtubei/v1/browse?key=" + url.QueryEscape(apiKey)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Cookie", "CONSENT=YES+cb; SOCS=CAI")
	resp, err := c.http.Do(req)
	if err != nil {
		if strings.Contains(err.Error(), "/sorry/index") || strings.Contains(err.Error(), "consent.youtube.com") {
			return nil, ErrRateLimited
		}
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusForbidden {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, ErrRateLimited
	}
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, fmt.Errorf("youtube browse POST: HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBodyBytes))
}

// FetchChannelCatalog fetches, paginates, filters, and normalizes playlists
// from one official YouTube channel using minimal typed decoders.
func (c *Client) FetchChannelCatalog(ctx context.Context, ch OfficialChannel) ([]CatalogPlaylist, error) {
	return c.FetchChannelCatalogWithOpts(ctx, ch, CatalogSyncOptions{})
}

// FetchChannelCatalogWithOpts fetches playlists from one official YouTube channel.
// When opts.Incremental is true and opts.ExistingIDs is non-empty, pagination stops
// as soon as a full page of already-cached playlist IDs is reached.
func (c *Client) FetchChannelCatalogWithOpts(ctx context.Context, ch OfficialChannel, opts CatalogSyncOptions) ([]CatalogPlaylist, error) {
	maxPages := c.catalogMaxPages
	if maxPages <= 0 {
		maxPages = defaultCatalogMaxPages
	}

	var firstItems []rawCatalogItem
	var queue []string
	var apiKey, clientVer string

	fetchPage1 := func(pageURL string) ([]rawCatalogItem, []string, string, string, error) {
		body, err := c.fetchChecked(ctx, pageURL)
		if err != nil {
			return nil, nil, "", "", err
		}
		items, conts, key, ver, perr := ParseChannelCatalogHTML(body)
		body = nil
		debug.FreeOSMemory()
		return items, conts, key, ver, perr
	}

	if ch.PreferFlatView1 {
		u1 := c.base + "/channel/" + url.PathEscape(ch.ID) + "/playlists?view=1"
		items, conts, key, ver, err := fetchPage1(u1)
		if err != nil {
			return nil, err
		}
		firstItems, queue, apiKey, clientVer = items, conts, key, ver
		// If flat view returned < 10 playlists, fall back to default /playlists tab.
		if len(firstItems) < 10 {
			if err := c.paceCatalog(ctx); err != nil {
				return nil, err
			}
			uFallback := c.base + "/channel/" + url.PathEscape(ch.ID) + "/playlists"
			if fbItems, fbConts, fbKey, fbVer, fbErr := fetchPage1(uFallback); fbErr == nil {
				firstItems = append(firstItems, fbItems...)
				queue = append(queue, fbConts...)
				if apiKey == "" {
					apiKey = fbKey
				}
				if fbVer != "" {
					clientVer = fbVer
				}
			}
		}
	} else {
		u := c.base + "/channel/" + url.PathEscape(ch.ID) + "/playlists"
		items, conts, key, ver, err := fetchPage1(u)
		if err != nil {
			return nil, err
		}
		firstItems, queue, apiKey, clientVer = items, conts, key, ver
	}

	seenPlaylist := map[string]bool{}
	out := make([]CatalogPlaylist, 0, len(firstItems))
	addItems := func(raws []rawCatalogItem) {
		for _, r := range raws {
			if seenPlaylist[r.PlaylistID] {
				continue
			}
			seenPlaylist[r.PlaylistID] = true
			if IsRejectedTitle(r.Title) {
				continue
			}
			norm := NormalizePlaylistTitle(r.Title)
			if norm.CleanTitle == "" {
				continue
			}
			out = append(out, CatalogPlaylist{
				PlaylistID:   r.PlaylistID,
				ChannelID:    ch.ID,
				ChannelName:  ch.Name,
				ChannelTier:  ch.Tier,
				RawTitle:     r.Title,
				CleanTitle:   norm.CleanTitle,
				AltTitle:     norm.AltTitle,
				SeasonHint:   norm.SeasonHint,
				IsMega:       norm.IsMega,
				FirstVideoID: r.FirstVideoID,
				VideoCount:   r.VideoCount,
				HasEnTag:     norm.HasEnTag,
			})
		}
	}
	allKnown := func(raws []rawCatalogItem) bool {
		if !opts.Incremental || len(opts.ExistingIDs) == 0 || len(raws) == 0 {
			return false
		}
		for _, r := range raws {
			if !opts.ExistingIDs[r.PlaylistID] {
				return false
			}
		}
		return true
	}

	addItems(firstItems)
	if allKnown(firstItems) {
		return out, nil
	}

	seenToken := map[string]bool{}
	pages := 1
	for len(queue) > 0 && pages < maxPages && apiKey != "" {
		tok := queue[0]
		queue = queue[1:]
		if tok == "" || seenToken[tok] {
			continue
		}
		seenToken[tok] = true
		if err := c.paceCatalog(ctx); err != nil {
			return out, err
		}
		body, err := c.postBrowseContinuation(ctx, apiKey, clientVer, tok)
		if err != nil {
			if errors.Is(err, ErrRateLimited) {
				return nil, err
			}
			// Non-rate-limit continuation error: stop paginating cleanly.
			break
		}
		items, nextConts, _ := streamCatalogJSON(body)
		body = nil
		debug.FreeOSMemory()
		pages++
		addItems(items)
		if allKnown(items) {
			break
		}
		for _, nt := range nextConts {
			if !seenToken[nt] {
				queue = append(queue, nt)
			}
		}
	}
	return out, nil
}
