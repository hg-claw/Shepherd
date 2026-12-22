package netquality

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	shepdb "github.com/hg-claw/Shepherd/internal/db"
)

const sampleZstaticPayload = `{
  "UpdatedAt": "2026-11-29T11:22:24Z",
  "ProvinceNodes": [
    {
      "province": "北京",
      "carriers": {
        "telecom": "bj-ct-v4.ip.zstaticcdn.com:80",
        "unicom":  "bj-cu-v4.ip.zstaticcdn.com:80",
        "mobile":  "bj-cm-v4.ip.zstaticcdn.com:80"
      }
    },
    {
      "province": "上海",
      "carriers": {
        "telecom": "sh-ct-v4.ip.zstaticcdn.com:80",
        "unicom":  "sh-cu-v4.ip.zstaticcdn.com:80",
        "mobile":  "sh-cm-v4.ip.zstaticcdn.com:80"
      }
    }
  ],
  "CityNodes": [
    {
      "city": "西安",
      "province": "陕西",
      "carrier": "mobile",
      "endpoint": "sn-xian-cm-v4.ip.zstaticcdn.com:443"
    },
    {
      "city": "吉林",
      "province": "吉林",
      "carrier": "unicom",
      "endpoint": "jl-jilin-cu-v4.ip.zstaticcdn.com:443"
    }
  ]
}`

func TestParseZstaticResponse(t *testing.T) {
	targets, provN, cityN, updatedAt, err := parseZstaticResponse([]byte(sampleZstaticPayload))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if provN != 6 || cityN != 2 || len(targets) != 8 {
		t.Fatalf("counts: prov=%d city=%d total=%d", provN, cityN, len(targets))
	}
	if updatedAt != "2026-11-29T11:22:24Z" {
		t.Errorf("updatedAt=%q", updatedAt)
	}
	// Province nodes are enabled by default; city nodes are disabled by default.
	for _, tg := range targets[:6] {
		if !tg.DefaultEnabled {
			t.Errorf("province target %+v should default enabled", tg)
		}
	}
	for _, tg := range targets[6:] {
		if tg.DefaultEnabled {
			t.Errorf("city target %+v should default disabled", tg)
		}
	}
	if targets[6].Region != "陕西·西安" || targets[6].Label != "移动 陕西·西安" {
		t.Errorf("unexpected city formatting: %+v", targets[6])
	}
}

func TestNodeSyncer_SyncReconcilesAndPreservesPreferences(t *testing.T) {
	db := openTestDB(t)
	for _, m := range New().Migrations(shepdb.DriverSQLite) {
		if _, err := db.Exec(m.SQL); err != nil {
			t.Fatal(err)
		}
	}
	_, _ = db.Exec(`INSERT INTO servers (id, name) VALUES (1, 's1')`)

	// Seed two legacy builtin rows (one with historical sample, one unused)
	// plus one custom target that must never be touched.
	now := time.Now().UTC()
	_, err := db.Exec(`
		INSERT INTO netquality_targets (id, source, isp, region, label, host, enabled, created_at) VALUES
		  (100, 'builtin', 'telecom', 'Shanghai', 'Old Unused',  '202.96.209.5', true, ?),
		  (101, 'builtin', 'telecom', 'Beijing',  'Old History', '219.141.136.10', true, ?),
		  (102, 'custom',  'overseas', 'Custom',  'My Custom',   '1.1.1.1', true, ?)`,
		now, now, now)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
		INSERT INTO netquality_samples_raw (server_id, target_id, ts, rtt_avg_ms, loss_pct, status)
		VALUES (1, 101, ?, 12.5, 0, 'ok')`, now)
	if err != nil {
		t.Fatal(err)
	}
	// Enable host 1 with only the legacy targets selected to verify seamless upgrade re-seed.
	_, _ = db.Exec(`INSERT INTO netquality_hosts (server_id, enabled, sample_interval_seconds, updated_at) VALUES (1, true, 300, ?)`, now)
	_, _ = db.Exec(`INSERT INTO netquality_host_targets (server_id, target_id, enabled) VALUES (1, 100, true), (1, 101, true)`)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(sampleZstaticPayload))
	}))
	defer srv.Close()

	var pushed atomic.Int32
	syncer := &NodeSyncer{
		DB:       db,
		Endpoint: srv.URL,
		HubSend:  func(int64, agentapi.Envelope) error { pushed.Add(1); return nil },
	}

	res, err := syncer.SyncNow(context.Background())
	if err != nil {
		t.Fatalf("first sync: %v", err)
	}
	wantAdded := 8 + len(builtinOverseasTargets)
	if res.Added != wantAdded || res.Retired != 2 || res.ProvinceCount != 6 || res.CityCount != 2 || res.OverseasCount != len(builtinOverseasTargets) {
		t.Fatalf("unexpected first sync result: %+v", res)
	}
	if pushed.Load() != 1 {
		t.Errorf("expected 1 push to enabled host, got %d", pushed.Load())
	}

	// Legacy unused row (100) deleted; legacy row with history (101) disabled; custom row (102) untouched.
	var c100 int
	_ = db.Get(&c100, `SELECT COUNT(*) FROM netquality_targets WHERE id=100`)
	if c100 != 0 {
		t.Errorf("expected unused legacy builtin 100 to be deleted")
	}
	var en101 bool
	_ = db.Get(&en101, `SELECT enabled FROM netquality_targets WHERE id=101`)
	if en101 {
		t.Errorf("expected legacy builtin 101 with history to be disabled")
	}
	var en102 bool
	_ = db.Get(&en102, `SELECT enabled FROM netquality_targets WHERE id=102`)
	if !en102 {
		t.Errorf("expected custom target 102 to stay enabled")
	}

	// Host 1 should have been auto-seeded with the newly-enabled targets (6 provinces + 8 overseas + 1 custom).
	var hostActive int
	_ = db.Get(&hostActive, `
		SELECT COUNT(*)
		  FROM netquality_host_targets ht
		  JOIN netquality_targets t ON t.id = ht.target_id
		 WHERE ht.server_id = 1 AND ht.enabled = true AND t.enabled = true`)
	wantHostActive := 6 + len(builtinOverseasTargets) + 1
	if hostActive != wantHostActive {
		t.Errorf("host 1 active targets = %d, want %d (6 provinces + %d overseas + 1 custom)", hostActive, wantHostActive, len(builtinOverseasTargets))
	}

	// Operator disables one province target and one overseas target, and enables one city target.
	_, _ = db.Exec(`UPDATE netquality_targets SET enabled = false WHERE host = 'bj-ct-v4.ip.zstaticcdn.com:80'`)
	_, _ = db.Exec(`UPDATE netquality_targets SET enabled = false WHERE source = 'builtin' AND host = '1.1.1.1'`)
	_, _ = db.Exec(`UPDATE netquality_targets SET enabled = true WHERE host = 'sn-xian-cm-v4.ip.zstaticcdn.com:443'`)

	// Second sync is idempotent and preserves operator toggles (including overseas).
	res2, err := syncer.SyncNow(context.Background())
	if err != nil {
		t.Fatalf("second sync: %v", err)
	}
	if res2.Added != 0 || res2.Updated != 0 || res2.Retired != 0 {
		t.Errorf("second sync should be no-op, got %+v", res2)
	}
	var bjEn, xianEn, cfEn bool
	_ = db.Get(&bjEn, `SELECT enabled FROM netquality_targets WHERE host = 'bj-ct-v4.ip.zstaticcdn.com:80'`)
	_ = db.Get(&xianEn, `SELECT enabled FROM netquality_targets WHERE host = 'sn-xian-cm-v4.ip.zstaticcdn.com:443'`)
	_ = db.Get(&cfEn, `SELECT enabled FROM netquality_targets WHERE source = 'builtin' AND host = '1.1.1.1'`)
	if bjEn {
		t.Errorf("operator-disabled province target was re-enabled by sync")
	}
	if cfEn {
		t.Errorf("operator-disabled overseas target was re-enabled by sync")
	}
	if !xianEn {
		t.Errorf("operator-enabled city target was disabled by sync")
	}

	st := syncer.Status()
	if st.LastSyncAt == nil || st.LastError != "" || st.ProvinceCount != 6 || st.CityCount != 2 || st.OverseasCount != len(builtinOverseasTargets) {
		t.Errorf("unexpected sync status: %+v", st)
	}
}

func TestNodeSyncer_EmptyUpstreamDoesNotWipeTargets(t *testing.T) {
	db := openTestDB(t)
	for _, m := range New().Migrations(shepdb.DriverSQLite) {
		if _, err := db.Exec(m.SQL); err != nil {
			t.Fatal(err)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"UpdatedAt":"","ProvinceNodes":[],"CityNodes":[]}`))
	}))
	defer srv.Close()

	syncer := &NodeSyncer{DB: db, Endpoint: srv.URL}
	if _, err := syncer.SyncNow(context.Background()); err == nil {
		t.Fatal("expected error on empty upstream payload")
	}
	if syncer.Status().LastError == "" {
		t.Error("expected LastError to be populated")
	}
	// Built-in overseas anchors should still be seeded as fallback even when
	// zstaticcdn.com fails.
	var overseasCount int
	_ = db.Get(&overseasCount, `SELECT COUNT(*) FROM netquality_targets WHERE source='builtin' AND isp='overseas' AND enabled=true`)
	if overseasCount != len(builtinOverseasTargets) {
		t.Errorf("fallback overseas targets = %d, want %d", overseasCount, len(builtinOverseasTargets))
	}
}
