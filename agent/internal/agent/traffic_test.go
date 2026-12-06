package agent

import (
	"path/filepath"
	"testing"
	"time"
)

func TestTrafficAccumulatesAndResets(t *testing.T) {
	store := trafficStore{path: filepath.Join(t.TempDir(), "traffic.dat")}
	now := time.Date(2026, time.January, 31, 12, 0, 0, 0, time.UTC)
	if _, _, err := store.update(now, 100, 200, "eth0", 1); err != nil {
		t.Fatal(err)
	}
	rx, tx, err := store.update(now.Add(time.Minute), 150, 250, "eth0", 1)
	if err != nil {
		t.Fatal(err)
	}
	if rx != 50 || tx != 50 {
		t.Fatalf("totals = %d/%d, want 50/50", rx, tx)
	}
	rx, tx, err = store.update(now.Add(24*time.Hour), 250, 350, "eth0", 1)
	if err != nil {
		t.Fatal(err)
	}
	if rx != 100 || tx != 100 {
		t.Fatalf("reset totals = %d/%d, want 100/100", rx, tx)
	}
}

func TestTrafficWithoutResetAndCorrection(t *testing.T) {
	store := trafficStore{path: filepath.Join(t.TempDir(), "traffic.dat")}
	now := time.Date(2026, time.January, 31, 12, 0, 0, 0, time.UTC)
	if _, _, err := store.update(now, 100, 200, "eth0", 0); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.update(now.Add(24*time.Hour), 150, 250, "eth0", 0); err != nil {
		t.Fatal(err)
	}
	rxGB, txGB := 12.5, 3.0
	if err := store.correct(now.Add(25*time.Hour), 150, 250, "eth0", &rxGB, &txGB); err != nil {
		t.Fatal(err)
	}
	rx, tx := store.totals(now.Add(25*time.Hour), "eth0", 0)
	if rx != uint64(12.5*1024*1024*1024) || tx != uint64(3.0*1024*1024*1024) {
		t.Fatalf("unexpected corrected totals: %d/%d", rx, tx)
	}
}
