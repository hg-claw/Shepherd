package netquality

import (
	"context"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	_ "github.com/mattn/go-sqlite3"

	shepdb "github.com/hg-claw/Shepherd/internal/db"
	"github.com/hg-claw/Shepherd/internal/plugins"
)

func TestMetaHostAware(t *testing.T) {
	m := New().Meta()
	if !m.HostAware {
		t.Fatal("netquality must be host-aware (per-server enable + cadence)")
	}
	if m.ID != "netquality" {
		t.Fatalf("id = %s", m.ID)
	}
}

func TestSatisfiesPlugin(t *testing.T) {
	var _ plugins.Plugin = New()
}

func TestMigrationsBothDriversLoad(t *testing.T) {
	// We need each driver's SQL to at least parse + embed cleanly. Real
	// schema validation runs against a live sqlite db below.
	for _, d := range []shepdb.Driver{shepdb.DriverSQLite, shepdb.DriverPostgres} {
		migs := New().Migrations(d)
		if len(migs) == 0 {
			t.Errorf("driver %s: no migrations loaded", d)
		}
	}
}

// TestSyncTargetsIdempotent runs the full schema migration against an in-
// memory sqlite, then exercises reconcileSyncedTargets — including the
// idempotency property (second call MUST NOT duplicate rows).
func TestSyncTargetsIdempotent(t *testing.T) {
	db := openTestDB(t)
	for _, m := range New().Migrations(shepdb.DriverSQLite) {
		if _, err := db.Exec(m.SQL); err != nil {
			t.Fatalf("apply migration %s: %v", m.Name, err)
		}
	}

	targets, _, _, _, err := parseZstaticResponse([]byte(sampleZstaticPayload))
	if err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	if _, err := reconcileSyncedTargets(ctx, db, targets, time.Now().UTC()); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	var n1 int
	if err := db.Get(&n1, `SELECT COUNT(*) FROM netquality_targets WHERE source='builtin'`); err != nil {
		t.Fatal(err)
	}
	if n1 != len(targets) {
		t.Errorf("after first sync: count=%d, want %d", n1, len(targets))
	}

	if _, err := reconcileSyncedTargets(ctx, db, targets, time.Now().UTC()); err != nil {
		t.Fatalf("second sync: %v", err)
	}
	var n2 int
	_ = db.Get(&n2, `SELECT COUNT(*) FROM netquality_targets WHERE source='builtin'`)
	if n2 != n1 {
		t.Errorf("second sync duplicated rows: %d → %d", n1, n2)
	}

	// Sanity: all three Chinese carriers have at least one synced entry.
	for _, isp := range []string{"telecom", "unicom", "mobile"} {
		var c int
		_ = db.Get(&c, `SELECT COUNT(*) FROM netquality_targets WHERE isp=?`, isp)
		if c == 0 {
			t.Errorf("isp %q has zero synced targets", isp)
		}
	}
}

// openTestDB returns a fresh in-memory sqlite with both the plugin's
// table-of-record (servers) and the plugin_migrations bookkeeping that
// loadMigrations expects upstream. We don't go through the full plugin
// migrator here — that lives in package plugins — but we do need
// `servers` so the FK in netquality_hosts resolves.
func openTestDB(t *testing.T) *sqlx.DB {
	t.Helper()
	db, err := sqlx.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.Exec(`
		CREATE TABLE servers (id INTEGER PRIMARY KEY, name TEXT);
		CREATE TABLE plugin_migrations (
			plugin_id TEXT, name TEXT, applied_at TIMESTAMP,
			PRIMARY KEY(plugin_id, name)
		);
	`); err != nil {
		t.Fatal(err)
	}
	return db
}
