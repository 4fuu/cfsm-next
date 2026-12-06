package agent

import "github.com/4fuu/cfsm-next/agent/internal/metrics"

const maxSamples = 300

type sampleBuffer struct {
	samples [maxSamples]metrics.Sample
	start   int
	count   int
}

func (b *sampleBuffer) add(sample metrics.Sample) {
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

func (b *sampleBuffer) clear() {
	clear(b.samples[:])
	b.start = 0
	b.count = 0
}
