package report_test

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
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/4fuu/cfsm-next/agent/internal/config"
	"github.com/4fuu/cfsm-next/agent/internal/report"
)

func remoteBody() string {
	return "collect_interval=2&report_interval=60&wss_report_interval=2&reset_day=1&schema_version=7&interface=&connection_mode=http&ping_mode=tcp&custom_ct=&custom_cu=&custom_cm=&custom_bd=&node_1=&node_2=&node_3=&node_4="
}

func remoteMD5(body string) string {
	sum := md5.Sum([]byte(body))
	return hex.EncodeToString(sum[:])
}

func testMeta(md5Value string) report.Meta {
	return report.Meta{Version: "test-version", Schema: config.SchemaVersion, ConfigMD5: md5Value, UserAgent: "test-agent"}
}

func TestHTTPConfigThenNoContent(t *testing.T) {
	body := remoteBody()
	md5Value := remoteMD5(body)
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestNumber := requests.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/update" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("X-Agent-Version") != "test-version" || r.Header.Get("X-Agent-Config-Schema") != "7" {
			t.Errorf("unexpected agent headers: %v", r.Header)
		}
		var payload struct {
			ID     string `json:"id"`
			Secret string `json:"secret"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		if payload.ID != "server-1" || payload.Secret != "test-secret" {
			t.Errorf("unexpected auth payload: %+v", payload)
		}
		if requestNumber == 1 {
			if r.Header.Get("X-Agent-Config-Md5") != "none" {
				t.Errorf("first MD5 = %q", r.Header.Get("X-Agent-Config-Md5"))
			}
			w.Header().Set("Content-Type", "application/x-www-form-urlencoded")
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
	client := report.NewHTTPClient()
	result, err := client.Post(context.Background(), server.URL+"/update", []byte(`{"id":"server-1","secret":"test-secret","metrics":{}}`), testMeta("none"))
	if err != nil {
		t.Fatal(err)
	}
	if result.StatusCode != 200 {
		t.Fatalf("first status = %d", result.StatusCode)
	}
	current := config.Default()
	current.ServerID = "server-1"
	current.Secret = "test-secret"
	current.WorkerURL = server.URL + "/update"
	next, err := config.ApplyRemote(current, result.Body, result.Header.Get("X-Agent-Config-Md5"))
	if err != nil {
		t.Fatal(err)
	}
	if next.CollectInterval != 2 || next.ConnectionMode != "http" || next.ConfigMD5 != md5Value {
		t.Fatalf("config was not applied: %+v", next)
	}
	result, err = client.Post(context.Background(), server.URL+"/update", []byte(`{"id":"server-1","secret":"test-secret","metrics":{}}`), testMeta(next.ConfigMD5))
	if err != nil {
		t.Fatal(err)
	}
	if result.StatusCode != 204 || requests.Load() != 2 {
		t.Fatalf("status=%d requests=%d, want 204 and 2", result.StatusCode, requests.Load())
	}
}

func TestHTTPWrongSecretGets401AndAuthBackoff(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Secret string `json:"secret"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		if payload.Secret != "correct" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	client := report.NewHTTPClient()
	result, err := client.Post(context.Background(), server.URL, []byte(`{"id":"server-1","secret":"wrong"}`), testMeta("none"))
	if err != nil {
		t.Fatal(err)
	}
	if result.StatusCode != 401 || !report.IsAuthStatus(result.StatusCode) || report.AuthBackoff != 120*time.Second {
		t.Fatalf("unexpected auth result: status=%d backoff=%s", result.StatusCode, report.AuthBackoff)
	}
}

func TestWebSocketFirstFrameAuthAndConfigAck(t *testing.T) {
	body := remoteBody()
	md5Value := remoteMD5(body)
	errors := make(chan error, 4)
	var frames atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			http.Error(w, "upgrade required", http.StatusBadRequest)
			return
		}
		if r.URL.Query().Get("config_schema") != "7" || r.URL.Query().Get("config_md5") != "none" {
			errors <- fmt.Errorf("unexpected handshake query: %s", r.URL.RawQuery)
		}
		if r.Header.Get("X-Agent-Version") != "test-version" {
			errors <- fmt.Errorf("missing version header")
		}
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			errors <- fmt.Errorf("hijacking unavailable")
			return
		}
		conn, buffered, err := hijacker.Hijack()
		if err != nil {
			errors <- err
			return
		}
		defer conn.Close()
		key := r.Header.Get("Sec-WebSocket-Key")
		sum := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
		_, _ = fmt.Fprintf(buffered, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", base64.StdEncoding.EncodeToString(sum[:]))
		_ = buffered.Flush()
		if err := writeServerFrame(buffered, []byte(`{"type":"hello","protocol":"update","ts":1}`)); err != nil {
			errors <- err
			return
		}
		if err := buffered.Flush(); err != nil {
			errors <- err
			return
		}
		for frames.Load() < 3 {
			payload, err := readClientFrame(buffered.Reader)
			if err != nil {
				errors <- err
				return
			}
			frameNumber := frames.Add(1)
			if frameNumber == 3 {
				var ping struct {
					Type string `json:"type"`
					TS   int64  `json:"ts"`
				}
				if err := json.Unmarshal(payload, &ping); err != nil {
					errors <- err
					return
				}
				if ping.Type != "ping" || ping.TS != 123 {
					errors <- fmt.Errorf("unexpected heartbeat: %+v", ping)
					return
				}
				if err := writeServerFrame(buffered, []byte(`{"type":"pong","ts":123}`)); err != nil {
					errors <- err
					return
				}
				if err := buffered.Flush(); err != nil {
					errors <- err
					return
				}
				continue
			}
			var frame struct {
				ID     string `json:"id"`
				Secret string `json:"secret"`
			}
			if err := json.Unmarshal(payload, &frame); err != nil {
				errors <- err
				return
			}
			if frameNumber == 1 && (frame.ID != "server-1" || frame.Secret != "test-secret") {
				errors <- fmt.Errorf("first frame omitted auth: %+v", frame)
			}
			if frameNumber == 2 && (frame.ID != "" || frame.Secret != "") {
				errors <- fmt.Errorf("second frame repeated auth: %+v", frame)
			}
			ack := `{"type":"ack","ts":1}`
			if frameNumber == 1 {
				encoded, _ := json.Marshal(map[string]any{
					"type": "ack", "ts": 1, "body": body,
					"config_md5":           md5Value,
					"nextWssReportAfterMs": 60000,
					"nextWssReportAt":      61000,
					"nextD1WriteAfterMs":   60000,
					"serverTime":           1000,
					"payload": map[string]any{
						"wss_report_interval": 2,
						"collect_interval":    2,
						"config_md5":          md5Value,
					},
				})
				ack = string(encoded)
			}
			if frameNumber == 1 {
				if err := writeServerFrame(buffered, []byte(`{"type":"config","body":"unsolicited=1"}`)); err != nil {
					errors <- err
					return
				}
			}
			if err := writeServerFrame(buffered, []byte(ack)); err != nil {
				errors <- err
				return
			}
			if frameNumber == 1 {
				if err := writeServerFrame(buffered, []byte(`{"type":"watch","active":true,"serverId":"server-1","nextWssReportAt":61000,"serverTime":1000}`)); err != nil {
					errors <- err
					return
				}
				if err := writeServerFrame(buffered, []byte(`{"type":"report_now","serverId":"server-1","ts":1000}`)); err != nil {
					errors <- err
					return
				}
			}
			if err := buffered.Flush(); err != nil {
				errors <- err
				return
			}
		}
	}))
	defer server.Close()
	client := &report.WSClient{}
	defer client.Close()
	wake := make(chan struct{}, 4)
	watches := make(chan report.Watch, 4)
	client.SetWakeHandler(func() { wake <- struct{}{} })
	client.SetWatchHandler(func(instruction report.Watch) { watches <- instruction })
	first, err := client.Send(context.Background(), server.URL, []byte(`{"id":"server-1","secret":"test-secret","metrics":{}}`), testMeta("none"))
	if err != nil {
		t.Fatal(err)
	}
	if first.StatusCode != 200 || !first.ViaWS {
		t.Fatalf("unexpected first result: %+v", first)
	}
	if string(first.Body) != body || first.NextWSReportAfter != 60*time.Second || first.NextD1WriteAfter != 60*time.Second {
		t.Fatalf("unexpected config body or hints: body=%q next=%s d1=%s", first.Body, first.NextWSReportAfter, first.NextD1WriteAfter)
	}
	if !first.NextWSReportAt.Equal(time.UnixMilli(61000)) || !first.ServerTime.Equal(time.UnixMilli(1000)) {
		t.Fatalf("unexpected absolute schedule: next=%s server=%s", first.NextWSReportAt, first.ServerTime)
	}
	if _, err := config.ApplyRemote(config.Default(), first.Body, first.Header.Get("X-Agent-Config-Md5")); err != nil {
		t.Fatal(err)
	}
	select {
	case <-wake:
	case <-time.After(time.Second):
		t.Fatal("watch frame did not wake the client")
	}
	var schedule, immediate report.Watch
	select {
	case schedule = <-watches:
	case <-time.After(time.Second):
		t.Fatal("watch schedule was not delivered")
	}
	select {
	case immediate = <-watches:
	case <-time.After(time.Second):
		t.Fatal("report_now was not delivered")
	}
	if schedule.Immediate || !schedule.NextReportAt.Equal(time.UnixMilli(61000)) || !schedule.ServerTime.Equal(time.UnixMilli(1000)) {
		t.Fatalf("unexpected watch schedule: %+v", schedule)
	}
	if !immediate.Immediate || !immediate.NextReportAt.IsZero() || !immediate.RequestedAt.Equal(time.UnixMilli(1000)) {
		t.Fatalf("report_now was not separate from the schedule: %+v", immediate)
	}
	second, err := client.Send(context.Background(), server.URL, []byte(`{"metrics":{}}`), testMeta(md5Value))
	if err != nil {
		t.Fatal(err)
	}
	if second.StatusCode != 204 || frames.Load() != 2 {
		t.Fatalf("status=%d frames=%d, want 204 and 2", second.StatusCode, frames.Load())
	}
	if err := client.Ping(123); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Second)
	for frames.Load() < 3 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if frames.Load() != 3 {
		t.Fatalf("frames=%d, want 3 including heartbeat", frames.Load())
	}
	select {
	case err := <-errors:
		t.Fatal(err)
	default:
	}
}

func TestWebSocketHandshake401(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	client := &report.WSClient{}
	defer client.Close()
	_, err := client.Send(context.Background(), server.URL, []byte(`{}`), testMeta("none"))
	status, ok := err.(*report.StatusError)
	if !ok || status.Code != 401 {
		t.Fatalf("error = %v, want StatusError 401", err)
	}
}

func writeServerFrame(writer io.Writer, payload []byte) error {
	header := []byte{0x81}
	switch {
	case len(payload) < 126:
		header = append(header, byte(len(payload)))
	case len(payload) <= 0xffff:
		header = append(header, 126, byte(len(payload)>>8), byte(len(payload)))
	default:
		header = append(header, 127)
		extended := make([]byte, 8)
		binary.BigEndian.PutUint64(extended, uint64(len(payload)))
		header = append(header, extended...)
	}
	if _, err := writer.Write(header); err != nil {
		return err
	}
	_, err := writer.Write(payload)
	return err
}

func readClientFrame(reader *bufio.Reader) ([]byte, error) {
	var header [2]byte
	if _, err := io.ReadFull(reader, header[:]); err != nil {
		return nil, err
	}
	if header[0]&0x80 == 0 || header[0]&0x0f != 1 || header[1]&0x80 == 0 {
		return nil, fmt.Errorf("expected a masked text frame")
	}
	length := uint64(header[1] & 0x7f)
	if length == 126 {
		var extended [2]byte
		if _, err := io.ReadFull(reader, extended[:]); err != nil {
			return nil, err
		}
		length = uint64(binary.BigEndian.Uint16(extended[:]))
	} else if length == 127 {
		var extended [8]byte
		if _, err := io.ReadFull(reader, extended[:]); err != nil {
			return nil, err
		}
		length = binary.BigEndian.Uint64(extended[:])
	}
	var mask [4]byte
	if _, err := io.ReadFull(reader, mask[:]); err != nil {
		return nil, err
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
