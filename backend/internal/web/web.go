package web

import (
	"embed"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
)

//go:embed all:dist
var embeddedFiles embed.FS

// Handler returns an http.Handler serving the embedded React SPA build.
// It sets immutable cache headers on hashed /assets/* files and falls back
// to index.html for client-side routes (never intercepting /api/* or /healthz).
func Handler() (http.Handler, error) {
	sub, err := fs.Sub(embeddedFiles, "dist")
	if err != nil {
		return nil, err
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if strings.HasPrefix(p, "/api/") || p == "/healthz" {
			http.NotFound(w, r)
			return
		}

		clean := strings.TrimPrefix(path.Clean("/"+p), "/")
		if clean == "" {
			clean = "index.html"
		}

		data, err := fs.ReadFile(sub, clean)
		if err != nil {
			// SPA fallback to index.html for unknown non-asset paths.
			if strings.HasPrefix(clean, "assets/") {
				http.NotFound(w, r)
				return
			}
			indexData, indexErr := fs.ReadFile(sub, "index.html")
			if indexErr != nil {
				http.Error(w, "embedded frontend missing (run scripts/build.sh)", http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(indexData)
			return
		}

		ext := strings.ToLower(path.Ext(clean))
		if clean == "manifest.json" || clean == "manifest.webmanifest" {
			w.Header().Set("Content-Type", "application/manifest+json; charset=utf-8")
		} else if ct := mime.TypeByExtension(ext); ct != "" {
			w.Header().Set("Content-Type", ct)
		} else if ext == ".js" {
			w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		} else if ext == ".css" {
			w.Header().Set("Content-Type", "text/css; charset=utf-8")
		}

		if strings.HasPrefix(clean, "assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else if clean == "sw.js" {
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}

		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(data)
	}), nil
}
