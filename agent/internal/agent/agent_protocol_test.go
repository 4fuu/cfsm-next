package agent

import (
	"bufio"
	"context"
	"crypto/md5"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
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
	firstBody, err := a.buildBody(cfg, metrics.Metrics{}, true, now, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	a.send(context.Background(), cfg, firstBody, false, now, metrics.Metrics{}, time.Time{})
	if !a.lastPOSTAttempt.IsZero() {
		t.Fatalf("config apply did not reset the POST timestamp: %s", a.lastPOSTAttempt)
	}
	next := a.configSnapshot()
	if next.ConfigMD5 != md5Value || next.CollectInterval != 2 {
		t.Fatalf("config was not applied: %+v", next)
	}
	secondBody, err := a.buildBody(next, metrics.Metrics{}, true, now, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	a.send(context.Background(), next, secondBody, false, now, metrics.Metrics{}, time.Time{})
	if !a.lastPOSTAttempt.Equal(now) || requests.Load() != 2 {
		t.Fatalf("timestamp=%s requests=%d", a.lastPOSTAttempt, requests.Load())
	}
}

func TestWatchScheduleOverridesAndImmediateIsSeparate(t *testing.T) {
	now := time.UnixMilli(1_000_000)
	a := &Agent{now: func() time.Time { return now }, clockOffset: 2 * time.Second, clockSynced: true}
	serverNext := now.Add(12 * time.Second)
	a.applyWatch(report.Watch{NextReportAt: serverNext, ServerTime: now.Add(2 * time.Second)})
	if !a.nextWSReport.Equal(now.Add(10 * time.Second)) {
		t.Fatalf("absolute schedule was not converted to local time: %s", a.nextWSReport)
	}
	a.applyWatch(report.Watch{NextReportAt: serverNext.Add(5 * time.Second), ServerTime: now.Add(3 * time.Second)})
	if !a.nextWSReport.Equal(now.Add(15 * time.Second)) {
		t.Fatalf("new schedule did not overwrite the old waiting instruction: %s", a.nextWSReport)
	}
	a.applyWatch(report.Watch{NextReportAt: serverNext.Add(9 * time.Second), ServerTime: now.Add(2500 * time.Millisecond)})
	if !a.nextWSReport.Equal(now.Add(15 * time.Second)) {
		t.Fatalf("stale schedule overwrote a newer acknowledgement: %s", a.nextWSReport)
	}
	requestedAt := now.Add(-500 * time.Millisecond)
	a.applyWatch(report.Watch{Immediate: true, RequestedAt: requestedAt})
	if !a.nextWSReport.Equal(now) || !a.immediateWSReport || !a.immediateRequestAt.Equal(requestedAt) {
		t.Fatalf("report_now did not request an immediate report: %s", a.nextWSReport)
	}
	body, err := a.buildBody(config.Default(), metrics.Metrics{}, true, now, requestedAt)
	if err != nil {
		t.Fatal(err)
	}
	var payload reportBody
	if err := json.Unmarshal(body, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.ReportNowAt != requestedAt.UnixMilli() {
		t.Fatalf("immediate request timestamp was not echoed: %d", payload.ReportNowAt)
	}
	a.applyWatch(report.Watch{NextReportAt: serverNext.Add(12 * time.Second), ServerTime: now.Add(4 * time.Second)})
	if !a.immediateWSReport {
		t.Fatal("a newer schedule discarded the pending immediate report")
	}
}

func TestTimingCalibrationAndAbsoluteNextReport(t *testing.T) {
	now := time.UnixMilli(1_000_000)
	a := &Agent{now: func() time.Time { return now }}
	sentAt := now
	receivedAt := now.Add(100 * time.Millisecond)
	result := report.Result{ServerTime: sentAt.Add(2*time.Second + 50*time.Millisecond), NextWSReportAt: sentAt.Add(12 * time.Second)}
	a.applyTiming(result, sentAt, receivedAt)
	if a.rtt != 100*time.Millisecond || a.clockOffset != 2*time.Second || !a.clockSynced {
		t.Fatalf("unexpected calibration: rtt=%s offset=%s synced=%v", a.rtt, a.clockOffset, a.clockSynced)
	}
	if next := a.nextReportTime(result, receivedAt); !next.Equal(receivedAt.Add(9*time.Second + 900*time.Millisecond)) {
		t.Fatalf("unexpected local next report time: %s", next)
	}
}

func TestLoopSleepsUntilTheNextReportAndNeverSpins(t *testing.T) {
	now := time.UnixMilli(1_000_000)
	a := &Agent{now: func() time.Time { return now }, wsConnected: true, nextWSReport: now.Add(700 * time.Millisecond)}
	if delay := a.tickDelay(); delay != 700*time.Millisecond {
		t.Fatalf("the loop did not wake at the report: %s", delay)
	}
	a.nextWSReport = now.Add(5 * time.Second)
	if delay := a.tickDelay(); delay != time.Second {
		t.Fatalf("a distant report must keep the one-second sample tick: %s", delay)
	}
	a.nextWSReport = now.Add(-time.Second)
	if delay := a.tickDelay(); delay != time.Second {
		t.Fatalf("an overdue report must not spin the loop: %s", delay)
	}
	a.nextWSReport = now.Add(700 * time.Millisecond)
	a.wsConnected = false
	if delay := a.tickDelay(); delay != time.Second {
		t.Fatalf("an agent without a socket has no report to wake for: %s", delay)
	}
	a.wsConnected = true
	if !a.reportSlotReached(now.Add(698*time.Millisecond)) || a.reportSlotReached(now.Add(600*time.Millisecond)) {
		t.Fatal("a report is due within the timer tolerance of its slot and not before")
	}
}

type slotReport struct {
	at   time.Time
	slot time.Time
}

// startSlotHub is a Hub that answers each report with the next absolute slot on a fixed grid.
func startSlotHub(t *testing.T, period time.Duration) (url string, arrivals <-chan slotReport) {
	t.Helper()
	reports := make(chan slotReport, 32)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			http.NotFound(w, r)
			return
		}
		conn, buffered, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		sum := sha1.Sum([]byte(r.Header.Get("Sec-WebSocket-Key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
		_, _ = fmt.Fprintf(buffered, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", base64.StdEncoding.EncodeToString(sum[:]))
		_ = buffered.Flush()
		_ = writeHubFrame(buffered, []byte(`{"type":"hello","ts":1,"protocol":"update"}`))
		var slot time.Time
		for {
			payload, err := readHubFrame(buffered)
			if err != nil {
				return
			}
			var frame struct {
				Type    string          `json:"type"`
				TS      int64           `json:"ts"`
				Metrics json.RawMessage `json:"metrics"`
			}
			if json.Unmarshal(payload, &frame) != nil {
				continue
			}
			if frame.Type == "ping" {
				pong, _ := json.Marshal(map[string]any{"type": "pong", "ts": frame.TS})
				_ = writeHubFrame(buffered, pong)
				continue
			}
			if len(frame.Metrics) == 0 {
				continue
			}
			at := time.Now()
			target := slot
			if slot.IsZero() {
				slot = at.Add(300 * time.Millisecond)
			}
			for slot.Before(at.Add(100 * time.Millisecond)) {
				slot = slot.Add(period)
			}
			time.Sleep(20 * time.Millisecond)
			serverTime := time.Now()
			ack, _ := json.Marshal(map[string]any{
				"type": "ack", "ts": serverTime.UnixMilli(), "serverTime": serverTime.UnixMilli(),
				"nextWssReportAt": slot.UnixMilli(), "nextWssReportAfterMs": slot.Sub(serverTime).Milliseconds(),
			})
			_ = writeHubFrame(buffered, ack)
			select {
			case reports <- slotReport{at: at, slot: target}:
			default:
			}
		}
	}))
	t.Cleanup(server.Close)
	return server.URL, reports
}

func writeHubFrame(writer *bufio.ReadWriter, payload []byte) error {
	header := []byte{0x81, byte(len(payload))}
	if len(payload) >= 126 {
		header = append(header, 0, 0)
		binary.BigEndian.PutUint16(header[2:], uint16(len(payload)))
	}
	if _, err := writer.Write(append(header, payload...)); err != nil {
		return err
	}
	return writer.Flush()
}

func readHubFrame(reader *bufio.ReadWriter) ([]byte, error) {
	var header [2]byte
	if _, err := io.ReadFull(reader, header[:]); err != nil {
		return nil, err
	}
	length := int(header[1] & 0x7f)
	var extended [8]byte
	switch length {
	case 126:
		if _, err := io.ReadFull(reader, extended[:2]); err != nil {
			return nil, err
		}
		length = int(binary.BigEndian.Uint16(extended[:2]))
	case 127:
		if _, err := io.ReadFull(reader, extended[:]); err != nil {
			return nil, err
		}
		length = int(binary.BigEndian.Uint64(extended[:]))
	}
	var mask [4]byte
	if header[1]&0x80 != 0 {
		if _, err := io.ReadFull(reader, mask[:]); err != nil {
			return nil, err
		}
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(reader, payload); err != nil {
		return nil, err
	}
	for i := range payload {
		payload[i] ^= mask[i%4]
	}
	return payload, nil
}

func TestAgentReportsOnTheHubsAbsoluteSlots(t *testing.T) {
	const period = 500 * time.Millisecond
	hub, arrivals := startSlotHub(t, period)
	cfg := config.Default()
	cfg.ServerID, cfg.Secret, cfg.WorkerURL = "server-1", "secret", hub+"/update"
	path := filepath.Join(t.TempDir(), "config.conf")
	if err := config.Write(path, cfg); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, Options{ConfigPath: path, ProcRoot: "/", Version: "test", Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	}()
	defer func() {
		cancel()
		<-done
	}()

	var reports []slotReport
	timeout := time.After(8 * time.Second)
	for len(reports) < 5 {
		select {
		case report := <-arrivals:
			reports = append(reports, report)
		case <-timeout:
			t.Fatalf("only %d reports arrived", len(reports))
		}
	}
	for i, report := range reports[1:] {
		if late := report.at.Sub(report.slot); late < -50*time.Millisecond || late > 400*time.Millisecond {
			t.Fatalf("report %d arrived %s after its slot", i+2, late)
		}
	}
}
