package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	DefaultHost = "127.0.0.1"
	DefaultPort = 6021
	DefaultLog  = "info"
)

// Config holds runtime server configuration loaded from environment variables.
type Config struct {
	Host                 string
	Port                 int
	DBPath               string
	LogLvl               string
	TMDBToken            string
	FanartKey            string
	CoverSourcePriority  string
	ForceOverwriteManual bool
}

// Addr returns the host:port listen address.
func (c Config) Addr() string {
	return fmt.Sprintf("%s:%d", c.Host, c.Port)
}

// Load reads environment variables and applies production defaults.
func Load() (Config, error) {
	host := strings.TrimSpace(os.Getenv("HIGGSWATCH_HOST"))
	if host == "" {
		host = DefaultHost
	}

	port := DefaultPort
	if raw := strings.TrimSpace(os.Getenv("HIGGSWATCH_PORT")); raw != "" {
		p, err := strconv.Atoi(raw)
		if err != nil || p < 1 || p > 65535 {
			return Config{}, fmt.Errorf("invalid HIGGSWATCH_PORT %q: must be 1..65535", raw)
		}
		port = p
	}

	dbPath := strings.TrimSpace(os.Getenv("HIGGSWATCH_DB"))
	if dbPath == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return Config{}, fmt.Errorf("resolve home directory for default db path: %w", err)
		}
		xdgData := strings.TrimSpace(os.Getenv("XDG_DATA_HOME"))
		if xdgData == "" {
			xdgData = filepath.Join(home, ".local", "share")
		}
		dbPath = filepath.Join(xdgData, "higgswatch", "higgswatch.db")
	}

	logLvl := strings.TrimSpace(os.Getenv("HIGGSWATCH_LOG"))
	if logLvl == "" {
		logLvl = DefaultLog
	}

	return Config{
		Host:      host,
		Port:      port,
		DBPath:    dbPath,
		LogLvl:    strings.ToLower(logLvl),
		TMDBToken: strings.TrimSpace(os.Getenv("HIGGSWATCH_TMDB_TOKEN")),
		FanartKey: strings.TrimSpace(os.Getenv("HIGGSWATCH_FANART_KEY")),
	}, nil
}
