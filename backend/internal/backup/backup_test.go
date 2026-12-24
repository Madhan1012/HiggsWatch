package backup

import (
	"path/filepath"
	"testing"
	"time"

	"higgswatch/internal/db"
)

func TestVacuumIntoBackupAndRotation(t *testing.T) {
	tmp := t.TempDir()
	dbPath := filepath.Join(tmp, "higgswatch.db")
	conn, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer conn.Close()

	mgr := New(conn, dbPath)
	keep := 3
	if _, err := mgr.UpdateConfig(ConfigPatch{KeepCount: &keep}); err != nil {
		t.Fatalf("update config: %v", err)
	}

	// Create 5 snapshots and confirm only 3 remain.
	for i := 0; i < 5; i++ {
		if _, err := mgr.RunNow(); err != nil {
			t.Fatalf("backup %d failed: %v", i, err)
		}
		time.Sleep(10 * time.Millisecond)
	}

	st, err := mgr.Status()
	if err != nil {
		t.Fatalf("status failed: %v", err)
	}
	if len(st.Files) != 3 {
		t.Fatalf("expected 3 rotated backup files, got %d: %+v", len(st.Files), st.Files)
	}
	if st.Files[0].SizeBytes == 0 {
		t.Errorf("expected non-empty backup file")
	}
	if st.LastBackupAt == "" {
		t.Errorf("expected lastBackupAt to be populated")
	}
}
