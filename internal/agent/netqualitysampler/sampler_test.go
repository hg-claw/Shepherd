package netqualitysampler

import (
	"context"
	"errors"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
)

func mkOKStats() *probeStats {
	return &probeStats{
		PacketsSent: 10, PacketsRecv: 10,
		AvgRtt: 2 * time.Millisecond,
		MinRtt: 1 * time.Millisecond,
		MaxRtt: 3 * time.Millisecond,
		StdDevRtt: 500 * time.Microsecond,
	}
}

func mkLostStats() *probeStats {
	return &probeStats{PacketsSent: 10, PacketsRecv: 0}
}

func TestProbe_OK(t *testing.T) {
	s := &Sampler{
		pingExec: func(_ context.Context, host string, _ int, _ time.Duration) (*probeStats, error) {
			if host != "1.1.1.1" {
				t.Errorf("probed wrong host: %q", host)
			}
			return mkOKStats(), nil
		},
	}
	sample := s.probe(context.Background(), agentapi.NetqualityTarget{ID: 42, Host: "1.1.1.1"}, time.Now())
	if sample.Status != "ok" || sample.TargetID != 42 || sample.LossPct != 0 {
		t.Errorf("got %+v", sample)
	}
	if sample.RTTAvgMs == nil || *sample.RTTAvgMs != 2.0 {
		t.Errorf("rtt avg=%v want 2.0", sample.RTTAvgMs)
	}
	if sample.JitterMs == nil || *sample.JitterMs != 0.5 {
		t.Errorf("jitter=%v want 0.5", sample.JitterMs)
	}
}

func TestProbe_PartialLoss(t *testing.T) {
	s := &Sampler{
		pingExec: func(context.Context, string, int, time.Duration) (*probeStats, error) {
			return &probeStats{
				PacketsSent: 10, PacketsRecv: 7,
				AvgRtt: 12 * time.Millisecond,
				StdDevRtt: 1 * time.Millisecond,
			}, nil
		},
	}
	sample := s.probe(context.Background(), agentapi.NetqualityTarget{ID: 1, Host: "8.8.8.8"}, time.Now())
	if sample.Status != "ok" {
		t.Errorf("partial loss status=%q want ok", sample.Status)
	}
	if sample.LossPct != 30 {
		t.Errorf("loss=%v want 30", sample.LossPct)
	}
}

func TestProbe_TotalLoss(t *testing.T) {
	s := &Sampler{
		pingExec: func(context.Context, string, int, time.Duration) (*probeStats, error) {
			return mkLostStats(), nil
		},
	}
	sample := s.probe(context.Background(), agentapi.NetqualityTarget{ID: 1, Host: "192.0.2.1"}, time.Now())
	if sample.Status != "lost" {
		t.Errorf("status=%q want lost", sample.Status)
	}
	if sample.LossPct != 100 {
		t.Errorf("loss=%v want 100", sample.LossPct)
	}
	if sample.RTTAvgMs != nil {
		t.Errorf("expected nil rtt on total loss, got %v", *sample.RTTAvgMs)
	}
}

func TestProbe_ExecErrorRecordsError(t *testing.T) {
	// EPERM is the canonical "no CAP_NET_RAW" error we see in production.
	// The sampler must record status="error" (distinct from "lost") so
	// dashboards distinguish "OS refused" from "100% packet loss".
	s := &Sampler{
		pingExec: func(context.Context, string, int, time.Duration) (*probeStats, error) {
			return nil, errors.New("listen ip4:icmp 0.0.0.0: operation not permitted")
		},
	}
	sample := s.probe(context.Background(), agentapi.NetqualityTarget{ID: 7, Host: "10.0.0.1"}, time.Now())
	if sample.Status != "error" {
		t.Errorf("status=%q want error", sample.Status)
	}
}

func TestProbe_ZeroPacketsSentRecordsError(t *testing.T) {
	// Kernel accepted the socket but didn't send anything — distinct
	// failure mode worth logging separately. Status is still 'error'.
	s := &Sampler{
		pingExec: func(context.Context, string, int, time.Duration) (*probeStats, error) {
			return &probeStats{PacketsSent: 0, PacketsRecv: 0}, nil
		},
	}
	sample := s.probe(context.Background(), agentapi.NetqualityTarget{ID: 7, Host: "10.0.0.1"}, time.Now())
	if sample.Status != "error" {
		t.Errorf("status=%q want error", sample.Status)
	}
}

func TestTick_EmitsBatchWithEverySample(t *testing.T) {
	s := &Sampler{
		pingExec: func(context.Context, string, int, time.Duration) (*probeStats, error) {
			return mkOKStats(), nil
		},
	}
	var got agentapi.NetqualityBatch
	s.Send = func(env agentapi.Envelope) error {
		return env.Decode(&got)
	}
	cfg := agentapi.NetqualityConfig{
		Targets: []agentapi.NetqualityTarget{
			{ID: 1, Host: "1.1.1.1"},
			{ID: 2, Host: "8.8.8.8"},
		},
	}
	s.tick(context.Background(), cfg)
	if len(got.Samples) != 2 {
		t.Fatalf("samples=%d want 2", len(got.Samples))
	}
	seen := map[int64]bool{}
	for _, sm := range got.Samples {
		seen[sm.TargetID] = true
	}
	if !seen[1] || !seen[2] {
		t.Errorf("missing target IDs in batch: %+v", got.Samples)
	}
}

func TestRun_SkipsTickWhenNoTargets(t *testing.T) {
	var probes, sends int64
	s := &Sampler{
		pingExec: func(context.Context, string, int, time.Duration) (*probeStats, error) {
			atomic.AddInt64(&probes, 1)
			return mkOKStats(), nil
		},
		Send: func(agentapi.Envelope) error { atomic.AddInt64(&sends, 1); return nil },
	}
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	done := make(chan struct{})
	go func() { s.Run(ctx); close(done) }()
	<-done
	if atomic.LoadInt64(&probes) != 0 {
		t.Errorf("probed despite empty targets: %d", probes)
	}
	if atomic.LoadInt64(&sends) != 0 {
		t.Errorf("sent despite empty targets: %d", sends)
	}
}

func TestSetConfig_RaceFree(t *testing.T) {
	// SetConfig is called from the WS reader goroutine; the sampler
	// reads cfg on each tick. -race catches naive map/slice sharing.
	s := &Sampler{}
	done := make(chan struct{})
	go func() {
		for i := 0; i < 1000; i++ {
			s.SetConfig(agentapi.NetqualityConfig{
				Targets: []agentapi.NetqualityTarget{{ID: int64(i), Host: "x"}},
			})
		}
		close(done)
	}()
	for i := 0; i < 1000; i++ {
		_ = s.snapshot()
	}
	<-done
}

func TestTick_ProbesInParallel(t *testing.T) {
	// Sequential ticks couldn't keep up with a 60s sample_interval when
	// some targets timed out (12s × N). Parallel fan-out caps the round
	// at roughly the slowest probe. This test pins the contract: 8
	// targets that each "take" 200ms should land well under 8×200ms.
	const targetCount = 8
	const perProbe = 200 * time.Millisecond

	var ran int32
	s := &Sampler{
		pingExec: func(_ context.Context, _ string, _ int, _ time.Duration) (*probeStats, error) {
			time.Sleep(perProbe)
			atomic.AddInt32(&ran, 1)
			return mkOKStats(), nil
		},
		Send: func(agentapi.Envelope) error { return nil },
	}
	cfg := agentapi.NetqualityConfig{}
	for i := 0; i < targetCount; i++ {
		cfg.Targets = append(cfg.Targets, agentapi.NetqualityTarget{ID: int64(i), Host: "x"})
	}

	t0 := time.Now()
	s.tick(context.Background(), cfg)
	elapsed := time.Since(t0)

	if int(ran) != targetCount {
		t.Errorf("ran=%d want %d", ran, targetCount)
	}
	// Sequential would be 8×200ms = 1600ms. Parallel (16 cap) should be
	// ≈200ms + scheduler jitter. Leave generous headroom for CI: < 800ms
	// proves parallelism without flaking on slow runners.
	if elapsed > 800*time.Millisecond {
		t.Errorf("tick elapsed %v; want <800ms (parallel fan-out)", elapsed)
	}
}

func TestDurationMs_SubMillisecondPrecision(t *testing.T) {
	// We bucket the wire field as milliseconds but keep two decimals so
	// LAN RTTs (often 100-500μs) don't truncate to 0. Lock in the
	// μ→ms math so a future "let's just int-cast" simplification doesn't
	// silently degrade the dashboard.
	cases := []struct {
		in   time.Duration
		want float64
	}{
		{500 * time.Microsecond, 0.5},
		{1500 * time.Microsecond, 1.5},
		{0, 0},
	}
	for _, c := range cases {
		if got := durationMs(c.in); got != c.want {
			t.Errorf("durationMs(%v) = %v, want %v", c.in, got, c.want)
		}
	}
}

func TestSplitHostPort(t *testing.T) {
	valid := []struct {
		in   string
		host string
		port string
	}{
		{"bj-ct-v4.ip.zstaticcdn.com:80", "bj-ct-v4.ip.zstaticcdn.com", "80"},
		{"sn-xian-cm-v4.ip.zstaticcdn.com:443", "sn-xian-cm-v4.ip.zstaticcdn.com", "443"},
		{"127.0.0.1:8080", "127.0.0.1", "8080"},
		{"[::1]:443", "::1", "443"},
	}
	for _, tc := range valid {
		h, p, ok := splitHostPort(tc.in)
		if !ok || h != tc.host || p != tc.port {
			t.Errorf("splitHostPort(%q) = (%q,%q,%v), want (%q,%q,true)", tc.in, h, p, ok, tc.host, tc.port)
		}
	}
	invalid := []string{"1.1.1.1", "example.com", "2001:db8::1", "host:0", "host:70000", "host:abc", ":80"}
	for _, in := range invalid {
		if _, _, ok := splitHostPort(in); ok {
			t.Errorf("splitHostPort(%q) = ok, want false", in)
		}
	}
}

func TestDoPing_TCPTarget_OKAndClosed(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	st, err := doPing(context.Background(), addr, 3, 5*time.Second)
	if err != nil {
		t.Fatalf("doPing TCP open port: %v", err)
	}
	if st.PacketsSent != 3 || st.PacketsRecv != 3 {
		t.Fatalf("TCP open stats = %+v, want 3/3", st)
	}
	if st.MinRtt <= 0 || st.MaxRtt < st.MinRtt || st.AvgRtt < st.MinRtt {
		t.Fatalf("unexpected TCP RTTs: %+v", st)
	}

	// Close the listener so connections are refused → 100% loss, not error.
	_ = ln.Close()
	stClosed, err := doPing(context.Background(), addr, 2, 3*time.Second)
	if err != nil {
		t.Fatalf("doPing TCP closed port returned error %v, want 0-recv stats", err)
	}
	if stClosed.PacketsSent != 2 || stClosed.PacketsRecv != 0 {
		t.Fatalf("TCP closed stats = %+v, want 2/0", stClosed)
	}
}
