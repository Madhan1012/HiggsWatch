package backup

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Config holds persisted automated backup preferences.
type Config struct {
	Enabled   bool   `json:"enabled"`
	Interval  string `json:"interval"` // off | daily | weekly
	KeepCount int    `json:"keepCount"`
}

// FileInfo describes a single rotating backup snapshot on disk.
type FileInfo struct {
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
	CreatedAt string `json:"createdAt"`
}

// StatusPayload is returned by GET /api/v1/backups and POST /api/v1/backups/run.
type StatusPayload struct {
	Config       Config     `json:"config"`
	LastBackupAt string     `json:"lastBackupAt,omitempty"`
	NextBackupAt string     `json:"nextBackupAt,omitempty"`
	BackupDir    string     `json:"backupDir"`
	Files        []FileInfo `json:"files"`
}

// ConfigPatch represents partial updates to backup preferences.
type ConfigPatch struct {
	Enabled   *bool   `json:"enabled"`
	Interval  *string `json:"interval"`
	KeepCount *int    `json:"keepCount"`
}

// Manager runs live-safe rotating SQLite snapshots via VACUUM INTO.
type Manager struct {
	db        *sql.DB
	backupDir string

	mu           sync.RWMutex
	running      bool
	nextBackupAt time.Time
	stopCh       chan struct{}
}

// New constructs a backup Manager writing snapshots to <dir(dbPath)>/backups/.
func New(conn *sql.DB, dbPath string) *Manager {
	dir := filepath.Join(filepath.Dir(dbPath), "backups")
	if dbPath == ":memory:" {
		dir = filepath.Join(os.TempDir(), "higgswatch-mem-backups")
	}
	m := &Manager{
		db:        conn,
		backupDir: dir,
		stopCh:    make(chan struct{}),
	}
	m.recomputeNext(m.loadConfig())
	return m
}

// BackupDir returns the directory where rotating backups are stored.
func (m *Manager) BackupDir() string { return m.backupDir }

func (m *Manager) prefGet(key, fallback string) string {
	var val string
	if err := m.db.QueryRow(`SELECT value FROM preferences WHERE key = ?`, key).Scan(&val); err != nil {
		return fallback
	}
	return val
}

func (m *Manager) prefSet(key, val string) error {
	_, err := m.db.Exec(`
		INSERT INTO preferences (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value
	`, key, val)
	return err
}

func (m *Manager) loadConfig() Config {
	interval := strings.ToLower(strings.TrimSpace(m.prefGet("backup_interval", "daily")))
	if interval != "off" && interval != "daily" && interval != "weekly" {
		interval = "daily"
	}
	keep, err := strconv.Atoi(strings.TrimSpace(m.prefGet("backup_keep_count", "7")))
	if err != nil || keep < 1 || keep > 100 {
		keep = 7
	}
	enabled := m.prefGet("backup_enabled", "false") == "true" && interval != "off"
	if !enabled {
		interval = "off"
	}
	return Config{
		Enabled:   enabled,
		Interval:  interval,
		KeepCount: keep,
	}
}

func (m *Manager) recomputeNext(cfg Config) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !cfg.Enabled || cfg.Interval == "off" {
		m.nextBackupAt = time.Time{}
		return
	}
	switch cfg.Interval {
	case "daily":
		m.nextBackupAt = time.Now().UTC().Add(24 * time.Hour)
	case "weekly":
		m.nextBackupAt = time.Now().UTC().Add(7 * 24 * time.Hour)
	default:
		m.nextBackupAt = time.Time{}
	}
}

// StartScheduler starts a lightweight single-flight ticker goroutine.
func (m *Manager) StartScheduler(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(1 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-m.stopCh:
				return
			case now := <-ticker.C:
				cfg := m.loadConfig()
				if !cfg.Enabled || cfg.Interval == "off" {
					continue
				}
				m.mu.Lock()
				due := !m.running && !m.nextBackupAt.IsZero() && !now.Before(m.nextBackupAt)
				m.mu.Unlock()
				if due {
					_, _ = m.RunNow()
				}
			}
		}
	}()
}

// Shutdown stops the background backup ticker.
func (m *Manager) Shutdown() {
	select {
	case <-m.stopCh:
	default:
		close(m.stopCh)
	}
}

// UpdateConfig persists backup preferences and recomputes nextBackupAt.
func (m *Manager) UpdateConfig(patch ConfigPatch) (Config, error) {
	if patch.Interval != nil {
		iv := strings.ToLower(strings.TrimSpace(*patch.Interval))
		if iv != "off" && iv != "daily" && iv != "weekly" {
			return Config{}, fmt.Errorf("invalid backup interval %q", iv)
		}
		if err := m.prefSet("backup_interval", iv); err != nil {
			return Config{}, err
		}
		if iv == "off" {
			_ = m.prefSet("backup_enabled", "false")
		}
	}
	if patch.Enabled != nil {
		if err := m.prefSet("backup_enabled", fmt.Sprintf("%t", *patch.Enabled)); err != nil {
			return Config{}, err
		}
	}
	if patch.KeepCount != nil {
		k := *patch.KeepCount
		if k < 1 || k > 100 {
			return Config{}, fmt.Errorf("keepCount must be 1..100")
		}
		if err := m.prefSet("backup_keep_count", strconv.Itoa(k)); err != nil {
			return Config{}, err
		}
	}
	cfg := m.loadConfig()
	m.recomputeNext(cfg)
	return cfg, nil
}

// RunNow writes a live-safe VACUUM INTO snapshot and rotates old snapshots.
func (m *Manager) RunNow() (StatusPayload, error) {
	m.mu.Lock()
	if m.running {
		m.mu.Unlock()
		return StatusPayload{}, fmt.Errorf("backup already running")
	}
	m.running = true
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		m.running = false
		m.mu.Unlock()
	}()

	if err := os.MkdirAll(m.backupDir, 0o700); err != nil {
		return StatusPayload{}, fmt.Errorf("create backup dir: %w", err)
	}

	now := time.Now().UTC()
	name := fmt.Sprintf("higgswatch-%s.db", now.Format("20060102-150405"))
	dest := filepath.Join(m.backupDir, name)
	// Ensure unique filename if invoked twice within the same second.
	if _, err := os.Stat(dest); err == nil {
		name = fmt.Sprintf("higgswatch-%s-%03d.db", now.Format("20060102-150405"), now.Nanosecond()/1e6)
		dest = filepath.Join(m.backupDir, name)
	}

	escaped := strings.ReplaceAll(dest, "'", "''")
	if _, err := m.db.Exec(fmt.Sprintf("VACUUM INTO '%s';", escaped)); err != nil {
		return StatusPayload{}, fmt.Errorf("vacuum into backup: %w", err)
	}

	cfg := m.loadConfig()
	if err := m.rotate(cfg.KeepCount); err != nil {
		return StatusPayload{}, fmt.Errorf("rotate backups: %w", err)
	}

	_ = m.prefSet("last_backup_at", now.Format(time.RFC3339))
	m.recomputeNext(cfg)
	return m.Status()
}

func (m *Manager) rotate(keep int) error {
	if keep < 1 {
		keep = 7
	}
	entries, err := os.ReadDir(m.backupDir)
	if err != nil {
		return err
	}
	type item struct {
		name    string
		modTime time.Time
	}
	var list []item
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		n := e.Name()
		if !strings.HasPrefix(n, "higgswatch-") || !strings.HasSuffix(n, ".db") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		list = append(list, item{name: n, modTime: info.ModTime()})
	}
	// Newest first.
	sort.Slice(list, func(i, j int) bool {
		if !list[i].modTime.Equal(list[j].modTime) {
			return list[i].modTime.After(list[j].modTime)
		}
		return list[i].name > list[j].name
	})
	for i := keep; i < len(list); i++ {
		_ = os.Remove(filepath.Join(m.backupDir, list[i].name))
	}
	return nil
}

// Status returns backup configuration, timestamps, and existing snapshots (newest first).
func (m *Manager) Status() (StatusPayload, error) {
	cfg := m.loadConfig()
	files := []FileInfo{}
	if entries, err := os.ReadDir(m.backupDir); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			n := e.Name()
			if !strings.HasPrefix(n, "higgswatch-") || !strings.HasSuffix(n, ".db") {
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue
			}
			files = append(files, FileInfo{
				Name:      n,
				SizeBytes: info.Size(),
				CreatedAt: info.ModTime().UTC().Format(time.RFC3339),
			})
		}
		sort.Slice(files, func(i, j int) bool {
			if files[i].CreatedAt != files[j].CreatedAt {
				return files[i].CreatedAt > files[j].CreatedAt
			}
			return files[i].Name > files[j].Name
		})
	}

	m.mu.RLock()
	nextStr := ""
	if !m.nextBackupAt.IsZero() {
		nextStr = m.nextBackupAt.UTC().Format(time.RFC3339)
	}
	m.mu.RUnlock()

	return StatusPayload{
		Config:       cfg,
		LastBackupAt: m.prefGet("last_backup_at", ""),
		NextBackupAt: nextStr,
		BackupDir:    m.backupDir,
		Files:        files,
	}, nil
}
