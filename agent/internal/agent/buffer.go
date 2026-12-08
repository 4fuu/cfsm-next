package agent

import "github.com/4fuu/cfsm-next/agent/internal/metrics"

// maxSamples is the most samples one report carries, the Hub's
// MAX_REPORT_SAMPLES. It bounds the samples held between accepted reports: a
// report that keeps failing for longer than this span loses its oldest
// samples, never its newest.
const maxSamples = 3600

type sampleBuffer struct {
	samples [maxSamples]metrics.Sample
	start   int
	count   int
	evicted int
}

func (b *sampleBuffer) add(sample metrics.Sample) {
	if b.count == maxSamples {
		b.evicted++
	}
	if b.count < maxSamples {
		b.samples[(b.start+b.count)%maxSamples] = sample
		b.count++
		return
	}
	b.samples[b.start] = sample
	b.start = (b.start + 1) % maxSamples
}

func (b *sampleBuffer) snapshot() []metrics.Sample {
	out := make([]metrics.Sample, b.count)
	for i := range b.count {
		out[i] = b.samples[(b.start+i)%maxSamples]
	}
	return out
}

// evicted reports how many samples the ring dropped to make room since the last
// accepted report.
func (b *sampleBuffer) dropped() int {
	return b.evicted
}

func (b *sampleBuffer) clear() {
	clear(b.samples[:])
	b.start = 0
	b.count = 0
	b.evicted = 0
}
