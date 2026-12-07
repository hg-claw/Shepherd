// Package livenetsampler emits ~1s rate-only network throughput frames
// (TypeLiveNet) for the live server-detail view. It is intentionally
// independent of the 30s telemetry collector and carries NO byte deltas, so it
// never feeds cumulative-traffic accumulation.
package livenetsampler

import (
	"context"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
)

// Sampler pushes a LiveNetSample every Interval while Run's context is live.
type Sampler struct {
	// Send is the agent's envelope sender (client.Send). Nil = no-op.
	Send func(agentapi.Envelope) error
	// SampleSource returns a full real-time LiveNetSample (network + CPU/MEM/
	// Disk/Load/TCP). When set, it takes precedence over Source.
	SampleSource func() (agentapi.LiveNetSample, bool)
	// Source is the legacy network-only sampler returning rx/tx bps and ok=false
	// to skip a tick (first call primes the underlying meter).
	Source func() (rxBps, txBps int64, ok bool)
	// Interval defaults to 1s.
	Interval time.Duration
}

func (s *Sampler) tick() {
	if s.Send == nil {
		return
	}
	var sample agentapi.LiveNetSample
	switch {
	case s.SampleSource != nil:
		var ok bool
		sample, ok = s.SampleSource()
		if !ok {
			return
		}
		if sample.TS.IsZero() {
			sample.TS = time.Now().UTC()
		}
	case s.Source != nil:
		rx, tx, ok := s.Source()
		if !ok {
			return
		}
		sample = agentapi.LiveNetSample{
			TS: time.Now().UTC(), RxBps: rx, TxBps: tx,
		}
	default:
		return
	}
	env, err := agentapi.Frame(agentapi.TypeLiveNet, sample)
	if err != nil {
		return
	}
	_ = s.Send(env)
}

// Run blocks until ctx is canceled, ticking every Interval (default 1s).
func (s *Sampler) Run(ctx context.Context) {
	interval := s.Interval
	if interval <= 0 {
		interval = time.Second
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.tick()
		}
	}
}
