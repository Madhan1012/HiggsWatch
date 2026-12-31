package main

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"higgswatch/internal/api"
	"higgswatch/internal/backup"
	"higgswatch/internal/config"
	"higgswatch/internal/db"
	"higgswatch/internal/jellyfin"
	"higgswatch/internal/lookup"
	"higgswatch/internal/scanner"
	"higgswatch/internal/service"
	"higgswatch/internal/suwayomi"
	"higgswatch/internal/web"
	"higgswatch/internal/youtube"
)

func main() {
	coverSourcePrio := flag.String("cover-source-priority", "", "Optional cover source priority override (e.g. manga=anilist,mangadex;anime=anilist,tmdb;movie=tmdb,fanart)")
	forceOverwriteManual := flag.Bool("force-overwrite-manual", false, "Allow routine scanner to overwrite manually tagged artwork")
	flag.Parse()

	cfg, err := config.Load()
	if err != nil {
		slog.Error("failed to load config", "error", err)
		os.Exit(1)
	}
	cfg.CoverSourcePriority = *coverSourcePrio
	cfg.ForceOverwriteManual = *forceOverwriteManual

	level := slog.LevelInfo
	switch cfg.LogLvl {
	case "debug":
		level = slog.LevelDebug
	case "warn":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	}
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: level}))
	slog.SetDefault(logger)

	conn, err := db.Open(cfg.DBPath)
	if err != nil {
		logger.Error("failed to open sqlite database", "path", cfg.DBPath, "error", err)
		os.Exit(1)
	}
	defer func() {
		if cerr := conn.Close(); cerr != nil {
			logger.Warn("error closing database", "error", cerr)
		}
	}()

	svc := service.New(conn)
	mux := http.NewServeMux()
	lookupClient := lookup.NewClient(lookup.Options{
		TMDBToken: cfg.TMDBToken,
		FanartKey: cfg.FanartKey,
	})
	ytClient := youtube.NewClient(youtube.Options{})
	sc := scanner.New(conn, svc, lookupClient, scanner.Options{
		OverrideForce: cfg.ForceOverwriteManual,
		OverridePrio:  cfg.CoverSourcePriority,
		YouTubeClient: ytClient,
	})
	bk := backup.New(conn, cfg.DBPath)
	api.New(svc, api.WithLookupClient(lookupClient), api.WithScanner(sc), api.WithBackupManager(bk), api.WithYouTubeClient(ytClient), api.WithJellyfinClient(jellyfin.NewClient()), api.WithSuwayomiClient(suwayomi.NewClient())).Register(mux)

	spa, err := web.Handler()
	if err != nil {
		logger.Error("failed to initialize embedded web handler", "error", err)
		os.Exit(1)
	}
	mux.Handle("/", spa)

	// Fail loudly if the assigned port is already in use (never hop ports).
	ln, err := net.Listen("tcp", cfg.Addr())
	if err != nil {
		logger.Error("failed to bind address", "addr", cfg.Addr(), "error", err)
		os.Exit(1)
	}

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	sc.StartScheduler(ctx)
	defer sc.Shutdown()

	bk.StartScheduler(ctx)
	defer bk.Shutdown()

	go func() {
		logger.Info("higgswatch listening", "addr", cfg.Addr(), "db", cfg.DBPath)
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server error", "error", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	logger.Info("shutting down gracefully")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("graceful shutdown failed", "error", err)
		os.Exit(1)
	}
	logger.Info("shutdown complete")
}
