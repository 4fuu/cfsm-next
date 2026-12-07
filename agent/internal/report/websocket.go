package report

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	wsGUID          = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	wsMaxMessage    = 1 << 20
	wsHandshakeTime = 10 * time.Second
	wsResponseTime  = 10 * time.Second
	wsWriteTime     = 8 * time.Second
)

type WSClient struct {
	mu      sync.Mutex
	conn    *webSocketConn
	sent    bool
	results chan Result
	errs    chan error
	done    chan struct{}
	onWake  func()
	onWatch func(Watch)
	onClose func()
}

func (w *WSClient) SetWakeHandler(handler func()) {
	w.mu.Lock()
	w.onWake = handler
	w.mu.Unlock()
}

func (w *WSClient) SetWatchHandler(handler func(Watch)) {
	w.mu.Lock()
	w.onWatch = handler
	w.mu.Unlock()
}

func (w *WSClient) SetCloseHandler(handler func()) {
	w.mu.Lock()
	w.onClose = handler
	w.mu.Unlock()
}

func (w *WSClient) First() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.conn == nil || !w.sent
}

func (w *WSClient) Ping(ts int64) error {
	w.mu.Lock()
	conn := w.conn
	w.mu.Unlock()
	if conn == nil {
		return errors.New("websocket is not connected")
	}
	payload, err := json.Marshal(map[string]any{"type": "ping", "ts": ts})
	if err != nil {
		return err
	}
	if err := conn.WriteText(payload, wsWriteTime); err != nil {
		w.Close()
		return err
	}
	return nil
}

func (w *WSClient) Close() {
	w.mu.Lock()
	conn := w.conn
	if w.done != nil {
		close(w.done)
	}
	w.conn = nil
	w.sent = false
	w.results = nil
	w.errs = nil
	w.done = nil
	w.mu.Unlock()
	if conn != nil {
		_ = conn.Close()
	}
}

func (w *WSClient) Send(ctx context.Context, rawURL string, body []byte, meta Meta) (Result, error) {
	w.mu.Lock()
	if w.conn == nil {
		conn, err := dialWebSocket(ctx, rawURL, meta)
		if err != nil {
			w.mu.Unlock()
			return Result{}, err
		}
		w.conn = conn
		w.sent = false
		w.results = make(chan Result, 1)
		w.errs = make(chan error, 1)
		w.done = make(chan struct{})
		go w.readLoop(conn, w.results, w.errs, w.done)
	}
	conn := w.conn
	results := w.results
	errs := w.errs
	done := w.done
	w.mu.Unlock()

	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	if err := conn.WriteText(body, wsWriteTime); err != nil {
		w.Close()
		return Result{}, err
	}
	w.mu.Lock()
	w.sent = true
	w.mu.Unlock()

	deadline := time.NewTimer(wsResponseTime)
	defer deadline.Stop()
	select {
	case result := <-results:
		return result, nil
	case err := <-errs:
		if result, ok := bufferedResult(results); ok {
			return result, nil
		}
		w.Close()
		return Result{}, err
	case <-done:
		if result, ok := bufferedResult(results); ok {
			return result, nil
		}
		return Result{}, errors.New("websocket closed")
	case <-ctx.Done():
		w.Close()
		return Result{}, ctx.Err()
	case <-deadline.C:
		if result, ok := bufferedResult(results); ok {
			return result, nil
		}
		w.Close()
		return Result{}, errors.New("websocket response timeout")
	}
}

func bufferedResult(results <-chan Result) (Result, bool) {
	select {
	case result := <-results:
		return result, true
	default:
		return Result{}, false
	}
}

func (w *WSClient) notifyClose() {
	w.mu.Lock()
	handler := w.onClose
	w.mu.Unlock()
	if handler != nil {
		handler()
	}
}

func (w *WSClient) wake() {
	w.mu.Lock()
	handler := w.onWake
	w.mu.Unlock()
	if handler != nil {
		handler()
	}
}

func (w *WSClient) watch(instruction Watch) {
	w.mu.Lock()
	handler := w.onWatch
	w.mu.Unlock()
	if handler != nil {
		handler(instruction)
	}
}

func (w *WSClient) readLoop(conn *webSocketConn, results chan Result, errs chan error, done chan struct{}) {
	for {
		payload, err := conn.ReadMessage()
		if err != nil {
			w.notifyClose()
			var closeErr *CloseError
			if errors.As(err, &closeErr) {
				switch closeErr.Code {
				case 1008, 1013:
					status := http.StatusForbidden
					if closeErr.Code == 1013 {
						status = http.StatusConflict
					}
					select {
					case results <- Result{StatusCode: status, ViaWS: true}:
					case <-done:
					}
					return
				}
			}
			select {
			case errs <- err:
			case <-done:
			}
			return
		}
		var frame serverFrame
		if err := json.Unmarshal(payload, &frame); err != nil {
			continue
		}
		switch frame.Type {
		case "hello", "pong":
			continue
		case "watch":
			w.watch(Watch{
				NextReportAt: timeFromMillis(firstNonZero(frame.NextWSSReportAtMS, frame.NextWSSReportAtSnake)),
				ServerTime:   timeFromMillis(firstNonZero(frame.ServerTimeMS, frame.ServerTimeSnake)),
			})
			w.wake()
		case "report_now":
			w.watch(Watch{Immediate: true, RequestedAt: timeFromMillis(frame.TS)})
			w.wake()
		case "config", "remote_config":
			w.wake()
		case "error":
			code := frame.Code
			if code == 0 {
				code = http.StatusInternalServerError
			}
			select {
			case results <- Result{StatusCode: code, Body: []byte(frame.Error), ViaWS: true}:
			case <-done:
				return
			}
		case "ack":
			body, headers := frame.configBody()
			status := http.StatusNoContent
			if len(body) > 0 {
				status = http.StatusOK
			} else if frame.Code >= 400 {
				status = frame.Code
			}
			result := Result{
				StatusCode:        status,
				Body:              body,
				Header:            headers,
				ViaWS:             true,
				NextWSReportAfter: durationFromMillis(firstNonZero(frame.NextWSSReportAfterMS, frame.NextWSSReportAfterSnake)),
				NextWSReportAt:    timeFromMillis(firstNonZero(frame.NextWSSReportAtMS, frame.NextWSSReportAtSnake)),
				NextD1WriteAfter:  durationFromMillis(firstNonZero(frame.NextD1WriteAfterMS, frame.NextD1WriteAfterSnake)),
				ServerTime:        timeFromMillis(firstNonZero(frame.ServerTimeMS, frame.ServerTimeSnake)),
			}
			select {
			case results <- result:
			case <-done:
				return
			}
		}
	}
}

func firstNonZero(values ...int64) int64 {
	for _, value := range values {
		if value > 0 {
			return value
		}
	}
	return 0
}

func durationFromMillis(value int64) time.Duration {
	if value <= 0 {
		return 0
	}
	return time.Duration(value) * time.Millisecond
}

func timeFromMillis(value int64) time.Time {
	if value <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(value)
}

type serverFrame struct {
	Type                    string            `json:"type"`
	TS                      int64             `json:"ts"`
	Protocol                string            `json:"protocol"`
	Code                    int               `json:"code"`
	Error                   string            `json:"error"`
	Body                    string            `json:"body"`
	ConfigBody              string            `json:"config_body"`
	Config                  json.RawMessage   `json:"config"`
	Payload                 json.RawMessage   `json:"payload"`
	Headers                 map[string]string `json:"headers"`
	ConfigMD5               string            `json:"config_md5"`
	ConfigMD5Camel          string            `json:"configMd5"`
	MD5                     string            `json:"md5"`
	NextWSSReportAfterMS    int64             `json:"nextWssReportAfterMs"`
	NextWSSReportAfterSnake int64             `json:"next_wss_report_after_ms"`
	NextWSSReportAtMS       int64             `json:"nextWssReportAt"`
	NextWSSReportAtSnake    int64             `json:"next_wss_report_at"`
	NextD1WriteAfterMS      int64             `json:"nextD1WriteAfterMs"`
	NextD1WriteAfterSnake   int64             `json:"next_d1_write_after_ms"`
	ServerTimeMS            int64             `json:"serverTime"`
	ServerTimeSnake         int64             `json:"server_time"`
	Active                  bool              `json:"active"`
	ServerID                string            `json:"serverId"`
}

func (f serverFrame) configBody() ([]byte, http.Header) {
	body := firstNonEmpty(f.Body, f.ConfigBody, rawConfigBody(f.Config))
	md5Value := firstNonEmpty(f.ConfigMD5, f.ConfigMD5Camel, f.MD5)
	headers := http.Header{}
	for key, value := range f.Headers {
		headers.Set(key, value)
		if strings.EqualFold(key, "X-Agent-Config-Md5") {
			md5Value = firstNonEmpty(md5Value, value)
		}
	}
	payloadBody, payloadMD5, payloadHeaders := payloadConfig(f.Payload)
	if body == "" {
		body = payloadBody
		md5Value = firstNonEmpty(payloadMD5, md5Value)
	} else {
		md5Value = firstNonEmpty(md5Value, payloadMD5)
	}
	for key, value := range payloadHeaders {
		headers.Set(key, value)
	}
	if md5Value != "" {
		headers.Set("X-Agent-Config-Md5", md5Value)
	}
	return []byte(strings.TrimSpace(body)), headers
}

func payloadConfig(raw json.RawMessage) (string, string, map[string]string) {
	if len(raw) == 0 {
		return "", "", nil
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return strings.TrimSpace(text), "", nil
	}
	var payload map[string]any
	if json.Unmarshal(raw, &payload) != nil {
		return "", "", nil
	}
	headers := stringMap(payload["headers"])
	body := firstNonEmpty(stringValue(payload["body"]), stringValue(payload["config"]), anyConfigBody(payload["config"]))
	md5Value := firstNonEmpty(stringValue(payload["config_md5"]), stringValue(payload["configMd5"]), stringValue(payload["md5"]), headers["X-Agent-Config-Md5"])
	if body == "" {
		values := url.Values{}
		for _, key := range []string{"collect_interval", "report_interval", "wss_report_interval", "reset_day", "schema_version", "interface", "connection_mode", "ping_mode", "custom_ct", "custom_cu", "custom_cm", "custom_bd", "node_1", "node_2", "node_3", "node_4", "rx_correction", "tx_correction"} {
			if value, ok := payload[key]; ok {
				values.Set(key, stringValue(value))
			}
		}
		body = values.Encode()
	}
	return body, md5Value, headers
}

func anyConfigBody(raw any) string {
	data, err := json.Marshal(raw)
	if err != nil {
		return ""
	}
	return rawConfigBody(data)
}

func rawConfigBody(raw json.RawMessage) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return strings.TrimSpace(text)
	}
	var values map[string]any
	if json.Unmarshal(raw, &values) != nil {
		return ""
	}
	query := url.Values{}
	for key, value := range values {
		query.Set(key, stringValue(value))
	}
	return query.Encode()
}

func stringMap(raw any) map[string]string {
	values, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string]string, len(values))
	for key, value := range values {
		out[key] = stringValue(value)
	}
	return out
}

func stringValue(raw any) string {
	switch value := raw.(type) {
	case string:
		return strings.TrimSpace(value)
	case json.Number:
		return value.String()
	case float64:
		return fmt.Sprintf("%v", value)
	case bool:
		if value {
			return "1"
		}
		return "0"
	default:
		return ""
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}

func websocketURL(rawURL string, meta Meta) (string, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "", err
	}
	if u.Host == "" || u.User != nil {
		return "", errors.New("invalid websocket URL")
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "ws":
		u.Scheme = "ws"
	case "https", "wss":
		u.Scheme = "wss"
	default:
		return "", errors.New("invalid websocket URL scheme")
	}
	query := u.Query()
	query.Set("config_schema", meta.Schema)
	query.Set("config_md5", meta.ConfigMD5)
	u.RawQuery = query.Encode()
	return u.String(), nil
}

func websocketDialAddress(u *url.URL) string {
	if u.Port() != "" {
		return u.Host
	}
	port := "80"
	if u.Scheme == "wss" {
		port = "443"
	}
	return net.JoinHostPort(u.Hostname(), port)
}

func dialWebSocket(ctx context.Context, rawURL string, meta Meta) (*webSocketConn, error) {
	wsURL, err := websocketURL(rawURL, meta)
	if err != nil {
		return nil, err
	}
	u, err := url.Parse(wsURL)
	if err != nil {
		return nil, err
	}
	handshakeCtx, cancel := context.WithTimeout(ctx, wsHandshakeTime)
	defer cancel()
	dialer := net.Dialer{Timeout: wsHandshakeTime, KeepAlive: 30 * time.Second}
	conn, err := dialer.DialContext(handshakeCtx, "tcp", websocketDialAddress(u))
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(wsHandshakeTime)
	_ = conn.SetDeadline(deadline)
	if u.Scheme == "wss" {
		tlsConn := tls.Client(conn, &tls.Config{ServerName: u.Hostname(), MinVersion: tls.VersionTLS12})
		if err := tlsConn.HandshakeContext(handshakeCtx); err != nil {
			conn.Close()
			return nil, err
		}
		conn = tlsConn
		_ = conn.SetDeadline(deadline)
	}
	keyBytes := make([]byte, 16)
	if _, err := rand.Read(keyBytes); err != nil {
		conn.Close()
		return nil, err
	}
	key := base64.StdEncoding.EncodeToString(keyBytes)
	requestURL := *u
	if u.Scheme == "wss" {
		requestURL.Scheme = "https"
	} else {
		requestURL.Scheme = "http"
	}
	req, err := http.NewRequestWithContext(handshakeCtx, http.MethodGet, requestURL.String(), nil)
	if err != nil {
		conn.Close()
		return nil, err
	}
	setHeaders(req.Header, meta)
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Sec-WebSocket-Key", key)
	req.Header.Set("Sec-WebSocket-Version", "13")
	if err := req.Write(conn); err != nil {
		conn.Close()
		return nil, err
	}
	reader := bufio.NewReader(conn)
	resp, err := http.ReadResponse(reader, req)
	if err != nil {
		conn.Close()
		return nil, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
		resp.Body.Close()
		conn.Close()
		return nil, &StatusError{Code: resp.StatusCode}
	}
	if !headerHasToken(resp.Header, "Upgrade", "websocket") || !headerHasToken(resp.Header, "Connection", "Upgrade") {
		resp.Body.Close()
		conn.Close()
		return nil, errors.New("websocket upgrade headers are missing")
	}
	if resp.Header.Get("Sec-WebSocket-Accept") != expectedAccept(key) {
		resp.Body.Close()
		conn.Close()
		return nil, errors.New("websocket accept key is invalid")
	}
	_ = conn.SetDeadline(time.Time{})
	ws := &webSocketConn{conn: conn, reader: reader}
	_ = conn.SetReadDeadline(time.Now().Add(wsHandshakeTime))
	helloPayload, err := ws.ReadMessage()
	if err != nil {
		conn.Close()
		return nil, err
	}
	var hello serverFrame
	if err := json.Unmarshal(helloPayload, &hello); err != nil || hello.Type != "hello" || hello.Protocol != "update" {
		conn.Close()
		return nil, errors.New("invalid websocket hello")
	}
	_ = conn.SetReadDeadline(time.Time{})
	return ws, nil
}

func expectedAccept(key string) string {
	sum := sha1.Sum([]byte(key + wsGUID))
	return base64.StdEncoding.EncodeToString(sum[:])
}

func headerHasToken(header http.Header, name, wanted string) bool {
	for _, value := range header.Values(name) {
		for _, token := range strings.Split(value, ",") {
			if strings.EqualFold(strings.TrimSpace(token), wanted) {
				return true
			}
		}
	}
	return false
}

type webSocketConn struct {
	conn    net.Conn
	reader  *bufio.Reader
	writeMu sync.Mutex
}

type CloseError struct {
	Code   int
	Reason string
}

func (e *CloseError) Error() string {
	return fmt.Sprintf("websocket closed code=%d", e.Code)
}

func (c *webSocketConn) Close() error {
	return c.conn.Close()
}

func (c *webSocketConn) SetReadDeadline(deadline time.Time) error {
	return c.conn.SetReadDeadline(deadline)
}

func (c *webSocketConn) WriteText(payload []byte, timeout time.Duration) error {
	return c.writeFrame(1, payload, timeout)
}

func (c *webSocketConn) writeFrame(opcode byte, payload []byte, timeout time.Duration) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if timeout > 0 {
		_ = c.conn.SetWriteDeadline(time.Now().Add(timeout))
		defer c.conn.SetWriteDeadline(time.Time{})
	}
	var mask [4]byte
	if _, err := rand.Read(mask[:]); err != nil {
		return err
	}
	headerLength := 2
	if len(payload) >= 126 {
		headerLength += 2
	}
	if len(payload) > 0xffff {
		headerLength += 8
	}
	packet := make([]byte, headerLength+4+len(payload))
	packet[0] = 0x80 | opcode
	position := 2
	switch {
	case len(payload) < 126:
		packet[1] = 0x80 | byte(len(payload))
	case len(payload) <= 0xffff:
		packet[1] = 0x80 | 126
		binary.BigEndian.PutUint16(packet[position:position+2], uint16(len(payload)))
		position += 2
	default:
		packet[1] = 0x80 | 127
		binary.BigEndian.PutUint64(packet[position:position+8], uint64(len(payload)))
		position += 8
	}
	copy(packet[position:position+4], mask[:])
	position += 4
	for i, value := range payload {
		packet[position+i] = value ^ mask[i%4]
	}
	return writeAll(c.conn, packet)
}

func (c *webSocketConn) ReadMessage() ([]byte, error) {
	var message []byte
	var messageOpcode byte
	for {
		frame, err := c.readFrame()
		if err != nil {
			return nil, err
		}
		switch frame.opcode {
		case 9:
			if err := c.writeFrame(10, frame.payload, 5*time.Second); err != nil {
				return nil, err
			}
			continue
		case 10:
			continue
		case 8:
			_ = c.writeFrame(8, frame.payload, 5*time.Second)
			return nil, &CloseError{Code: parseCloseCode(frame.payload), Reason: string(frame.payload)}
		case 1, 2:
			if messageOpcode != 0 {
				return nil, errors.New("overlapping websocket messages")
			}
			messageOpcode = frame.opcode
			message = append(message, frame.payload...)
		case 0:
			if messageOpcode == 0 {
				return nil, errors.New("websocket continuation without message")
			}
			message = append(message, frame.payload...)
		default:
			return nil, fmt.Errorf("unsupported websocket opcode %d", frame.opcode)
		}
		if len(message) > wsMaxMessage {
			return nil, errors.New("websocket message is too large")
		}
		if frame.fin && messageOpcode != 0 {
			return message, nil
		}
	}
}

type wsFrame struct {
	fin     bool
	opcode  byte
	payload []byte
}

func (c *webSocketConn) readFrame() (wsFrame, error) {
	var header [2]byte
	if _, err := io.ReadFull(c.reader, header[:]); err != nil {
		return wsFrame{}, err
	}
	fin := header[0]&0x80 != 0
	opcode := header[0] & 0x0f
	length := uint64(header[1] & 0x7f)
	switch length {
	case 126:
		var extended [2]byte
		if _, err := io.ReadFull(c.reader, extended[:]); err != nil {
			return wsFrame{}, err
		}
		length = uint64(binary.BigEndian.Uint16(extended[:]))
	case 127:
		var extended [8]byte
		if _, err := io.ReadFull(c.reader, extended[:]); err != nil {
			return wsFrame{}, err
		}
		length = binary.BigEndian.Uint64(extended[:])
	}
	if length > wsMaxMessage {
		return wsFrame{}, errors.New("websocket frame is too large")
	}
	var mask [4]byte
	masked := header[1]&0x80 != 0
	if masked {
		if _, err := io.ReadFull(c.reader, mask[:]); err != nil {
			return wsFrame{}, err
		}
	}
	payload := make([]byte, int(length))
	if _, err := io.ReadFull(c.reader, payload); err != nil {
		return wsFrame{}, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return wsFrame{fin: fin, opcode: opcode, payload: payload}, nil
}

func parseCloseCode(payload []byte) int {
	if len(payload) < 2 {
		return 1005
	}
	return int(binary.BigEndian.Uint16(payload[:2]))
}

func writeAll(writer io.Writer, data []byte) error {
	for len(data) > 0 {
		n, err := writer.Write(data)
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
		data = data[n:]
	}
	return nil
}
