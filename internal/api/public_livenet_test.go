package api

import (
	"testing"

	"github.com/hg-claw/Shepherd/internal/agentapi"
)

type captureConn struct{ got []any }

func (c *captureConn) WriteJSON(v any) error { c.got = append(c.got, v); return nil }

func TestPublicLiveNetSlotCap(t *testing.T) {
	a := &PublicAPI{}
	// acquire up to the cap
	for i := 0; i < maxPublicLiveNetConns; i++ {
		if !a.tryAcquireLiveNetSlot() {
			t.Fatalf("acquire %d should succeed", i)
		}
	}
	// next one is rejected
	if a.tryAcquireLiveNetSlot() {
		t.Fatal("acquire past cap should fail")
	}
	// release one, then acquire succeeds again
	a.releaseLiveNetSlot()
	if !a.tryAcquireLiveNetSlot() {
		t.Fatal("acquire after release should succeed")
	}
}

func TestTaggingConn_WrapsWithServerID(t *testing.T) {
	inner := &captureConn{}
	tc := &taggingConn{serverID: 42, inner: inner}
	if err := tc.WriteJSON(agentapi.LiveNetSample{RxBps: 10, TxBps: 20}); err != nil {
		t.Fatal(err)
	}
	if len(inner.got) != 1 {
		t.Fatalf("expected one wrapped frame, got %d", len(inner.got))
	}
	f, ok := inner.got[0].(wallLiveFrame)
	if !ok {
		t.Fatalf("expected wallLiveFrame, got %T", inner.got[0])
	}
	if f.ServerID != 42 || f.RxBps != 10 || f.TxBps != 20 {
		t.Fatalf("bad frame: %+v", f)
	}
}

func TestTaggingConn_ForwardsLiveTelemetryFields(t *testing.T) {
	inner := &captureConn{}
	tc := &taggingConn{serverID: 7, inner: inner}
	cpu := 37.5
	memPct := 62.0
	load1 := 1.15
	tcp := 48
	err := tc.WriteJSON(agentapi.LiveNetSample{
		RxBps: 120,
		TxBps: 240,
		NetIfaces: []agentapi.NetIface{
			{Name: "eth0", RxBps: 100, TxBps: 200, RxBytes: 1000, TxBytes: 2000},
			{Name: "eth1", RxBps: 20, TxBps: 40, RxBytes: 500, TxBytes: 600},
		},
		CPUPct:   &cpu,
		MemPct:   &memPct,
		DisksPct: []float64{25.5},
		Load1:    &load1,
		TCPConn:  &tcp,
	})
	if err != nil {
		t.Fatal(err)
	}
	f, ok := inner.got[0].(wallLiveFrame)
	if !ok {
		t.Fatalf("expected wallLiveFrame, got %T", inner.got[0])
	}
	if f.ServerID != 7 || f.CPUPct == nil || *f.CPUPct != 37.5 || f.MemPct == nil || *f.MemPct != 62.0 || len(f.DisksPct) != 1 || f.Load1 == nil || *f.Load1 != 1.15 || f.TCPConn == nil || *f.TCPConn != 48 || len(f.NetIfaces) != 2 || f.NetIfaces[0].Name != "eth0" || f.NetIfaces[1].Name != "eth1" {
		t.Fatalf("unexpected forwarded frame: %+v", f)
	}
}
