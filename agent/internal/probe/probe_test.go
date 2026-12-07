package probe

import (
	"context"
	"net"
	"testing"
	"time"
)

func TestTCPRound(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			conn.Close()
		}
	}()
	start := time.Now()
	results := Round(context.Background(), "tcp", "", map[string]string{"ct": listener.Addr().String()}, time.Second)
	result := results["ct"]
	if !result.OK || result.Loss != 0 || result.RTTMS < 1 {
		t.Fatalf("unexpected TCP result: %+v", result)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("probe round took %s", elapsed)
	}
}

func TestRoundHasHardDeadline(t *testing.T) {
	original := tcpProbe
	tcpProbe = func(ctx context.Context, _, _ string) (int, error) {
		<-ctx.Done()
		return 0, ctx.Err()
	}
	t.Cleanup(func() { tcpProbe = original })
	targets := make(map[string]string)
	for _, key := range []string{"ct", "cu", "cm", "bd", "node_1", "node_2", "node_3", "node_4"} {
		targets[key] = "192.0.2.1:80"
	}
	start := time.Now()
	results := Round(context.Background(), "tcp", "", targets, 50*time.Millisecond)
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("hard deadline exceeded: %s", elapsed)
	}
	if len(results) != len(targets) {
		t.Fatalf("got %d results, want %d", len(results), len(targets))
	}
	for key, result := range results {
		if result.OK || result.Loss != 100 {
			t.Fatalf("unexpected result for %s: %+v", key, result)
		}
	}
}

func TestResolveCachesDNS(t *testing.T) {
	original := lookupIPAddr
	t.Cleanup(func() { lookupIPAddr = original })
	calls := 0
	lookupIPAddr = func(context.Context, string) ([]net.IPAddr, error) {
		calls++
		return []net.IPAddr{{IP: net.ParseIP("192.0.2.1")}}, nil
	}
	dnsCache.Lock()
	dnsCache.entries = make(map[string]dnsCacheEntry)
	dnsCache.Unlock()
	first, err := resolve(context.Background(), "probe.example", "")
	if err != nil || first.IP.String() != "192.0.2.1" {
		t.Fatalf("first resolve = %+v, %v", first, err)
	}
	second, err := resolve(context.Background(), "probe.example", "")
	if err != nil || second.IP.String() != "192.0.2.1" {
		t.Fatalf("second resolve = %+v, %v", second, err)
	}
	if calls != 1 {
		t.Fatalf("DNS lookups = %d, want 1", calls)
	}
}

func TestHistoryMedianAndLoss(t *testing.T) {
	var history History
	now := time.Unix(1000, 0)
	history.Add(now, "ct:80", Result{RTTMS: 10, OK: true})
	history.Add(now.Add(time.Second), "ct:80", Result{RTTMS: 30, OK: true})
	history.Add(now.Add(2*time.Second), "ct:80", Result{RTTMS: -1, Loss: 100})
	history.Add(now.Add(3*time.Second), "ct:80", Result{RTTMS: 20, OK: true})
	result := history.Snapshot(now.Add(4 * time.Second))
	if !result.OK || result.RTTMS != 20 || result.Loss != 25 {
		t.Fatalf("unexpected history result: %+v", result)
	}
}
