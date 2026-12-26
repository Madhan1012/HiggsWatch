package music

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
)

func TestScanLocalFolderAndPathTraversalGuard(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()

	// Create outside file + symlink escape attempt.
	outsideFile := filepath.Join(outside, "secret.mp3")
	if err := os.WriteFile(outsideFile, []byte("SECRET"), 0o600); err != nil {
		t.Fatal(err)
	}

	ostDir := filepath.Join(root, "Anime OST")
	if err := os.MkdirAll(ostDir, 0o700); err != nil {
		t.Fatal(err)
	}
	trackPath := filepath.Join(ostDir, "01 - Idol.mp3")
	if err := os.WriteFile(trackPath, []byte("FAKE_MP3_BYTES"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Non-audio file must be ignored.
	if err := os.WriteFile(filepath.Join(ostDir, "notes.txt"), []byte("ignore"), 0o600); err != nil {
		t.Fatal(err)
	}
	// Symlink escaping root.
	escapeLink := filepath.Join(ostDir, "escape.mp3")
	_ = os.Symlink(outsideFile, escapeLink)

	pls, tracks, err := ScanLocalFolder(root)
	if err != nil {
		t.Fatalf("ScanLocalFolder: %v", err)
	}
	if len(pls) != 1 || pls[0].Name != "Anime OST" {
		t.Fatalf("playlists = %+v", pls)
	}
	if len(tracks) < 1 {
		t.Fatalf("expected tracks, got %+v", tracks)
	}

	// Valid track resolves inside root.
	var validID string
	for _, tr := range tracks {
		if tr.Title == "Idol" {
			validID = tr.ID
		}
	}
	if validID == "" {
		t.Fatalf("expected cleaned title 'Idol', tracks=%+v", tracks)
	}
	resolved, err := ResolveLocalFile(root, validID)
	if err != nil || resolved != trackPath {
		t.Fatalf("ResolveLocalFile valid = %q, %v; want %q", resolved, err, trackPath)
	}

	// Traversal ID must be rejected.
	travID := base64.RawURLEncoding.EncodeToString([]byte("../secret.mp3"))
	if _, err := ResolveLocalFile(root, travID); err == nil {
		t.Fatalf("expected error on ../ traversal")
	}

	// Symlink escape must be rejected.
	escapeID := base64.RawURLEncoding.EncodeToString([]byte("Anime OST/escape.mp3"))
	if _, err := ResolveLocalFile(root, escapeID); err == nil {
		t.Fatalf("expected error on symlink escape outside root")
	}
}
