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
	defaultPlugin.syncMu.Lock()
	s.DB = db
	s.HubSend = sendFn
	s.Enabled = enabled
	defaultPlugin.syncMu.Unlock()
	return s
}

// OnEnable triggers an immediate sync from zstaticcdn.com so the target
// catalog is populated right away. A transient upstream fetch failure is
// logged but does not block enabling the plugin — the periodic NodeSyncer
// and the manual Sync button will retry.
func (p *Plugin) OnEnable(ctx context.Context, deps plugins.Deps) error {
	p.syncMu.Lock()
	if p.syncer == nil {
		p.syncer = &NodeSyncer{}
	}
	p.syncer.DB = deps.DB
	p.syncer.HubSend = deps.HubSend
	s := p.syncer
	p.syncMu.Unlock()

	syncCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if _, err := s.SyncNow(syncCtx); err != nil {
		log.Printf("netquality OnEnable: initial zstaticcdn sync failed (will retry periodically): %v", err)
	}
	return nil
}

func (p *Plugin) OnDisable(_ context.Context, _ plugins.Deps) error { return nil }
