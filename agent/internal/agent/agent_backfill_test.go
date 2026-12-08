package agent

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/4fuu/cfsm-next/agent/internal/config"
	"github.com/4fuu/cfsm-next/agent/internal/metrics"
	"github.com/4fuu/cfsm-next/agent/internal/probe"
	"github.com/4fuu/cfsm-next/agent/internal/report"
)

type capturedReport struct {
	Samples []metrics.Sample `json:"samples"`
}

// startCaptureHub answers with `status` and records every report body it gets.
func startCaptureHub(t *testing.T, status func() int) (url string, received func() []capturedReport) {
	t.Helper()
	var mu sync.Mutex
	var bodies []capturedReport
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body capturedReport
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		bodies = append(bodies, body)
		mu.Unlock()
		w.WriteHeader(status())
	}))
	t.Cleanup(server.Close)
	return server.URL, func() []capturedReport {
		mu.Lock()
		defer mu.Unlock()
		return append([]capturedReport(nil), bodies...)
	}
}

func newTestAgent(t *testing.T, now *time.Time, workerURL string, collectInterval int) *Agent {
	t.Helper()
	cfg := config.Default()
	cfg.ServerID, cfg.Secret, cfg.WorkerURL = "server-1", "secret", workerURL
	cfg.ConnectionMode = "http"
	cfg.CollectInterval = collectInterval
	cfg.ReportInterval = 30
	path := filepath.Join(t.TempDir(), "config.conf")
	if err := config.Write(path, cfg); err != nil {
		t.Fatal(err)
	}
	return &Agent{
		cfg:       cfg,
		paths:     configPaths{config: path, traffic: filepath.Join(filepath.Dir(path), "traffic.dat")},
		version:   "test",
		now:       func() time.Time { return *now },
		logger:    slog.New(slog.NewTextHandler(io.Discard, nil)),
		collector: metrics.New("/"),
		http:      report.NewHTTPClient(),
		gate:      newRetryGate(func() time.Time { return *now }),
	}
}

func sampleOffsets(samples []metrics.Sample, base time.Time) []int64 {
	offsets := make([]int64, 0, len(samples))
	for _, sample := range samples {
		offsets = append(offsets, sample.TS-base.UnixMilli())
	}
	return offsets
}

func TestFailedReportCarriesItsSamplesToTheNextOne(t *testing.T) {
	accepted := false
	workerURL, received := startCaptureHub(t, func() int {
		if accepted {
			return http.StatusNoContent
		}
		return http.StatusInternalServerError
	})
	base := time.Unix(1_000_000, 0)
	now := base
	a := newTestAgent(t, &now, workerURL, 2)

	// t=0 and t=30 report and fail; t=2..28 and t=32..58 only sample.
	for i := 0; i <= 29; i++ {
		a.tick(context.Background())
		now = now.Add(2 * time.Second)
	}
	if buffered := len(a.samples.snapshot()); buffered != 30 {
		t.Fatalf("a failed report dropped its samples: %d buffered, want 30", buffered)
	}

	accepted = true
	a.tick(context.Background())

	bodies := received()
	if len(bodies) != 3 {
		t.Fatalf("reports = %d, want 3", len(bodies))
	}
	want := make([]int64, 0, 31)
	for i := 0; i <= 30; i++ {
		want = append(want, int64(i)*2000)
	}
	got := sampleOffsets(bodies[2].Samples, base)
	if len(got) != len(want) {
		t.Fatalf("the accepted report carried %d samples, want %d: %v", len(got), len(want), got)
	}
	for i, offset := range want {
		if got[i] != offset {
			t.Fatalf("sample %d at %d ms, want %d ms: %v", i, got[i], offset, got)
		}
	}
	if buffered := len(a.samples.snapshot()); buffered != 0 {
		t.Fatalf("an accepted report left %d samples buffered", buffered)
	}
}

func TestOutageLongerThanTheRingKeepsTheNewestSamples(t *testing.T) {
	accepted := false
	workerURL, received := startCaptureHub(t, func() int {
		if accepted {
			return http.StatusNoContent
		}
		return http.StatusBadGateway
	})
	base := time.Unix(1_000_000, 0)
	now := base
	a := newTestAgent(t, &now, workerURL, 2)

	// More failures at two-second sampling than the ring holds samples.
	const evicted = 300
	for i := 0; i < maxSamples+evicted; i++ {
		a.tick(context.Background())
		now = now.Add(2 * time.Second)
	}
	buffered := a.samples.snapshot()
	if len(buffered) != maxSamples {
		t.Fatalf("buffered %d samples, want %d", len(buffered), maxSamples)
	}
	for i, sample := range buffered {
		want := base.UnixMilli() + int64(evicted+i)*2000
		if sample.TS != want {
			t.Fatalf("sample %d at %d ms, want %d ms", i, sample.TS-base.UnixMilli(), want-base.UnixMilli())
		}
	}
	if dropped := a.samples.dropped(); dropped != evicted {
		t.Fatalf("dropped %d samples, want %d", dropped, evicted)
	}

	accepted = true
	a.tick(context.Background())

	bodies := received()
	last := bodies[len(bodies)-1]
	if len(last.Samples) != maxSamples {
		t.Fatalf("the accepted report carried %d samples, want %d", len(last.Samples), maxSamples)
	}
	if first, want := last.Samples[0].TS-base.UnixMilli(), int64(evicted+1)*2000; first != want {
		t.Fatalf("first sample at %d ms, want %d ms", first, want)
	}
	if last, want := last.Samples[len(last.Samples)-1].TS-base.UnixMilli(), int64(maxSamples+evicted)*2000; last != want {
		t.Fatalf("last sample at %d ms, want %d ms", last, want)
	}
	if a.samples.dropped() != 0 {
		t.Fatalf("the accepted report left the drop count at %d", a.samples.dropped())
	}
}

func TestAuthBackoffKeepsSampling(t *testing.T) {
	accepted := false
	workerURL, received := startCaptureHub(t, func() int {
		if accepted {
			return http.StatusNoContent
		}
		return http.StatusUnauthorized
	})
	base := time.Unix(1_000_000, 0)
	now := base
	a := newTestAgent(t, &now, workerURL, 2)

	a.tick(context.Background())
	if !a.gate.paused() {
		t.Fatal("a rejected report did not pause sending")
	}
	// The 120-second backoff, sampled every 2 seconds.
	for i := 0; i < 59; i++ {
		now = now.Add(2 * time.Second)
		a.tick(context.Background())
	}
	if bodies := received(); len(bodies) != 1 {
		t.Fatalf("the backoff sent %d reports, want 1", len(bodies))
	}
	if buffered := len(a.samples.snapshot()); buffered != 60 {
		t.Fatalf("buffered %d samples during the backoff, want 60", buffered)
	}

	now = now.Add(2 * time.Second)
	accepted = true
	a.tick(context.Background())

	bodies := received()
	if len(bodies) != 2 {
		t.Fatalf("reports = %d, want 2", len(bodies))
	}
	got := sampleOffsets(bodies[1].Samples, base)
	if len(got) != 61 {
		t.Fatalf("the report after the backoff carried %d samples, want 61: %v", len(got), got)
	}
	for i, offset := range got {
		if want := int64(i) * 2000; offset != want {
			t.Fatalf("sample %d at %d ms, want %d ms", i, offset, want)
		}
	}
}

func TestBufferedSamplesCarryTheProbesOfTheirMoment(t *testing.T) {
	workerURL, received := startCaptureHub(t, func() int { return http.StatusNoContent })
	base := time.Unix(1_000_000, 0)
	now := base
	a := newTestAgent(t, &now, workerURL, 2)
	a.cfgMu.Lock()
	a.cfg.CTNode = "ct.example.com"
	a.cfgMu.Unlock()
	a.probeMu.Lock()
	a.probes = probe.Snapshot{"ct": {RTTMS: 42, Loss: 0, OK: true}}
	a.probeMu.Unlock()

	a.tick(context.Background())
	bodies := received()
	if len(bodies) != 1 || len(bodies[0].Samples) != 1 {
		t.Fatalf("reports = %d, samples = %d, want 1 and 1", len(bodies), len(bodies[0].Samples))
	}
	raw, err := json.Marshal(bodies[0].Samples[0].Metrics)
	if err != nil {
		t.Fatal(err)
	}
	var metrics map[string]any
	if err := json.Unmarshal(raw, &metrics); err != nil {
		t.Fatal(err)
	}
	if metrics["ping_ct"] != 42.0 || metrics["loss_ct"] != 0.0 {
		t.Fatalf("the sample's CT probe is %v / %v, want 42 ms and 0 %% loss", metrics["ping_ct"], metrics["loss_ct"])
	}
	if metrics["ping_cu"] != false || metrics["loss_cu"] != false {
		t.Fatalf("an unconfigured probe is %v / %v, want false / false", metrics["ping_cu"], metrics["loss_cu"])
	}
}
