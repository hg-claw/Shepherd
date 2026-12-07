package telemetrysvc

import (
	"context"
	"testing"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	"github.com/hg-claw/Shepherd/internal/livenet"
)

type capConn struct{ got []agentapi.LiveNetSample }

func (c *capConn) WriteJSON(v any) error {
	c.got = append(c.got, v.(agentapi.LiveNetSample))
	return nil
}

func TestHandleFrame_LiveNet_ToHubNotAccumulated(t *testing.T) {
	ing, sid := newIngest(t)
	hub := livenet.NewHub()
	ing.LiveNet = hub
	conn := &capConn{}
	detach := hub.Attach(sid, conn)
	defer detach()

	env, _ := agentapi.Frame(agentapi.TypeLiveNet, agentapi.LiveNetSample{RxBps: 123, TxBps: 456})
	ing.HandleFrame(context.Background(), sid, env)

	if len(conn.got) != 1 || conn.got[0].RxBps != 123 {
		t.Fatalf("hub did not get sample: %+v", conn.got)
	}
	var n int
	_ = ing.DB.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM host_traffic WHERE server_id=$1`, sid).Scan(&n)
	if n != 0 {
		t.Fatalf("live.net must not write host_traffic, got %d rows", n)
	}
}

func TestHandleFrame_LiveTelemetry_TimeBucketedRecording(t *testing.T) {
	ing, sid := newIngest(t)
	hub := livenet.NewHub()
	ing.LiveNet = hub
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	ing.Now = func() time.Time { return now }
	ing.RecordInterval = func(context.Context, int64) time.Duration { return 30 * time.Second }

	conn := &capConn{}
	detach := hub.Attach(sid, conn)
	defer detach()

	cpu1, cpu2, cpu3 := 21.5, 45.0, 62.0
	memUsed, memTotal := int64(2048), int64(4096)
	load1 := 0.75
	tcp := 42

	sendLive := func(ts time.Time, cpu float64) {
		env, _ := agentapi.Frame(agentapi.TypeLiveNet, agentapi.LiveNetSample{
			TS: ts, RxBps: 1000, TxBps: 500,
			CPUPct: &cpu, MemUsed: &memUsed, MemTotal: &memTotal,
			Load1: &load1, TCPConn: &tcp,
			Disks: []agentapi.Disk{{Mount: "/", Used: 20, Total: 100}},
		})
		ing.HandleFrame(context.Background(), sid, env)
	}

	// t=0s: broadcasts to hub AND records 1st DB point.
	sendLive(now, cpu1)
	// t=5s: broadcasts to hub, within 30s bucket -> must NOT write DB.
	now = now.Add(5 * time.Second)
	sendLive(now, cpu2)
	// t=10s: legacy 30s TypeTelemetry arrives with byte deltas -> must update
	// host_traffic without inserting a duplicate telemetry_samples_30s row.
	now = now.Add(5 * time.Second)
	telEnv, _ := agentapi.Frame(agentapi.TypeTelemetry, agentapi.Telemetry{
		TS: now, CPUPct: 44, NetRxBytes: 9000, NetTxBytes: 3000,
	})
	ing.HandleFrame(context.Background(), sid, telEnv)

	// t=31s (31s after first DB write): crosses next 30s bucket -> records 2nd DB point.
	now = now.Add(21 * time.Second)
	sendLive(now, cpu3)

	if len(conn.got) != 3 {
		t.Fatalf("expected 3 live hub broadcasts, got %d", len(conn.got))
	}
	var sampleCount int
	if err := ing.DB.Get(&sampleCount, `SELECT COUNT(*) FROM telemetry_samples_30s WHERE server_id=$1`, sid); err != nil {
		t.Fatal(err)
	}
	if sampleCount != 2 {
		t.Fatalf("expected 2 time-bucketed telemetry rows, got %d", sampleCount)
	}
	var rxBytes, txBytes int64
	if err := ing.DB.QueryRow(`SELECT cum_bytes_down, cum_bytes_up FROM host_traffic WHERE server_id=$1`, sid).Scan(&rxBytes, &txBytes); err != nil {
		t.Fatal(err)
	}
	if rxBytes != 9000 || txBytes != 3000 {
		t.Fatalf("host_traffic got down=%d up=%d, want 9000/3000", rxBytes, txBytes)
	}
}
