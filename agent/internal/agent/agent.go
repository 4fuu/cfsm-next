package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/4fuu/cfsm-next/agent/internal/config"
	"github.com/4fuu/cfsm-next/agent/internal/metrics"
	"github.com/4fuu/cfsm-next/agent/internal/probe"
	"github.com/4fuu/cfsm-next/agent/internal/publicip"
	"github.com/4fuu/cfsm-next/agent/internal/report"
)

type Options struct {
	ConfigPath  string
	TrafficPath string
	ProcRoot    string
	Version     string
	Now         func() time.Time
	Logger      *slog.Logger
}

type Agent struct {
	cfgMu     sync.RWMutex
	cfg       config.Config
	paths     configPaths
	version   string
	now       func() time.Time
	logger    *slog.Logger
	collector *metrics.Collector
	traffic   trafficStore
	http      *report.HTTPClient
	ws        report.WSClient
	gate      retryGate
	samples   sampleBuffer

	lastCollect        time.Time
	lastMedium         time.Time
	lastFull           time.Time
	lastWSReport       time.Time
	lastWSHeartbeat    time.Time
	nextWSReport       time.Time
	lastScheduleAt     time.Time
	clockOffset        time.Duration
	clockSynced        bool
	rtt                time.Duration
	immediateWSReport  bool
	immediateRequestAt time.Time
	lastPOSTAttempt    time.Time
	nextWSRetry        time.Time
	wsConnected        bool
	monthlyRX          uint64
	monthlyTX          uint64

	probeMu   sync.RWMutex
	probes    probe.Snapshot
	ipv4      string
	ipv6      string
	wake      chan struct{}
	watchWake chan report.Watch
	wsClosed  chan struct{}
}

type configPaths struct {
	config  string
	traffic string
}

type reportBody struct {
	ID                string           `json:"id,omitempty"`
	Secret            string           `json:"secret,omitempty"`
	Metrics           metrics.Metrics  `json:"metrics"`
	Samples           []metrics.Sample `json:"samples,omitempty"`
	CollectInterval   int              `json:"collect_interval"`
	ReportInterval    int              `json:"report_interval"`
	WSSReportInterval int              `json:"wss_report_interval,omitempty"`
	ConfigSchema      string           `json:"config_schema,omitempty"`
	ConfigMD5         string           `json:"config_md5,omitempty"`
	AgentVersion      string           `json:"agent_version,omitempty"`
	SentAt            int64            `json:"sent_at,omitempty"`
	RTTMs             int64            `json:"rtt_ms,omitempty"`
	ReportNowAt       int64            `json:"report_now_at,omitempty"`
	RXCorrection      *float64         `json:"rx_correction,omitempty"`
	TXCorrection      *float64         `json:"tx_correction,omitempty"`
}

func Run(ctx context.Context, options Options) error {
	if options.Now == nil {
		options.Now = time.Now
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	if options.ConfigPath == "" {
		return errors.New("config path is required")
	}
	cfg, err := config.Read(options.ConfigPath)
	if err != nil {
		return fmt.Errorf("read config: %w", err)
	}
	trafficPath := options.TrafficPath
	if trafficPath == "" {
		trafficPath = filepath.Join(filepath.Dir(options.ConfigPath), "traffic.dat")
	}
	a := &Agent{
		cfg:       cfg,
		paths:     configPaths{config: options.ConfigPath, traffic: trafficPath},
		version:   options.Version,
		now:       options.Now,
		logger:    options.Logger,
		collector: metrics.New(options.ProcRoot),
		traffic:   trafficStore{path: trafficPath},
		http:      report.NewHTTPClient(),
		gate:      newRetryGate(options.Now),
		wake:      make(chan struct{}, 1),
		watchWake: make(chan report.Watch, 1),
		wsClosed:  make(chan struct{}, 1),
	}
	a.ws.SetWakeHandler(func() { signalWake(a.wake) })
	a.ws.SetWatchHandler(func(instruction report.Watch) {
		select {
		case <-a.watchWake:
		default:
		}
		select {
		case a.watchWake <- instruction:
		default:
		}
	})
	a.ws.SetCloseHandler(func() { signalWake(a.wsClosed) })
	defer a.ws.Close()
	a.logger.Info("agent started", "version", a.version, "connection_mode", cfg.ConnectionMode)
	go a.probeWorker(ctx)
	go a.publicIPWorker(ctx)
	return a.loop(ctx)
}

func (a *Agent) loop(ctx context.Context) error {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			a.logger.Info("agent stopped")
			return nil
		case <-a.wake:
		case instruction := <-a.watchWake:
			a.applyWatch(instruction)
		case <-a.wsClosed:
			a.wsConnected = false
			a.lastWSHeartbeat = time.Time{}
			a.nextWSReport = time.Time{}
			a.lastPOSTAttempt = time.Time{}
		case <-timer.C:
		}
		a.tick(ctx)
		resetTimer(timer, a.tickDelay())
	}
}

// The loop ticks at least once a second to collect samples, and wakes at a
// scheduled WebSocket report when that comes sooner.
func (a *Agent) tickDelay() time.Duration {
	if a.wsConnected && !a.nextWSReport.IsZero() {
		if until := a.nextWSReport.Sub(a.now()); until > 0 && until < time.Second {
			return until
		}
	}
	return time.Second
}

func resetTimer(timer *time.Timer, delay time.Duration) {
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
	timer.Reset(delay)
}

func (a *Agent) configSnapshot() config.Config {
	a.cfgMu.RLock()
	defer a.cfgMu.RUnlock()
	return a.cfg
}

const reportTolerance = 5 * time.Millisecond

// The loop's timer aims at the slot, so a wall clock that trails the timer by
// microseconds must not cost a whole tick; at most reportTolerance is sent early.
func (a *Agent) reportSlotReached(now time.Time) bool {
	return !a.nextWSReport.IsZero() && !now.Add(reportTolerance).Before(a.nextWSReport)
}

func (a *Agent) applyWatch(instruction report.Watch) {
	now := a.now()
	if !instruction.ServerTime.IsZero() && !a.clockSynced {
		a.clockOffset = instruction.ServerTime.Sub(now)
		a.clockSynced = true
	}
	if instruction.Immediate {
		a.immediateWSReport = true
		a.immediateRequestAt = instruction.RequestedAt
		a.nextWSReport = now
		return
	}
	if !instruction.ServerTime.IsZero() && !a.lastScheduleAt.IsZero() && !instruction.ServerTime.After(a.lastScheduleAt) {
		return
	}
	if !instruction.NextReportAt.IsZero() {
		a.nextWSReport = instruction.NextReportAt.Add(-a.clockOffset)
		if !instruction.ServerTime.IsZero() {
			a.lastScheduleAt = instruction.ServerTime
		}
	}
}

func (a *Agent) applyTiming(result report.Result, sentAt, receivedAt time.Time) {
	if result.ServerTime.IsZero() {
		return
	}
	rtt := receivedAt.Sub(sentAt)
	if rtt <= 0 || rtt > 30*time.Second {
		return
	}
	offset := result.ServerTime.Sub(sentAt) - rtt/2
	delta := offset - a.clockOffset
	if !a.clockSynced || delta < -5*time.Second || delta > 5*time.Second {
		a.clockOffset = offset
	} else {
		a.clockOffset += delta / 3
	}
	a.clockSynced = true
	a.rtt = rtt
	if a.lastScheduleAt.IsZero() || result.ServerTime.After(a.lastScheduleAt) {
		a.lastScheduleAt = result.ServerTime
	}
}

func (a *Agent) nextReportTime(result report.Result, now time.Time) time.Time {
	if !result.NextWSReportAt.IsZero() {
		return result.NextWSReportAt.Add(-a.clockOffset)
	}
	if result.NextWSReportAfter > 0 {
		return now.Add(result.NextWSReportAfter)
	}
	return now.Add(time.Duration(a.configSnapshot().WSSReportInterval) * time.Second)
}

func (a *Agent) tick(ctx context.Context) {
	now := a.now()
	cfg := a.configSnapshot()
	// A rejected report pauses sending, not sampling: the buffer keeps filling
	// so the next accepted report carries the whole gap.
	paused := a.gate.paused()
	immediate := a.immediateWSReport
	immediateAt := a.immediateRequestAt
	if !paused {
		a.immediateWSReport = false
		a.immediateRequestAt = time.Time{}
	}
	reportInterval := time.Duration(cfg.ReportInterval) * time.Second
	wssInterval := time.Duration(cfg.WSSReportInterval) * time.Second
	postDue := a.lastPOSTAttempt.IsZero() || now.Sub(a.lastPOSTAttempt) >= reportInterval
	wsDue := immediate || a.lastWSReport.IsZero() || a.reportSlotReached(now) || (a.nextWSReport.IsZero() && now.Sub(a.lastWSReport) >= wssInterval)
	reportDue := postDue || immediate
	if cfg.ConnectionMode == "auto" && a.wsConnected {
		reportDue = wsDue
	}
	if paused {
		reportDue = false
	}
	collectInterval := time.Duration(cfg.EffectiveCollectInterval()) * time.Second
	sampleDue := a.lastCollect.IsZero() || now.Sub(a.lastCollect) >= collectInterval
	heartbeatDue := a.wsConnected && (a.lastWSHeartbeat.IsZero() || now.Sub(a.lastWSHeartbeat) >= 30*time.Second)
	if heartbeatDue {
		if err := a.ws.Ping(now.UnixMilli()); err != nil {
			a.wsConnected = false
			a.lastWSHeartbeat = time.Time{}
			a.nextWSReport = time.Time{}
			a.nextWSRetry = now.Add(time.Minute)
			a.logger.Warn("websocket heartbeat failed", "error", err)
		} else {
			a.lastWSHeartbeat = now
		}
	}
	if !reportDue && !sampleDue {
		return
	}
	medium := reportDue && (a.lastMedium.IsZero() || now.Sub(a.lastMedium) >= 10*time.Second)
	full := reportDue && (a.lastFull.IsZero() || now.Sub(a.lastFull) >= reportInterval)
	m, networkOK := a.collector.Collect(now, cfg.Interface, full || medium)
	a.applyNetworkSnapshot(&m, cfg)
	if medium {
		a.lastMedium = now
	}
	if full {
		a.lastMedium = now
		if networkOK {
			var err error
			a.monthlyRX, a.monthlyTX, err = a.traffic.update(now, m.NetRX, m.NetTX, cfg.Interface, cfg.ResetDay)
			if err != nil {
				a.logger.Warn("monthly traffic checkpoint failed", "error", err)
			}
		} else if a.lastFull.IsZero() {
			a.monthlyRX, a.monthlyTX = a.traffic.totals(now, cfg.Interface, cfg.ResetDay)
		}
		if a.monthlyRX == 0 && a.monthlyTX == 0 {
			a.monthlyRX, a.monthlyTX = a.traffic.totals(now, cfg.Interface, cfg.ResetDay)
		}
		m.NetRXMonthly = a.monthlyRX
		m.NetTXMonthly = a.monthlyTX
		a.lastFull = now
	}
	if sampleDue {
		if cfg.CollectInterval > 0 {
			a.samples.add(m.Sample(now.UnixMilli()))
		}
		a.lastCollect = now
	}
	if !reportDue {
		return
	}
	preferWS := false
	if cfg.ConnectionMode == "auto" && !now.Before(a.nextWSRetry) {
		if a.wsConnected {
			preferWS = wsDue
		} else {
			preferWS = postDue
		}
	}
	includeAuth := !preferWS || a.ws.First()
	body, err := a.buildBody(cfg, m, includeAuth, now, immediateAt)
	if err != nil {
		a.logger.Warn("marshal report failed", "error", err)
		return
	}
	a.send(ctx, cfg, body, preferWS, now, m, immediateAt)
}

func (a *Agent) buildBody(cfg config.Config, m metrics.Metrics, includeAuth bool, now, immediateAt time.Time) ([]byte, error) {
	body := reportBody{
		Metrics:           m,
		Samples:           a.samples.snapshot(),
		CollectInterval:   cfg.CollectInterval,
		ReportInterval:    cfg.ReportInterval,
		WSSReportInterval: cfg.WSSReportInterval,
		ConfigSchema:      config.SchemaVersion,
		ConfigMD5:         cfg.ConfigMD5,
		AgentVersion:      a.version,
		SentAt:            now.UnixMilli(),
		RTTMs:             a.rtt.Milliseconds(),
		RXCorrection:      cfg.PendingRXCorrection,
		TXCorrection:      cfg.PendingTXCorrection,
	}
	if !immediateAt.IsZero() {
		body.ReportNowAt = immediateAt.UnixMilli()
	}
	if includeAuth {
		body.ID = cfg.ServerID
		body.Secret = cfg.Secret
	}
	return json.Marshal(body)
}

// send reports and drops the buffered samples only once the Worker has taken
// them, so a failed attempt leaves the gap to be carried by the next one.
func (a *Agent) send(ctx context.Context, cfg config.Config, body []byte, preferWS bool, now time.Time, m metrics.Metrics, immediateAt time.Time) {
	meta := report.Meta{
		Version:   a.version,
		Schema:    config.SchemaVersion,
		ConfigMD5: cfg.ConfigMD5,
		UserAgent: cfg.UserAgent,
	}
	if preferWS {
		sentAt := a.now()
		result, err := a.ws.Send(ctx, cfg.WorkerURL, body, meta)
		receivedAt := a.now()
		if err == nil && result.StatusCode >= 200 && result.StatusCode < 300 {
			a.wsConnected = true
			a.nextWSRetry = time.Time{}
			a.handleResult(cfg, result, m)
			a.applyTiming(result, sentAt, receivedAt)
			a.lastWSReport = now
			a.lastWSHeartbeat = now
			a.lastPOSTAttempt = now
			a.nextWSReport = a.nextReportTime(result, receivedAt)
			a.acceptSamples()
			return
		}
		a.wsConnected = false
		a.nextWSReport = time.Time{}
		a.ws.Close()
		if err == nil && report.IsAuthStatus(result.StatusCode) {
			a.handleResult(cfg, result, m)
			return
		}
		var statusErr *report.StatusError
		if errors.As(err, &statusErr) && report.IsAuthStatus(statusErr.Code) {
			a.gate.delay(statusErr.Code)
			a.logger.Warn("websocket rejected", "status", statusErr.Code, "backoff", report.AuthBackoff)
			return
		}
		a.nextWSRetry = now.Add(time.Minute)
		if err != nil {
			a.logger.Warn("websocket unavailable; falling back to POST", "error", err)
		} else {
			a.logger.Warn("websocket report failed; falling back to POST", "status", result.StatusCode, "response", strings.TrimSpace(string(result.Body)))
		}
	}
	if preferWS {
		fallbackBody, err := a.buildBody(cfg, m, true, now, immediateAt)
		if err != nil {
			a.logger.Warn("marshal fallback report failed", "error", err)
			return
		}
		body = fallbackBody
	}
	a.lastPOSTAttempt = now
	result, err := a.http.Post(ctx, cfg.WorkerURL, body, meta)
	if err != nil {
		a.logger.Warn("POST report failed", "error", err)
		return
	}
	if result.StatusCode >= 200 && result.StatusCode < 300 {
		a.acceptSamples()
	}
	a.handleResult(cfg, result, m)
}

// acceptSamples drops the samples the Worker has just taken. The ring overflows
// silently while reports keep failing, so a report that lost its oldest samples
// says so once.
func (a *Agent) acceptSamples() {
	if dropped := a.samples.dropped(); dropped > 0 {
		a.logger.Warn("oldest samples were dropped while reporting was failing", "dropped", dropped, "kept", maxSamples)
	}
	a.samples.clear()
}

func (a *Agent) handleResult(cfg config.Config, result report.Result, m metrics.Metrics) {
	if result.StatusCode < 200 || result.StatusCode >= 300 {
		if report.IsAuthStatus(result.StatusCode) {
			a.gate.delay(result.StatusCode)
			a.logger.Warn("report rejected", "status", result.StatusCode, "backoff", report.AuthBackoff)
		} else {
			a.logger.Warn("report failed", "status", result.StatusCode)
		}
		return
	}
	a.gate.clear()
	if result.StatusCode == 200 && len(result.Body) > 0 {
		raw := strings.TrimSpace(string(result.Body))
		if raw != "{}" && !strings.EqualFold(raw, "OK") {
			if err := a.applyConfig(cfg, result.Body, result.Header.Get("X-Agent-Config-Md5"), m); err != nil {
				a.logger.Warn("remote config rejected", "error", err)
			}
			return
		}
	}
	a.clearPendingCorrections()
}

func (a *Agent) applyConfig(current config.Config, body []byte, md5Value string, m metrics.Metrics) error {
	next, err := config.ApplyRemote(current, body, md5Value)
	if err != nil {
		return err
	}
	if next.PendingRXCorrection != nil || next.PendingTXCorrection != nil {
		if err := a.traffic.correct(a.now(), m.NetRX, m.NetTX, next.Interface, next.PendingRXCorrection, next.PendingTXCorrection); err != nil {
			return err
		}
	}
	if err := config.Write(a.paths.config, next); err != nil {
		return err
	}
	a.cfgMu.Lock()
	a.cfg = next
	a.cfgMu.Unlock()
	a.collector.ResetNetwork(next.Interface)
	a.lastCollect = time.Time{}
	a.lastMedium = time.Time{}
	a.lastFull = time.Time{}
	a.lastWSReport = time.Time{}
	a.lastWSHeartbeat = time.Time{}
	a.nextWSReport = time.Time{}
	a.lastPOSTAttempt = time.Time{}
	a.nextWSRetry = time.Time{}
	if next.ConnectionMode == "http" {
		a.ws.Close()
		a.wsConnected = false
	}
	a.logger.Info("remote config applied", "md5", next.ConfigMD5, "connection_mode", next.ConnectionMode)
	signalWake(a.wake)
	return nil
}

func (a *Agent) clearPendingCorrections() {
	a.cfgMu.Lock()
	defer a.cfgMu.Unlock()
	if a.cfg.PendingRXCorrection != nil || a.cfg.PendingTXCorrection != nil {
		a.cfg.PendingRXCorrection = nil
		a.cfg.PendingTXCorrection = nil
	}
}

func (a *Agent) applyNetworkSnapshot(m *metrics.Metrics, cfg config.Config) {
	a.probeMu.RLock()
	m.IPv4, m.IPv6 = a.ipv4, a.ipv6
	probes := a.probes
	a.probeMu.RUnlock()
	if m.IPv4 == "" {
		m.IPv4 = "0"
	}
	if m.IPv6 == "" {
		m.IPv6 = "0"
	}
	for _, target := range []struct {
		key     string
		address string
	}{
		{"ct", cfg.CTNode}, {"cu", cfg.CUNode}, {"cm", cfg.CMNode}, {"bd", cfg.BDNode},
		{"node_1", cfg.Node1}, {"node_2", cfg.Node2}, {"node_3", cfg.Node3}, {"node_4", cfg.Node4},
	} {
		if target.address == "" {
			m.SetProbe(target.key, false, false)
			continue
		}
		result, ok := probes[target.key]
		if !ok || !result.OK {
			m.SetProbe(target.key, nil, 100)
			continue
		}
		m.SetProbe(target.key, result.RTTMS, result.Loss)
	}
}

func (a *Agent) probeWorker(ctx context.Context) {
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	histories := make(map[string]*probe.History)
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-timer.C:
			a.runProbeRound(ctx, now, histories)
			resetTimer(timer, 5*time.Second)
		}
	}
}

func (a *Agent) runProbeRound(ctx context.Context, now time.Time, histories map[string]*probe.History) {
	cfg := a.configSnapshot()
	targets := map[string]string{
		"ct": cfg.CTNode, "cu": cfg.CUNode, "cm": cfg.CMNode, "bd": cfg.BDNode,
		"node_1": cfg.Node1, "node_2": cfg.Node2, "node_3": cfg.Node3, "node_4": cfg.Node4,
	}
	results := probe.Round(ctx, cfg.PingMode, cfg.PingSource, targets, 3*time.Second)
	snapshot := make(probe.Snapshot, len(results))
	for key, target := range targets {
		if target == "" {
			continue
		}
		history := histories[key]
		if history == nil {
			history = &probe.History{}
			histories[key] = history
		}
		history.Add(now, cfg.PingMode+"\x00"+target, results[key])
		snapshot[key] = history.Snapshot(now)
	}
	a.probeMu.Lock()
	a.probes = snapshot
	a.probeMu.Unlock()
}

func (a *Agent) publicIPWorker(ctx context.Context) {
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			a.lookupPublicIPs(ctx)
			resetTimer(timer, 10*time.Minute)
		}
	}
}

func (a *Agent) lookupPublicIPs(ctx context.Context) {
	cfg := a.configSnapshot()
	lookupCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	v4, v6 := publicip.LookupBoth(lookupCtx, cfg.WorkerURL)
	if v4 == "" && v6 == "" {
		return
	}
	a.probeMu.Lock()
	if v4 != "" {
		a.ipv4 = v4
	}
	if v6 != "" {
		a.ipv6 = v6
	}
	a.probeMu.Unlock()
}

func signalWake(wake chan struct{}) {
	select {
	case wake <- struct{}{}:
	default:
	}
}
