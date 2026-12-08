package agent

import (
	"testing"
	"time"

	"github.com/4fuu/cfsm-next/agent/internal/metrics"
)

func TestSampleBufferBoundsAndOrder(t *testing.T) {
	var buffer sampleBuffer
	const added = maxSamples + 50
	for i := range added {
		buffer.add(metrics.Sample{TS: int64(i)})
	}
	samples := buffer.snapshot()
	if len(samples) != maxSamples {
		t.Fatalf("len = %d, want %d", len(samples), maxSamples)
	}
	if samples[0].TS != added-maxSamples || samples[maxSamples-1].TS != added-1 {
		t.Fatalf("unexpected window: first=%d last=%d", samples[0].TS, samples[maxSamples-1].TS)
	}
	buffer.clear()
	if got := buffer.snapshot(); len(got) != 0 {
		t.Fatalf("len after clear = %d", len(got))
	}
}

func TestRetryGateAuthBackoff(t *testing.T) {
	now := time.Unix(1000, 0)
	gate := newRetryGate(func() time.Time { return now })
	gate.delay(401)
	if !gate.paused() {
		t.Fatal("401 did not pause reports")
	}
	now = now.Add(119 * time.Second)
	if !gate.paused() {
		t.Fatal("gate resumed before 120 seconds")
	}
	now = now.Add(time.Second)
	if gate.paused() {
		t.Fatal("gate did not resume after 120 seconds")
	}
	gate.delay(500)
	if gate.paused() {
		t.Fatal("500 should not trigger the auth backoff")
	}
}
