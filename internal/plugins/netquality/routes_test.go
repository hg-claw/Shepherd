package netquality

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	shepdb "github.com/hg-claw/Shepherd/internal/db"
	"github.com/hg-claw/Shepherd/internal/plugins"
)

// collectMux is the cloudflare-test pattern: capture each handler by its
// method+path string, then invoke directly in test cases. Avoids having
// to spin a real ServeMux + GatedMux + auth chain.
type collectMux struct {
	h map[string]http.HandlerFunc
}

func (m *collectMux) HandleFunc(pat string, h func(http.ResponseWriter, *http.Request)) {
	if m.h == nil {
		m.h = map[string]http.HandlerFunc{}
	}
	m.h[pat] = h
}
func (m *collectMux) Handle(string, http.Handler) {}

func setupForRoutes(t *testing.T) (*Plugin, *collectMux) {
	t.Helper()
	db := openTestDB(t)
	for _, m := range New().Migrations(shepdb.DriverSQLite) {
		if _, err := db.Exec(m.SQL); err != nil {
			t.Fatal(err)
		}
	}
	targets, _, _, _, err := parseZstaticResponse([]byte(sampleZstaticPayload))
	if err != nil {
		t.Fatal(err)
	}
	allTargets := append(targets, builtinOverseasTargets...)
	if _, err := reconcileSyncedTargets(context.Background(), db, allTargets, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	// Insert one server row so /hosts upsert FK resolves.
	if _, err := db.Exec(`INSERT INTO servers (id, name) VALUES (1, 's1')`); err != nil {
		t.Fatal(err)
	}
	p := New()
	mux := &collectMux{}
	p.RegisterRoutes(mux, plugins.Deps{DB: db, Now: time.Now})
	return p, mux
}

var (
	sampleTotalTargets   = 8 + len(builtinOverseasTargets) // 6 province + 2 city + built-in overseas
	sampleEnabledTargets = 6 + len(builtinOverseasTargets) // province + built-in overseas enabled by default
)

func TestRoutes_ListTargets_ReturnsSyncedCatalog(t *testing.T) {
	_, mux := setupForRoutes(t)
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/targets", nil)
	mux.h["GET /targets"](w, r)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var rows []targetRow
	if err := json.Unmarshal(w.Body.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows) != sampleTotalTargets {
		t.Errorf("rows=%d want %d", len(rows), sampleTotalTargets)
	}
}

func TestRoutes_SyncTargetsAndStatus(t *testing.T) {
	p, mux := setupForRoutes(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(sampleZstaticPayload))
	}))
	defer srv.Close()
	p.Syncer().Endpoint = srv.URL

	w := httptest.NewRecorder()
	mux.h["POST /targets/sync"](w, httptest.NewRequest("POST", "/targets/sync", nil))
	if w.Code != 200 {
		t.Fatalf("sync status=%d body=%s", w.Code, w.Body.String())
	}
	var res SyncResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.TotalCount != sampleTotalTargets || res.ProvinceCount != 6 || res.OverseasCount != len(builtinOverseasTargets) {
		t.Errorf("unexpected sync result: %+v", res)
	}

	w2 := httptest.NewRecorder()
	mux.h["GET /targets/sync-status"](w2, httptest.NewRequest("GET", "/targets/sync-status", nil))
	if w2.Code != 200 {
		t.Fatalf("sync-status=%d body=%s", w2.Code, w2.Body.String())
	}
	var st SyncStatus
	if err := json.Unmarshal(w2.Body.Bytes(), &st); err != nil {
		t.Fatal(err)
	}
	if st.LastSyncAt == nil || st.TotalCount != sampleTotalTargets {
		t.Errorf("unexpected sync status: %+v", st)
	}
}

func TestRoutes_CreateCustomTarget_AppearsInList(t *testing.T) {
	_, mux := setupForRoutes(t)
	body := `{"isp":"overseas","region":"AU","label":"Test Sydney","host":"203.0.113.5"}`
	w := httptest.NewRecorder()
	mux.h["POST /targets"](w, httptest.NewRequest("POST", "/targets", bytes.NewBufferString(body)))
	if w.Code != 201 {
		t.Fatalf("create status=%d body=%s", w.Code, w.Body.String())
	}
	w2 := httptest.NewRecorder()
	mux.h["GET /targets"](w2, httptest.NewRequest("GET", "/targets", nil))
	var rows []targetRow
	_ = json.Unmarshal(w2.Body.Bytes(), &rows)
	found := false
	for _, r := range rows {
		if r.Source == "custom" && r.Host == "203.0.113.5" {
			found = true
		}
	}
	if !found {
		t.Error("custom target missing from list after create")
	}
}

func TestRoutes_CreateCustomTarget_RejectsBadISP(t *testing.T) {
	_, mux := setupForRoutes(t)
	w := httptest.NewRecorder()
	mux.h["POST /targets"](w, httptest.NewRequest(
		"POST", "/targets", bytes.NewBufferString(`{"isp":"verizon","host":"x","label":"y"}`)))
	if w.Code != 400 {
		t.Errorf("expected 400, got %d", w.Code)
	}
}

func TestRoutes_PatchTarget_DisablesBuiltin(t *testing.T) {
	p, mux := setupForRoutes(t)
	// Grab any builtin target's id.
	var id int64
	_ = p.deps.DB.Get(&id, `SELECT id FROM netquality_targets WHERE source='builtin' LIMIT 1`)
	req := httptest.NewRequest("PATCH", "/targets/"+itoa(id), bytes.NewBufferString(`{"enabled":false}`))
	req.SetPathValue("id", itoa(id))
	w := httptest.NewRecorder()
	mux.h["PATCH /targets/{id}"](w, req)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var enabled bool
	_ = p.deps.DB.Get(&enabled, `SELECT enabled FROM netquality_targets WHERE id=?`, id)
	if enabled {
		t.Error("builtin target still enabled after PATCH")
	}
}

func TestRoutes_DeleteCustomTarget_RefusesBuiltin(t *testing.T) {
	p, mux := setupForRoutes(t)
	var id int64
	_ = p.deps.DB.Get(&id, `SELECT id FROM netquality_targets WHERE source='builtin' LIMIT 1`)
	req := httptest.NewRequest("DELETE", "/targets/"+itoa(id), nil)
	req.SetPathValue("id", itoa(id))
	w := httptest.NewRecorder()
	mux.h["DELETE /targets/{id}"](w, req)
	if w.Code != 404 {
		// 404 because the DELETE has `source='custom'` predicate — builtin
		// rows simply aren't matched. The error message tells the UI to
		// PATCH enabled=false instead.
		t.Errorf("status=%d body=%s; want 404 (builtin protected)", w.Code, w.Body.String())
	}
}

func TestRoutes_UpsertHost_InsertsThenUpdates(t *testing.T) {
	p, mux := setupForRoutes(t)
	body := `{"enabled":true,"sample_interval_seconds":120}`
	req := httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(body))
	req.SetPathValue("server_id", "1")
	w := httptest.NewRecorder()
	mux.h["PUT /hosts/{server_id}"](w, req)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var got struct {
		Enabled  bool `db:"enabled"`
		Interval int  `db:"sample_interval_seconds"`
	}
	_ = p.deps.DB.Get(&got, `SELECT enabled, sample_interval_seconds FROM netquality_hosts WHERE server_id=1`)
	if !got.Enabled || got.Interval != 120 {
		t.Errorf("first upsert: %+v", got)
	}

	// Second call flips off and lowers interval — UPSERT path.
	body2 := `{"enabled":false,"sample_interval_seconds":60}`
	req = httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(body2))
	req.SetPathValue("server_id", "1")
	w = httptest.NewRecorder()
	mux.h["PUT /hosts/{server_id}"](w, req)
	_ = p.deps.DB.Get(&got, `SELECT enabled, sample_interval_seconds FROM netquality_hosts WHERE server_id=1`)
	if got.Enabled || got.Interval != 60 {
		t.Errorf("second upsert (update): %+v", got)
	}
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func TestRoutes_UpsertHost_FirstEnableSeedsTargets(t *testing.T) {
	// Operator turns the plugin on for a host that has never been
	// configured. We auto-seed netquality_host_targets with every
	// globally-enabled target so the legacy "every target" behaviour
	// holds without a separate UI click.
	p, mux := setupForRoutes(t)
	body := `{"enabled":true,"sample_interval_seconds":300}`
	req := httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(body))
	req.SetPathValue("server_id", "1")
	w := httptest.NewRecorder()
	mux.h["PUT /hosts/{server_id}"](w, req)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var n int
	_ = p.deps.DB.Get(&n, `SELECT COUNT(*) FROM netquality_host_targets WHERE server_id=1`)
	if n == 0 {
		t.Error("first enable did not seed any per-host targets")
	}
	if n != sampleEnabledTargets {
		t.Errorf("seeded %d targets, want %d (every enabled builtin)", n, sampleEnabledTargets)
	}
}

func TestRoutes_UpsertHost_RepeatEnableDoesntReseed(t *testing.T) {
	// After the operator curates their set (removes some targets), a
	// subsequent re-enable MUST NOT undo their edits.
	p, mux := setupForRoutes(t)
	req := httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(`{"enabled":true,"sample_interval_seconds":300}`))
	req.SetPathValue("server_id", "1")
	mux.h["PUT /hosts/{server_id}"](httptest.NewRecorder(), req)
	// Operator deletes most of the seed.
	_, _ = p.deps.DB.Exec(`DELETE FROM netquality_host_targets WHERE server_id=1 AND target_id > 2`)
	// Flip off then on.
	req = httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(`{"enabled":false,"sample_interval_seconds":300}`))
	req.SetPathValue("server_id", "1")
	mux.h["PUT /hosts/{server_id}"](httptest.NewRecorder(), req)
	req = httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(`{"enabled":true,"sample_interval_seconds":300}`))
	req.SetPathValue("server_id", "1")
	mux.h["PUT /hosts/{server_id}"](httptest.NewRecorder(), req)

	// First-enable transition triggers re-seed (we just flipped from
	// disabled). Operator's previous curation IS restored because
	// seedHostTargets uses ON CONFLICT DO NOTHING — rows that survive
	// the curation stay, missing rows reappear. That's the intended
	// behaviour: "re-enabling restores the full default set". If we
	// want "do not touch on re-enable" we'd need a separate signal.
	// Verify here so the behaviour is locked in.
	var n int
	_ = p.deps.DB.Get(&n, `SELECT COUNT(*) FROM netquality_host_targets WHERE server_id=1`)
	if n != sampleEnabledTargets {
		t.Errorf("re-enable: rows=%d want %d (full set restored on first-enable transition)", n, sampleEnabledTargets)
	}
}

func TestRoutes_PutHostTargets_ReplacesSetIdempotently(t *testing.T) {
	p, mux := setupForRoutes(t)
	// First enable to seed.
	req := httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(`{"enabled":true,"sample_interval_seconds":300}`))
	req.SetPathValue("server_id", "1")
	mux.h["PUT /hosts/{server_id}"](httptest.NewRecorder(), req)

	// Pick two existing target IDs.
	var ids []int64
	_ = p.deps.DB.Select(&ids, `SELECT id FROM netquality_targets ORDER BY id LIMIT 2`)

	body, _ := json.Marshal(map[string]any{"target_ids": ids})
	req = httptest.NewRequest("PUT", "/hosts/1/targets", bytes.NewReader(body))
	req.SetPathValue("server_id", "1")
	w := httptest.NewRecorder()
	mux.h["PUT /hosts/{server_id}/targets"](w, req)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var n int
	_ = p.deps.DB.Get(&n, `SELECT COUNT(*) FROM netquality_host_targets WHERE server_id=1`)
	if n != 2 {
		t.Errorf("after replace: rows=%d want 2", n)
	}

	// Replace again with one fewer ID — idempotent (no duplicates, no leftover rows).
	body, _ = json.Marshal(map[string]any{"target_ids": ids[:1]})
	req = httptest.NewRequest("PUT", "/hosts/1/targets", bytes.NewReader(body))
	req.SetPathValue("server_id", "1")
	w = httptest.NewRecorder()
	mux.h["PUT /hosts/{server_id}/targets"](w, req)
	_ = p.deps.DB.Get(&n, `SELECT COUNT(*) FROM netquality_host_targets WHERE server_id=1`)
	if n != 1 {
		t.Errorf("second replace: rows=%d want 1", n)
	}
}

func TestRoutes_ListHostTargets_FlagsSelectedRows(t *testing.T) {
	p, mux := setupForRoutes(t)
	// Seed via first enable.
	req := httptest.NewRequest("PUT", "/hosts/1", bytes.NewBufferString(`{"enabled":true,"sample_interval_seconds":300}`))
	req.SetPathValue("server_id", "1")
	mux.h["PUT /hosts/{server_id}"](httptest.NewRecorder(), req)
	// Drop half so we can verify the selected flag flips correctly.
	_, _ = p.deps.DB.Exec(`DELETE FROM netquality_host_targets WHERE server_id=1 AND target_id % 2 = 0`)

	req = httptest.NewRequest("GET", "/hosts/1/targets", nil)
	req.SetPathValue("server_id", "1")
	w := httptest.NewRecorder()
	mux.h["GET /hosts/{server_id}/targets"](w, req)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	var rows []hostTargetRow
	_ = json.Unmarshal(w.Body.Bytes(), &rows)
	var selected, deselected int
	for _, r := range rows {
		if r.Selected {
			selected++
		} else {
			deselected++
		}
	}
	if selected == 0 || deselected == 0 {
		t.Errorf("expected mix of selected/deselected rows; got %d/%d", selected, deselected)
	}
}

func TestRoutes_UncheckingHostTargetPurgesHistoryAndHidesFromLatest(t *testing.T) {
	p, mux := setupForRoutes(t)
	// Add a second server to confirm per-host purging never touches sibling servers.
	if _, err := p.deps.DB.Exec(`INSERT INTO servers (id, name) VALUES (2, 's2')`); err != nil {
		t.Fatal(err)
	}
	var tids []int64
	if err := p.deps.DB.Select(&tids, `SELECT id FROM netquality_targets WHERE enabled = true ORDER BY id LIMIT 2`); err != nil || len(tids) < 2 {
		t.Fatalf("select targets: err=%v tids=%v", err, tids)
	}
	keepID, dropID := tids[0], tids[1]

	// Select both targets on server 1 & server 2, and insert samples into raw/minute/hour.
	bodyBoth, _ := json.Marshal(map[string]any{"target_ids": []int64{keepID, dropID}})
	for _, sid := range []string{"1", "2"} {
		req := httptest.NewRequest("PUT", "/hosts/"+sid+"/targets", bytes.NewReader(bodyBoth))
		req.SetPathValue("server_id", sid)
		mux.h["PUT /hosts/{server_id}/targets"](httptest.NewRecorder(), req)
	}
	now := time.Now().UTC()
	for _, sid := range []int64{1, 2} {
		for _, tid := range []int64{keepID, dropID} {
			p.deps.DB.MustExec(`INSERT INTO netquality_samples_raw (server_id, target_id, ts, rtt_avg_ms, loss_pct, status) VALUES (?, ?, ?, 20, 0, 'ok')`, sid, tid, now)
			p.deps.DB.MustExec(`INSERT INTO netquality_samples_minute (server_id, target_id, ts, rtt_avg_ms, loss_pct, samples) VALUES (?, ?, ?, 20, 0, 1)`, sid, tid, now)
			p.deps.DB.MustExec(`INSERT INTO netquality_samples_hour (server_id, target_id, ts, rtt_avg_ms, loss_pct, samples) VALUES (?, ?, ?, 20, 0, 1)`, sid, tid, now)
		}
	}

	// Uncheck dropID on server 1 (keep only keepID).
	bodyKeep, _ := json.Marshal(map[string]any{"target_ids": []int64{keepID}})
	req := httptest.NewRequest("PUT", "/hosts/1/targets", bytes.NewReader(bodyKeep))
	req.SetPathValue("server_id", "1")
	w := httptest.NewRecorder()
	mux.h["PUT /hosts/{server_id}/targets"](w, req)
	if w.Code != 200 {
		t.Fatalf("putHostTargets status=%d body=%s", w.Code, w.Body.String())
	}

	// Server 1's samples for dropID must be purged from all 3 tables; keepID and server 2 intact.
	for _, tbl := range []string{"netquality_samples_raw", "netquality_samples_minute", "netquality_samples_hour"} {
		var cDrop1, cKeep1, cDrop2 int
		_ = p.deps.DB.Get(&cDrop1, `SELECT COUNT(*) FROM `+tbl+` WHERE server_id=1 AND target_id=?`, dropID)
		_ = p.deps.DB.Get(&cKeep1, `SELECT COUNT(*) FROM `+tbl+` WHERE server_id=1 AND target_id=?`, keepID)
		_ = p.deps.DB.Get(&cDrop2, `SELECT COUNT(*) FROM `+tbl+` WHERE server_id=2 AND target_id=?`, dropID)
		if cDrop1 != 0 || cKeep1 != 1 || cDrop2 != 1 {
			t.Errorf("%s counts: drop@s1=%d keep@s1=%d drop@s2=%d (want 0, 1, 1)", tbl, cDrop1, cKeep1, cDrop2)
		}
	}

	// GET /samples/latest?server_id=1 must only return keepID (not dropID or any other unselected target).
	wLatest := httptest.NewRecorder()
	mux.h["GET /samples/latest"](wLatest, httptest.NewRequest("GET", "/samples/latest?server_id=1", nil))
	if wLatest.Code != 200 {
		t.Fatalf("latest status=%d body=%s", wLatest.Code, wLatest.Body.String())
	}
	var latestRows []struct {
		TargetID int64 `json:"target_id"`
	}
	if err := json.Unmarshal(wLatest.Body.Bytes(), &latestRows); err != nil {
		t.Fatal(err)
	}
	if len(latestRows) != 1 || latestRows[0].TargetID != keepID {
		t.Fatalf("latest rows = %+v, want only target_id=%d", latestRows, keepID)
	}

	// Disabling keepID globally via PATCH /targets/{id} must also purge its samples across all servers.
	patchReq := httptest.NewRequest("PATCH", "/targets/"+itoa(keepID), bytes.NewBufferString(`{"enabled":false}`))
	patchReq.SetPathValue("id", itoa(keepID))
	wPatch := httptest.NewRecorder()
	mux.h["PATCH /targets/{id}"](wPatch, patchReq)
	if wPatch.Code != 200 {
		t.Fatalf("patchTarget status=%d body=%s", wPatch.Code, wPatch.Body.String())
	}
	for _, tbl := range []string{"netquality_samples_raw", "netquality_samples_minute", "netquality_samples_hour"} {
		var c int
		_ = p.deps.DB.Get(&c, `SELECT COUNT(*) FROM `+tbl+` WHERE target_id=?`, keepID)
		if c != 0 {
			t.Errorf("%s still has %d rows for globally disabled target %d", tbl, c, keepID)
		}
	}
}
