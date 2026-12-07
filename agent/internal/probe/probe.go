package probe

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	DefaultTimeout = 1500 * time.Millisecond
	DefaultPort    = 80
)

type Result struct {
	RTTMS int
	Loss  int
	OK    bool
}

type Snapshot map[string]Result

var tcpProbe = tcpPing
var lookupIPAddr = net.DefaultResolver.LookupIPAddr

const dnsCacheTTL = 5 * time.Minute

type dnsCacheEntry struct {
	ip      *net.IPAddr
	expires time.Time
}

var dnsCache = struct {
	sync.Mutex
	entries map[string]dnsCacheEntry
}{entries: make(map[string]dnsCacheEntry)}

func Round(ctx context.Context, mode, source string, targets map[string]string, timeout time.Duration) Snapshot {
	if timeout <= 0 {
		timeout = DefaultTimeout
	}
	roundCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	results := make(Snapshot, len(targets))
	if len(targets) == 0 {
		return results
	}
	type outcome struct {
		key    string
		result Result
	}
	completed := make(chan outcome, len(targets))
	var wg sync.WaitGroup
	for key, target := range targets {
		if strings.TrimSpace(target) == "" {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			var rtt int
			var err error
			if mode == "icmp" {
				rtt, err = icmpPing(roundCtx, target, source)
			} else {
				rtt, err = tcpProbe(roundCtx, target, source)
			}
			result := Result{RTTMS: -1, Loss: 100}
			if err == nil {
				result = Result{RTTMS: rtt, Loss: 0, OK: true}
			}
			completed <- outcome{key: key, result: result}
		}()
	}
	go func() {
		wg.Wait()
		close(completed)
	}()
	for outcome := range completed {
		results[outcome.key] = outcome.result
	}
	for key, target := range targets {
		if strings.TrimSpace(target) == "" {
			continue
		}
		if _, ok := results[key]; !ok {
			results[key] = Result{RTTMS: -1, Loss: 100}
		}
	}
	return results
}

func tcpPing(ctx context.Context, target, source string) (int, error) {
	host, port, err := splitTarget(target, DefaultPort)
	if err != nil {
		return 0, err
	}
	addr, err := resolve(ctx, host, source)
	if err != nil {
		return 0, err
	}
	dialer := net.Dialer{Timeout: DefaultTimeout, KeepAlive: -1}
	if source != "" {
		ip := net.ParseIP(source)
		if ip == nil {
			return 0, errors.New("invalid ping source")
		}
		dialer.LocalAddr = &net.TCPAddr{IP: ip}
	}
	start := time.Now()
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(addr.IP.String(), strconv.Itoa(port)))
	if err != nil {
		return 0, err
	}
	conn.Close()
	ms := int(time.Since(start).Milliseconds())
	if ms < 1 {
		ms = 1
	}
	return ms, nil
}

func splitTarget(target string, defaultPort int) (string, int, error) {
	target = strings.TrimSpace(target)
	if target == "" {
		return "", 0, errors.New("empty probe target")
	}
	host := target
	port := defaultPort
	if parsedHost, parsedPort, err := net.SplitHostPort(target); err == nil {
		host = parsedHost
		value, err := strconv.Atoi(parsedPort)
		if err != nil {
			return "", 0, err
		}
		port = value
	} else if strings.Count(target, ":") == 1 {
		parsedHost, parsedPort, ok := strings.Cut(target, ":")
		if !ok || parsedHost == "" || parsedPort == "" {
			return "", 0, errors.New("invalid probe target")
		}
		value, err := strconv.Atoi(parsedPort)
		if err != nil {
			return "", 0, err
		}
		host, port = parsedHost, value
	}
	host = strings.Trim(host, "[]")
	if host == "" || strings.HasPrefix(host, "-") || port < 1 || port > 65535 {
		return "", 0, errors.New("invalid probe target")
	}
	return host, port, nil
}

func resolve(ctx context.Context, host, source string) (*net.IPAddr, error) {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if ip := net.ParseIP(host); ip != nil {
		return &net.IPAddr{IP: ip}, nil
	}
	wantFamily := 0
	if ip := net.ParseIP(source); ip != nil {
		if ip.To4() != nil {
			wantFamily = 4
		} else {
			wantFamily = 6
		}
	}
	key := fmt.Sprintf("%s\x00%d", host, wantFamily)
	dnsCache.Lock()
	cached, ok := dnsCache.entries[key]
	dnsCache.Unlock()
	if ok && time.Now().Before(cached.expires) {
		return &net.IPAddr{IP: cached.ip.IP}, nil
	}

	addresses, err := lookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	for _, address := range addresses {
		if address.IP == nil {
			continue
		}
		if wantFamily == 4 && address.IP.To4() == nil {
			continue
		}
		if wantFamily == 6 && address.IP.To4() != nil {
			continue
		}
		dnsCache.Lock()
		dnsCache.entries[key] = dnsCacheEntry{ip: &net.IPAddr{IP: address.IP}, expires: time.Now().Add(dnsCacheTTL)}
		dnsCache.Unlock()
		return &net.IPAddr{IP: address.IP}, nil
	}
	return nil, fmt.Errorf("no address for %s", host)
}

type timedResult struct {
	at     time.Time
	result Result
}

type History struct {
	target  string
	samples []timedResult
}

func (h *History) Add(now time.Time, target string, result Result) {
	target = strings.TrimSpace(target)
	if target == "" || target != h.target {
		h.target = target
		h.samples = nil
	}
	if target == "" {
		return
	}
	h.samples = append(h.samples, timedResult{at: now, result: result})
	if len(h.samples) > 6 {
		copy(h.samples, h.samples[len(h.samples)-6:])
		h.samples = h.samples[:6]
	}
}

func (h History) Snapshot(now time.Time) Result {
	if h.target == "" || len(h.samples) == 0 {
		return Result{}
	}
	cutoff := now.Add(-2 * time.Minute)
	values := make([]int, 0, len(h.samples))
	lost := 0
	for _, sample := range h.samples {
		if !sample.result.OK || sample.result.RTTMS < 0 {
			lost++
			continue
		}
		if !sample.at.Before(cutoff) {
			values = append(values, sample.result.RTTMS)
		}
	}
	loss := lost * 100 / len(h.samples)
	if len(values) == 0 {
		return Result{RTTMS: -1, Loss: loss}
	}
	sort.Ints(values)
	middle := len(values) / 2
	median := values[middle]
	if len(values)%2 == 0 {
		median = (values[middle-1] + values[middle]) / 2
	}
	return Result{RTTMS: median, Loss: loss, OK: true}
}
