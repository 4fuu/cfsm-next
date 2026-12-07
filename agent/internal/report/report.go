package report

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	HTTPTimeout = 8 * time.Second
	AuthBackoff = 120 * time.Second
)

type Meta struct {
	Version   string
	Schema    string
	ConfigMD5 string
	UserAgent string
}

type Result struct {
	StatusCode        int
	Body              []byte
	Header            http.Header
	ViaWS             bool
	NextWSReportAfter time.Duration
	NextWSReportAt    time.Time
	NextD1WriteAfter  time.Duration
	ServerTime        time.Time
}

type Watch struct {
	NextReportAt time.Time
	ServerTime   time.Time
	RequestedAt  time.Time
	Immediate    bool
}

type StatusError struct {
	Code int
}

func (e *StatusError) Error() string {
	return fmt.Sprintf("websocket handshake HTTP %d", e.Code)
}

func IsAuthStatus(code int) bool {
	return code == http.StatusUnauthorized || code == http.StatusForbidden || code == http.StatusNotFound
}

type HTTPClient struct {
	client *http.Client
}

func NewHTTPClient() *HTTPClient {
	return &HTTPClient{client: &http.Client{Timeout: HTTPTimeout}}
}

func (c *HTTPClient) Post(ctx context.Context, rawURL string, body []byte, meta Meta) (Result, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return Result{}, err
	}
	switch strings.ToLower(u.Scheme) {
	case "ws":
		u.Scheme = "http"
	case "wss":
		u.Scheme = "https"
	case "http", "https":
	default:
		return Result{}, errors.New("invalid report URL scheme")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(body))
	if err != nil {
		return Result{}, err
	}
	setHeaders(req.Header, meta)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.client.Do(req)
	if err != nil {
		return Result{}, err
	}
	defer resp.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(resp.Body, 8193))
	if err != nil {
		return Result{}, err
	}
	if len(responseBody) > 8192 {
		return Result{}, errors.New("report response is too large")
	}
	return Result{StatusCode: resp.StatusCode, Body: responseBody, Header: resp.Header.Clone()}, nil
}

func setHeaders(header http.Header, meta Meta) {
	header.Set("Accept", "*/*")
	header.Set("User-Agent", meta.UserAgent)
	header.Set("X-Agent-Version", meta.Version)
	header.Set("X-Agent-Config-Schema", meta.Schema)
	header.Set("X-Agent-Config-Md5", meta.ConfigMD5)
}
