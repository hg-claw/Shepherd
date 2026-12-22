// Package netquality is the network-quality-probes plugin. It defines
// per-server probe targets (synced periodically from zstaticcdn.com plus
// admin-defined custom targets) and lets the agent's sampler poll them on
// a per-server cadence, then exposes the aggregated results through both
// admin endpoints and the public wall.
package netquality

import (
	"context"
	"log"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	shepdb "github.com/hg-claw/Shepherd/internal/db"
	"github.com/hg-claw/Shepherd/internal/plugins"
)

type Plugin struct {
	deps   plugins.Deps // captured in RegisterRoutes; routes.go reads it
	syncMu sync.Mutex
	syncer *NodeSyncer
}

func New() *Plugin { return &Plugin{} }

var defaultPlugin = New()

func init() { plugins.Register(defaultPlugin) }

func (p *Plugin) Meta() plugins.Meta                                  { return meta() }
func (p *Plugin) Migrations(driver shepdb.Driver) []plugins.Migration { return loadMigrations(driver) }

// Syncer returns the plugin's NodeSyncer, lazily creating one bound to the
// plugin's deps. Safe for concurrent calls from HTTP handlers and the
// server's background loop.
func (p *Plugin) Syncer() *NodeSyncer {
	p.syncMu.Lock()
	defer p.syncMu.Unlock()
	if p.syncer == nil {
		p.syncer = &NodeSyncer{}
	}
	if p.syncer.DB == nil && p.deps.DB != nil {
		p.syncer.DB = p.deps.DB
	}
	if p.syncer.HubSend == nil && p.deps.HubSend != nil {
		p.syncer.HubSend = p.deps.HubSend
	}
	return p.syncer
}

// DefaultSyncer configures and returns the registered plugin's NodeSyncer so
// cmd/server can run its periodic refresh loop while HTTP routes report the
// same live sync status.
func DefaultSyncer(
	db *sqlx.DB,
	sendFn func(serverID int64, env agentapi.Envelope) error,
	enabled func() bool,
) *NodeSyncer {
	s := defaultPlugin.Syncer()
	s.Configure(db, sendFn, enabled)
	return s
}

// OnEnable seeds built-in overseas anchors immediately and triggers an
// asynchronous initial sync from zstaticcdn.com so enabling the plugin or
// booting the server is never blocked by slow upstream DNS/HTTP.
func (p *Plugin) OnEnable(ctx context.Context, deps plugins.Deps) error {
	if err := seedOverseasTargets(ctx, deps.DB, time.Now().UTC()); err != nil {
		log.Printf("netquality OnEnable: seed overseas targets: %v", err)
	}
	p.syncMu.Lock()
	if p.syncer == nil {
		p.syncer = &NodeSyncer{}
	}
	p.syncer.Configure(deps.DB, deps.HubSend, p.syncer.Enabled)
	s := p.syncer
	p.syncMu.Unlock()

	go func() {
		syncCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if _, err := s.SyncNow(syncCtx); err != nil {
			log.Printf("netquality OnEnable: initial zstaticcdn sync failed (will retry periodically): %v", err)
		}
	}()
	return nil
}

func (p *Plugin) OnDisable(_ context.Context, _ plugins.Deps) error { return nil }
