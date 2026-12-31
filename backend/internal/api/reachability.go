package api

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"higgswatch/internal/jellyfin"
	"higgswatch/internal/suwayomi"
)

const (
	defaultReachabilityTTL     = 30 * time.Second
	defaultReachabilityTimeout = 2500 * time.Millisecond
)

// UpstreamServiceStatus describes the cached reachability of a remote PC service.
type UpstreamServiceStatus struct {
	Configured bool   `json:"configured"`
	Reachable  bool   `json:"reachable"`
	CheckedAt  string `json:"checkedAt,omitempty"`
	Error      string `json:"error,omitempty"`
}

// UpstreamStatusResponse is returned by GET /api/v1/upstream/status.
type UpstreamStatusResponse struct {
	Jellyfin UpstreamServiceStatus `json:"jellyfin"`
	Suwayomi UpstreamServiceStatus `json:"suwayomi"`
}

type cachedProbe struct {
	url       string
	reachable bool
	errMsg    string
	checkedAt time.Time
}

type upstreamReachability struct {
	mu      sync.Mutex
	ttl     time.Duration
	client  *http.Client
	nowFunc func() time.Time

	jellyfin *cachedProbe
	suwayomi *cachedProbe
}

func newUpstreamReachability() *upstreamReachability {
	return &upstreamReachability{
		ttl: defaultReachabilityTTL,
		client: &http.Client{
			Timeout: defaultReachabilityTimeout,
		},
		nowFunc: time.Now,
	}
}

func (u *upstreamReachability) now() time.Time {
	if u.nowFunc != nil {
		return u.nowFunc()
	}
	return time.Now()
}

func (u *upstreamReachability) invalidateJellyfin() {
	u.mu.Lock()
	u.jellyfin = nil
	u.mu.Unlock()
}

func (u *upstreamReachability) invalidateSuwayomi() {
	u.mu.Lock()
	u.suwayomi = nil
	u.mu.Unlock()
}

func (u *upstreamReachability) markJellyfin(baseURL string, reachable bool, err error) {
	u.mu.Lock()
	errMsg := ""
	if !reachable && err != nil {
		errMsg = err.Error()
	}
	u.jellyfin = &cachedProbe{
		url:       strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		reachable: reachable,
		errMsg:    errMsg,
		checkedAt: u.now(),
	}
	u.mu.Unlock()
}

func (u *upstreamReachability) markSuwayomi(baseURL string, reachable bool, err error) {
	u.mu.Lock()
	errMsg := ""
	if !reachable && err != nil {
		errMsg = err.Error()
	}
	u.suwayomi = &cachedProbe{
		url:       strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		reachable: reachable,
		errMsg:    errMsg,
		checkedAt: u.now(),
	}
	u.mu.Unlock()
}

func (u *upstreamReachability) probeURL(ctx context.Context, probeTarget string) (bool, string) {
	pctx, cancel := context.WithTimeout(ctx, defaultReachabilityTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(pctx, http.MethodGet, probeTarget, nil)
	if err != nil {
		return false, err.Error()
	}
	req.Header.Set("User-Agent", "HiggsWatch/2.0")
	resp, err := u.client.Do(req)
	if err != nil {
		return false, "PC offline"
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	// Any HTTP response < 500 proves the remote server is up and responding.
	if resp.StatusCode >= 500 {
		return false, "PC offline"
	}
	return true, ""
}

func (u *upstreamReachability) checkJellyfin(ctx context.Context, cfg jellyfin.Config, force bool) UpstreamServiceStatus {
	configured := cfg.Enabled && strings.TrimSpace(cfg.APIKey) != ""
	if !configured {
		return UpstreamServiceStatus{Configured: false, Reachable: false}
	}
	base := jellyfinBaseURL(cfg)
	now := u.now()

	u.mu.Lock()
	if !force && u.jellyfin != nil && u.jellyfin.url == base && now.Sub(u.jellyfin.checkedAt) < u.ttl {
		st := UpstreamServiceStatus{
			Configured: true,
			Reachable:  u.jellyfin.reachable,
			CheckedAt:  u.jellyfin.checkedAt.UTC().Format(time.RFC3339),
			Error:      u.jellyfin.errMsg,
		}
		u.mu.Unlock()
		return st
	}
	u.mu.Unlock()

	ok, errMsg := u.probeURL(ctx, base+"/System/Info/Public")
	checked := u.now()
	u.mu.Lock()
	u.jellyfin = &cachedProbe{
		url:       base,
		reachable: ok,
		errMsg:    errMsg,
		checkedAt: checked,
	}
	u.mu.Unlock()

	return UpstreamServiceStatus{
		Configured: true,
		Reachable:  ok,
		CheckedAt:  checked.UTC().Format(time.RFC3339),
		Error:      errMsg,
	}
}

func (u *upstreamReachability) checkSuwayomi(ctx context.Context, cfg suwayomi.Config, force bool) UpstreamServiceStatus {
	base := strings.TrimRight(strings.TrimSpace(cfg.URL), "/")
	configured := cfg.Enabled && base != ""
	if !configured {
		return UpstreamServiceStatus{Configured: false, Reachable: false}
	}
	now := u.now()

	u.mu.Lock()
	if !force && u.suwayomi != nil && u.suwayomi.url == base && now.Sub(u.suwayomi.checkedAt) < u.ttl {
		st := UpstreamServiceStatus{
			Configured: true,
			Reachable:  u.suwayomi.reachable,
			CheckedAt:  u.suwayomi.checkedAt.UTC().Format(time.RFC3339),
			Error:      u.suwayomi.errMsg,
		}
		u.mu.Unlock()
		return st
	}
	u.mu.Unlock()

	ok, errMsg := u.probeURL(ctx, base+"/")
	checked := u.now()
	u.mu.Lock()
	u.suwayomi = &cachedProbe{
		url:       base,
		reachable: ok,
		errMsg:    errMsg,
		checkedAt: checked,
	}
	u.mu.Unlock()

	return UpstreamServiceStatus{
		Configured: true,
		Reachable:  ok,
		CheckedAt:  checked.UTC().Format(time.RFC3339),
		Error:      errMsg,
	}
}

func (h *Handler) reachability() *upstreamReachability {
	if h.upstream == nil {
		h.upstream = newUpstreamReachability()
	}
	return h.upstream
}

// isJellyfinKnownOffline returns true when the 30s reachability cache already
// knows Jellyfin is unreachable (failing fast with zero extra network probe).
func (h *Handler) isJellyfinKnownOffline() bool {
	cfg := h.jellyCfg()
	if !cfg.Enabled || strings.TrimSpace(cfg.APIKey) == "" {
		return false
	}
	base := jellyfinBaseURL(cfg)
	u := h.reachability()
	now := u.now()
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.jellyfin != nil && u.jellyfin.url == base && !u.jellyfin.reachable && now.Sub(u.jellyfin.checkedAt) < u.ttl
}

// isSuwayomiKnownOffline returns true when the 30s reachability cache already
// knows Suwayomi is unreachable (failing fast with zero extra network probe).
func (h *Handler) isSuwayomiKnownOffline() bool {
	cfg := h.suwayomiCfg()
	base := strings.TrimRight(strings.TrimSpace(cfg.URL), "/")
	if !cfg.Enabled || base == "" {
		return false
	}
	u := h.reachability()
	now := u.now()
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.suwayomi != nil && u.suwayomi.url == base && !u.suwayomi.reachable && now.Sub(u.suwayomi.checkedAt) < u.ttl
}

// isUpstreamNetworkError returns true for transport/connection/timeout failures
// indicating the remote PC is unreachable, and false for application/validation errors.
func isUpstreamNetworkError(err error) bool {
	if err == nil {
		return false
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "connection refused") ||
		strings.Contains(msg, "no such host") ||
		strings.Contains(msg, "i/o timeout") ||
		strings.Contains(msg, "unreachable") ||
		strings.Contains(msg, "eof")
}

func (h *Handler) handleUpstreamStatus(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("refresh") == "1" || strings.EqualFold(r.URL.Query().Get("refresh"), "true")
	jfCfg := h.jellyCfg()
	swCfg := h.suwayomiCfg()

	var (
		wg    sync.WaitGroup
		jfSt  UpstreamServiceStatus
		swSt  UpstreamServiceStatus
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		jfSt = h.reachability().checkJellyfin(r.Context(), jfCfg, force)
	}()
	go func() {
		defer wg.Done()
		swSt = h.reachability().checkSuwayomi(r.Context(), swCfg, force)
	}()
	wg.Wait()

	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, UpstreamStatusResponse{
		Jellyfin: jfSt,
		Suwayomi: swSt,
	})
}
