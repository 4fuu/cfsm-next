//go:build linux

package metrics

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fixtureRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	if err := os.CopyFS(root, os.DirFS("testdata")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"1", "42", "7"} {
		if err := os.Mkdir(filepath.Join(root, "proc", name), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func replaceFile(t *testing.T, path, old, new string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), old) {
		t.Fatalf("%s does not contain %q", path, old)
	}
	if err := os.WriteFile(path, []byte(strings.Replace(string(data), old, new, 1)), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestCollectFromProcFixture(t *testing.T) {
	root := fixtureRoot(t)
	c := New(root)
	c.statFS = func(path string) (uint64, uint64, error) {
		if path != "/" {
			t.Fatalf("statfs path = %q, want /", path)
		}
		return 10 << 30, 4 << 30, nil
	}
	now := time.Unix(1700000100, 0)
	m, ok := c.Collect(now, "", true)
	if !ok {
		t.Fatal("network counters were not read")
	}
	if m.CPU != 0 || m.RAMTotal != 8000 || m.RAMUsed != 5952 || m.SwapTotal != 2048 || m.SwapUsed != 1024 {
		t.Fatalf("unexpected CPU/memory metrics: %+v", m)
	}
	if m.DiskTotal != 10240 || m.DiskUsed != 4096 || m.Processes != 3 || m.TCPConn != 2 || m.UDPConn != 2 {
		t.Fatalf("unexpected full metrics: %+v", m)
	}
	if m.LoadAvg != "1.25 0.50 0.10" || m.BootTime != 1700000000000 || m.OS != "Fixture Linux" || m.CPUInfo != "Fixture CPU" {
		t.Fatalf("unexpected static metrics: %+v", m)
	}
	if m.NetRX != 1000 || m.NetTX != 2000 || m.PingCT != false || m.LossNode4 != false {
		t.Fatalf("unexpected network/probe metrics: %+v", m)
	}

	replaceFile(t, filepath.Join(root, "proc/stat"), "cpu  100 0 100 800", "cpu  150 0 150 950")
	replaceFile(t, filepath.Join(root, "proc/net/dev"), "eth0:       1000", "eth0:       3000")
	replaceFile(t, filepath.Join(root, "proc/net/dev"), "2000      20", "5000      20")
	replaceFile(t, filepath.Join(root, "proc/diskstats"), "vda 10 0 100 100 5 0 50 50 0 1000", "vda 30 0 300 300 15 0 150 150 0 3000")
	m, ok = c.Collect(now.Add(2*time.Second), "", true)
	if !ok {
		t.Fatal("network counters were not read on second cycle")
	}
	if m.CPU != 40 || m.NetInSpeed != 1000 || m.NetOutSpeed != 1500 {
		t.Fatalf("unexpected rates: cpu=%v rx=%d tx=%d", m.CPU, m.NetInSpeed, m.NetOutSpeed)
	}
	if m.Disk.ReadBPS != 51200 || m.Disk.WriteBPS != 25600 || m.Disk.ReadIOPS != 10 || m.Disk.WriteIOPS != 5 || m.Disk.AwaitMS != 10 || m.Disk.Util != 100 {
		t.Fatalf("unexpected disk IO: %+v", m.Disk)
	}
}

func TestSteadyStateCollectionDoesNotAllocate(t *testing.T) {
	collector := New(fixtureRoot(t))
	now := time.Unix(1700000100, 0)
	if _, ok := collector.Collect(now, "", true); !ok {
		t.Fatal("initial collection failed")
	}
	allocs := testing.AllocsPerRun(100, func() {
		now = now.Add(time.Second)
		_, _ = collector.Collect(now, "", false)
	})
	if allocs != 0 {
		t.Fatalf("steady-state collection allocated %v times per cycle", allocs)
	}
}

func TestNetworkInterfaceSelection(t *testing.T) {
	root := fixtureRoot(t)
	c := New(root)
	if _, ok := c.Collect(time.Unix(1700000100, 0), "eth*", true); !ok {
		t.Fatal("wildcard interface did not match")
	}
	if _, ok := c.Collect(time.Unix(1700000101, 0), "missing0", true); ok {
		t.Fatal("missing interface should fail")
	}
}
