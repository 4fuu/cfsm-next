package publicip

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const timeout = 3 * time.Second

func LookupBoth(ctx context.Context, workerURL string) (string, string) {
	type result struct {
		network string
		ip      string
	}
	results := make(chan result, 2)
	for _, network := range []string{"tcp4", "tcp6"} {
		go func() {
			results <- result{network: network, ip: Lookup(ctx, workerURL, network)}
		}()
	}
	values := make(map[string]string, 2)
	for range 2 {
		result := <-results
		values[result.network] = result.ip
	}
	v4, v6 := values["tcp4"], values["tcp6"]
	if !valid(net.ParseIP(v4), false) {
		v4 = ""
	}
	if !valid(net.ParseIP(v6), true) {
		v6 = ""
	}
	return v4, v6
}

func Lookup(ctx context.Context, workerURL, network string) string {
	endpoint, err := traceURL(workerURL)
	if err != nil {
		return ""
	}
	dialer := &net.Dialer{Timeout: timeout, KeepAlive: -1}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, _, address string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, address)
		},
		TLSHandshakeTimeout:   timeout,
		DisableKeepAlives:     true,
		ExpectContinueTimeout: time.Second,
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport: transport,
		Timeout:   timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", "cfsm-next")
	resp, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return ""
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return ""
	}
	return extract(string(body), network == "tcp6")
}

func traceURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || u.User != nil {
		return "", fmt.Errorf("invalid worker URL")
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
	case "ws":
		u.Scheme = "http"
	case "wss":
		u.Scheme = "https"
	default:
		return "", fmt.Errorf("invalid worker URL scheme")
	}
	u.Path = "/cdn-cgi/trace"
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func extract(body string, wantV6 bool) string {
	for _, line := range strings.Split(body, "\n") {
		if value, ok := strings.CutPrefix(line, "ip="); ok {
			if ip := net.ParseIP(strings.TrimSpace(value)); valid(ip, wantV6) {
				return ip.String()
			}
		}
	}
	var payload struct {
		IP string `json:"ip"`
	}
	if json.Unmarshal([]byte(body), &payload) == nil {
		if ip := net.ParseIP(payload.IP); valid(ip, wantV6) {
			return ip.String()
		}
	}
	for _, field := range strings.Fields(body) {
		if ip := net.ParseIP(field); valid(ip, wantV6) {
			return ip.String()
		}
	}
	return ""
}

func valid(ip net.IP, wantV6 bool) bool {
	return ip != nil && (ip.To4() == nil) == wantV6
}
