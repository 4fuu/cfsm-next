package agent

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/4fuu/cfsm-next/agent/internal/config"
	"github.com/4fuu/cfsm-next/agent/internal/metrics"
	"github.com/4fuu/cfsm-next/agent/internal/report"
)

func TestHTTPConfigResetsAttemptTimestamp(t *testing.T) {
	body := "collect_interval=2&report_interval=60&wss_report_interval=2&reset_day=1&schema_version=7&interface=&connection_mode=http&ping_mode=tcp&custom_ct=&custom_cu=&custom_cm=&custom_bd=&node_1=&node_2=&node_3=&node_4="
	sum := md5.Sum([]byte(body))
	md5Value := hex.EncodeToString(sum[:])
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestNumber := requests.Add(1)
		var payload struct {
			ID     string `json:"id"`
			Secret string `json:"secret"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		if payload.ID != "server-1" || payload.Secret != "secret" {
			t.Errorf("unexpected auth payload: %+v", payload)
		}
		if requestNumber == 1 {
			w.Header().Set("X-Agent-Config-Md5", md5Value)
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, body)
			return
		}
		if r.Header.Get("X-Agent-Config-Md5") != md5Value {
			t.Errorf("second MD5 = %q", r.Header.Get("X-Agent-Config-Md5"))
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	now := time.Unix(1000, 0)
	cfg := config.Default()
	cfg.ServerID, cfg.Secret, cfg.WorkerURL = "server-1", "secret", server.URL
	cfg.ConnectionMode = "http"
	path := filepath.Join(t.TempDir(), "config.conf")
	if err := config.Write(path, cfg); err != nil {
		t.Fatal(err)
	}
	a := &Agent{
		cfg:       cfg,
		paths:     configPaths{config: path, traffic: filepath.Join(filepath.Dir(path), "traffic.dat")},
		version:   "test",
		now:       func() time.Time { return now },
		logger:    slog.New(slog.NewTextHandler(io.Discard, nil)),
		collector: metrics.New("/"),
		http:      report.NewHTTPClient(),
		gate:      newRetryGate(func() time.Time { return now }),
	}
	firstBody, err := a.buildBody(cfg, metrics.Metrics{}, true)
	if err != nil {
		t.Fatal(err)
	}
	a.send(context.Background(), cfg, firstBody, false, now, metrics.Metrics{})
	if !a.lastPOSTAttempt.IsZero() {
		t.Fatalf("config apply did not reset the POST timestamp: %s", a.lastPOSTAttempt)
	}
	next := a.configSnapshot()
	if next.ConfigMD5 != md5Value || next.CollectInterval != 2 {
		t.Fatalf("config was not applied: %+v", next)
	}
	secondBody, err := a.buildBody(next, metrics.Metrics{}, true)
	if err != nil {
		t.Fatal(err)
	}
	a.send(context.Background(), next, secondBody, false, now, metrics.Metrics{})
	if !a.lastPOSTAttempt.Equal(now) || requests.Load() != 2 {
		t.Fatalf("timestamp=%s requests=%d", a.lastPOSTAttempt, requests.Load())
	}
}
