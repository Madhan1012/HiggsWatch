package artwork

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"strings"
)

const (
	MaxHeaderFetchBytes = 128 * 1024 // 128 KiB hard cap
	RangeHeaderValue    = "bytes=0-65535"
)

// ApprovedCDNHosts is the strict hard-coded 4-domain CDN allow-list.
var ApprovedCDNHosts = map[string]bool{
	"s4.anilist.co":        true,
	"uploads.mangadex.org": true,
	"image.tmdb.org":       true,
	"assets.fanart.tv":     true,
}

// HostToSource maps each approved CDN host to its canonical provenance tag.
var HostToSource = map[string]string{
	"s4.anilist.co":        "anilist",
	"uploads.mangadex.org": "mangadex",
	"image.tmdb.org":       "tmdb",
	"assets.fanart.tv":     "fanart",
}

// Kind identifies whether an image is validated as a portrait cover or landscape banner.
type Kind string

const (
	KindPortraitCover Kind = "portrait_cover"
	KindHeroBanner    Kind = "hero_banner"
)

// Validation errors.
var (
	ErrDisallowedHost   = errors.New("image host is not on approved CDN allow-list")
	ErrInsecureScheme   = errors.New("image URL must use https://")
	ErrForbiddenSource  = errors.New("image URL matches forbidden chapter/still/thumb source")
	ErrInvalidMIME      = errors.New("unsupported image MIME type")
	ErrInvalidGeometry  = errors.New("image dimensions do not match required orientation or quality")
	ErrUnreadableHeader = errors.New("could not decode image dimensions from header bytes")
)

// SourceForURL returns the canonical provider source for an approved CDN URL, or "" if unknown.
func SourceForURL(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return ""
	}
	return HostToSource[strings.ToLower(u.Hostname())]
}

// ValidateURL checks HTTPS scheme, the strict 4-domain CDN allow-list,
// and blocks forbidden MangaDex @home chapter URLs and TMDb/Fanart stills/thumbs.
func ValidateURL(rawURL string, allowTestHosts map[string]bool) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", ErrInsecureScheme
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid image URL: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	host := strings.ToLower(u.Hostname())
	isTestHost := allowTestHosts != nil && allowTestHosts[host]

	if scheme != "https" && !(isTestHost && scheme == "http") {
		return "", ErrInsecureScheme
	}
	if !ApprovedCDNHosts[host] && !isTestHost {
		return "", fmt.Errorf("%w: %s", ErrDisallowedHost, host)
	}

	lowerPath := strings.ToLower(u.Path)
	// Hard-reject MangaDex @home chapter page paths.
	if host == "uploads.mangadex.org" {
		if strings.Contains(lowerPath, "/data/") || strings.Contains(lowerPath, "/data-saver/") {
			return "", fmt.Errorf("%w: mangadex chapter image path", ErrForbiddenSource)
		}
		if !strings.HasPrefix(lowerPath, "/covers/") {
			return "", fmt.Errorf("%w: mangadex URL must be under /covers/", ErrForbiddenSource)
		}
	}
	// Hard-reject common episode still / thumb naming.
	if strings.Contains(lowerPath, "/tvthumb/") ||
		strings.Contains(lowerPath, "/seasonthumb/") ||
		strings.Contains(lowerPath, "/stills/") {
		return "", fmt.Errorf("%w: forbidden thumb/still path", ErrForbiddenSource)
	}

	return u.String(), nil
}

// IsForbiddenFanartField returns true for Fanart.tv fields forbidden as cover/banner sources.
func IsForbiddenFanartField(field string) bool {
	switch strings.ToLower(strings.TrimSpace(field)) {
	case "tvthumb", "seasonthumb", "moviethumb", "hdmoviethumb", "characterart", "clearart":
		return true
	default:
		return false
	}
}

// ValidateDimensions enforces portrait cover or landscape banner geometry rules.
func ValidateDimensions(width, height int, kind Kind) error {
	if width <= 0 || height <= 0 {
		return ErrInvalidGeometry
	}
	ratio := float64(width) / float64(height)
	switch kind {
	case KindPortraitCover:
		if height <= width {
			return fmt.Errorf("%w: portrait cover requires height > width (%dx%d)", ErrInvalidGeometry, width, height)
		}
		if width < 300 {
			return fmt.Errorf("%w: portrait cover width %d < 300px", ErrInvalidGeometry, width)
		}
		if ratio < 0.55 || ratio > 0.85 {
			return fmt.Errorf("%w: portrait cover aspect ratio %.3f outside [0.55, 0.85]", ErrInvalidGeometry, ratio)
		}
		return nil
	case KindHeroBanner:
		if width <= height {
			return fmt.Errorf("%w: hero banner requires width > height (%dx%d)", ErrInvalidGeometry, width, height)
		}
		if width < 1000 {
			return fmt.Errorf("%w: hero banner width %d < 1000px", ErrInvalidGeometry, width)
		}
		if ratio < 1.5 {
			return fmt.Errorf("%w: hero banner aspect ratio %.3f < 1.5", ErrInvalidGeometry, ratio)
		}
		return nil
	default:
		return fmt.Errorf("%w: unknown artwork kind %q", ErrInvalidGeometry, kind)
	}
}

// IsAllowedMIME accepts only image/jpeg, image/png, and image/webp.
func IsAllowedMIME(contentType string) bool {
	ct := strings.ToLower(strings.TrimSpace(strings.SplitN(contentType, ";", 2)[0]))
	switch ct {
	case "image/jpeg", "image/jpg", "image/png", "image/webp":
		return true
	default:
		return false
	}
}

// ParseImageDimensions decodes image dimensions from header bytes without decoding full pixels.
// Supports JPEG, PNG (via stdlib image.DecodeConfig), and WebP (VP8, VP8L, VP8X).
func ParseImageDimensions(data []byte) (int, int, error) {
	if len(data) >= 12 && string(data[0:4]) == "RIFF" && string(data[8:12]) == "WEBP" {
		return parseWebPDimensions(data)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0, fmt.Errorf("%w: %v", ErrUnreadableHeader, err)
	}
	return cfg.Width, cfg.Height, nil
}

func parseWebPDimensions(data []byte) (int, int, error) {
	if len(data) < 20 {
		return 0, 0, ErrUnreadableHeader
	}
	chunk := string(data[12:16])
	switch chunk {
	case "VP8X":
		if len(data) < 30 {
			return 0, 0, ErrUnreadableHeader
		}
		// 24-bit little-endian width-1 at 24..26, height-1 at 27..29.
		w := int(data[24]) | int(data[25])<<8 | int(data[26])<<16
		h := int(data[27]) | int(data[28])<<8 | int(data[29])<<16
		return w + 1, h + 1, nil
	case "VP8L":
		if len(data) < 25 {
			return 0, 0, ErrUnreadableHeader
		}
		// Signature byte 0x2f at offset 20.
		if data[20] != 0x2f {
			return 0, 0, ErrUnreadableHeader
		}
		bits := binary.LittleEndian.Uint32(data[21:25])
		w := int(bits&0x3fff) + 1
		h := int((bits>>14)&0x3fff) + 1
		return w, h, nil
	case "VP8 ":
		if len(data) < 30 {
			return 0, 0, ErrUnreadableHeader
		}
		// Start code 0x9d 0x01 0x2a at offset 23..25.
		if data[23] != 0x9d || data[24] != 0x01 || data[25] != 0x2a {
			return 0, 0, ErrUnreadableHeader
		}
		w := int(binary.LittleEndian.Uint16(data[26:28]) & 0x3fff)
		h := int(binary.LittleEndian.Uint16(data[28:30]) & 0x3fff)
		return w, h, nil
	default:
		return 0, 0, ErrUnreadableHeader
	}
}

// Validator validates candidate URLs against the allow-list and real image header dimensions.
type Validator struct {
	Client         *http.Client
	AllowTestHosts map[string]bool
	SkipRemote     bool
}

// ValidateCandidate verifies allow-list/path rules and optionally probes real header bytes via Range GET.
func (v *Validator) ValidateCandidate(ctx context.Context, rawURL string, kind Kind, providerW, providerH int) (int, int, error) {
	safeURL, err := ValidateURL(rawURL, v.AllowTestHosts)
	if err != nil {
		return 0, 0, err
	}
	if providerW > 0 && providerH > 0 {
		if err := ValidateDimensions(providerW, providerH, kind); err != nil {
			return providerW, providerH, err
		}
	}
	if v.SkipRemote {
		return providerW, providerH, nil
	}

	hc := v.Client
	if hc == nil {
		hc = http.DefaultClient
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, safeURL, nil)
	if err != nil {
		return 0, 0, err
	}
	req.Header.Set("Range", RangeHeaderValue)
	req.Header.Set("User-Agent", "HiggsWatch/1.0")

	resp, err := hc.Do(req)
	if err != nil {
		return 0, 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		return 0, 0, fmt.Errorf("image fetch HTTP %d", resp.StatusCode)
	}
	ct := resp.Header.Get("Content-Type")
	if ct != "" && !IsAllowedMIME(ct) {
		return 0, 0, fmt.Errorf("%w: %s", ErrInvalidMIME, ct)
	}
	headerBytes, err := io.ReadAll(io.LimitReader(resp.Body, MaxHeaderFetchBytes))
	if err != nil {
		return 0, 0, err
	}
	w, h, err := ParseImageDimensions(headerBytes)
	if err != nil {
		return 0, 0, err
	}
	if err := ValidateDimensions(w, h, kind); err != nil {
		return w, h, err
	}
	return w, h, nil
}
