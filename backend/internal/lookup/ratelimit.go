package lookup

import (
	"context"
	"strings"
	"sync"
	"time"
)

// Anti-ban 1/2-rate minimum spacing between outbound request starts per provider.
const (
	AniListMinInterval      = 4500 * time.Millisecond // ~13.3 req/min (< 1/2 of 30 req/min live cap)
	MangaDexMinInterval     = 1000 * time.Millisecond // 1.0 req/sec (< 1/2 of 5 req/sec global cap)
	MangaUpdatesMinInterval = 1000 * time.Millisecond
	TMDBMinInterval         = 500 * time.Millisecond // 2.0 req/sec (far below 1/2 of 50 req/sec)
	FanartMinInterval       = 500 * time.Millisecond
	YouTubeMinInterval      = 3500 * time.Millisecond // >= 3.5s, strictly concurrency = 1
)

// Minimum persisted circuit-breaker cooldowns on HTTP 429/403/CAPTCHA.
const (
	DefaultProviderMinCooldown = 30 * time.Minute
	YouTubeMinCooldown         = 60 * time.Minute
)

// ProviderMinInterval returns the strict minimum inter-request spacing for a provider.
func ProviderMinInterval(provider string) time.Duration {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "anilist":
		return AniListMinInterval
	case "mangadex":
		return MangaDexMinInterval
	case "mangaupdates":
		return MangaUpdatesMinInterval
	case "tmdb":
		return TMDBMinInterval
	case "fanart":
		return FanartMinInterval
	case "youtube":
		return YouTubeMinInterval
	default:
		return 1000 * time.Millisecond
	}
}

// ProviderMinCooldown returns the minimum persisted cooldown duration for a provider.
func ProviderMinCooldown(provider string) time.Duration {
	if strings.ToLower(strings.TrimSpace(provider)) == "youtube" {
		return YouTubeMinCooldown
	}
	return DefaultProviderMinCooldown
}

// ProviderLimiter enforces strict concurrency=1, burst=1, and minimum spacing
// between request starts across both manual UI lookups and background scans.
type ProviderLimiter struct {
	mu       sync.Mutex
	interval time.Duration
	lastAt   time.Time
}

// NewProviderLimiter creates a single-flight limiter with the given minimum interval.
func NewProviderLimiter(interval time.Duration) *ProviderLimiter {
	if interval < 0 {
		interval = 0
	}
	return &ProviderLimiter{interval: interval}
}

// Interval returns the configured minimum inter-request spacing.
func (l *ProviderLimiter) Interval() time.Duration {
	return l.interval
}

// Wait blocks until at least l.interval has elapsed since the previous request start
// (concurrency=1, burst=1) or until ctx is cancelled.
func (l *ProviderLimiter) Wait(ctx context.Context) error {
	l.mu.Lock()
	defer l.mu.Unlock()

	if !l.lastAt.IsZero() && l.interval > 0 {
		wait := l.interval - time.Since(l.lastAt)
		if wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
	}
	l.lastAt = time.Now()
	return nil
}

var (
	sharedLimitersMu sync.Mutex
	sharedLimiters   = map[string]*ProviderLimiter{}
)

// SharedLimiter returns the process-wide single-flight limiter for provider so
// manual UI lookups and background scanner jobs never burst simultaneously.
func SharedLimiter(provider string) *ProviderLimiter {
	key := strings.ToLower(strings.TrimSpace(provider))
	if key == "" {
		key = "upstream"
	}
	sharedLimitersMu.Lock()
	defer sharedLimitersMu.Unlock()
	if lim, ok := sharedLimiters[key]; ok {
		return lim
	}
	lim := NewProviderLimiter(ProviderMinInterval(key))
	sharedLimiters[key] = lim
	return lim
}
