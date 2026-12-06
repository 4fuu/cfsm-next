package agent

import (
	"time"

	"github.com/4fuu/cfsm-next/agent/internal/report"
)

type retryGate struct {
	now         func() time.Time
	pausedUntil time.Time
}

func newRetryGate(now func() time.Time) retryGate {
	return retryGate{now: now}
}

func (g *retryGate) paused() bool {
	return g.now().Before(g.pausedUntil)
}

func (g *retryGate) delay(status int) {
	if !report.IsAuthStatus(status) {
		return
	}
	until := g.now().Add(report.AuthBackoff)
	if until.After(g.pausedUntil) {
		g.pausedUntil = until
	}
}

func (g *retryGate) clear() {
	g.pausedUntil = time.Time{}
}
