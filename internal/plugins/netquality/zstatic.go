package netquality

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/hg-claw/Shepherd/internal/agentapi"
)

const (
	// DefaultZstaticURL is the public Zstatic CDN node directory endpoint
	// returning provincial (:80) and city (:443) TCP-ping targets for
	// China Telecom, China Unicom, and China Mobile.
	DefaultZstaticURL = "https://www.zstaticcdn.com/api/v1/DescribeAllNodes"

	// DefaultSyncInterval controls how often the server refreshes the
	// zstaticcdn.com node catalog in the background.
	DefaultSyncInterval = 6 * time.Hour

	zstaticMaxBodyBytes = 4 << 20 // 4 MiB safety cap
)

type zstaticResponse struct {
	UpdatedAt     string                `json:"UpdatedAt"`
	ProvinceNodes []zstaticProvinceNode `json:"ProvinceNodes"`
	CityNodes     []zstaticCityNode     `json:"CityNodes"`
}

type zstaticProvinceNode struct {
	Province string            `json:"province"`
	Carriers map[string]string `json:"carriers"`
}

type zstaticCityNode struct {
	City     string `json:"city"`
	Province string `json:"province"`
	Carrier  string `json:"carrier"`
	Endpoint string `json:"endpoint"`
}

// syncedTarget is one normalized node parsed from zstaticcdn.com.
type syncedTarget struct {
	ISP            string // telecom | unicom | mobile
	Region         string // e.g. "北京" (province) or "陕西·西安" (city)
	Label          string // e.g. "电信 北京" or "移动 陕西·西安"
	Host           string // host:port, e.g. "bj-ct-v4.ip.zstaticcdn.com:80"
	DefaultEnabled bool   // province nodes enabled by default; city nodes opt-in
}

// SyncResult summarizes one completed sync against zstaticcdn.com plus
// built-in overseas anchors.
type SyncResult struct {
	Added             int       `json:"added"`
	Updated           int       `json:"updated"`
	Retired           int       `json:"retired"`
	ProvinceCount     int       `json:"province_count"`
	CityCount         int       `json:"city_count"`
	OverseasCount     int       `json:"overseas_count"`
	TotalCount        int       `json:"total_count"`
	UpstreamUpdatedAt string    `json:"upstream_updated_at,omitempty"`
	SyncedAt          time.Time `json:"synced_at"`
}

// SyncStatus is exposed via GET /targets/sync-status so the admin UI can
// show when the catalog was last refreshed and any upstream error.
type SyncStatus struct {
	SourceURL         string     `json:"source_url"`
	IntervalSeconds   int        `json:"interval_seconds"`
	Syncing           bool       `json:"syncing"`
	LastSyncAt        *time.Time `json:"last_sync_at,omitempty"`
	UpstreamUpdatedAt string     `json:"upstream_updated_at,omitempty"`
	ProvinceCount     int        `json:"province_count"`
	CityCount         int        `json:"city_count"`
	OverseasCount     int        `json:"overseas_count"`
	TotalCount        int        `json:"total_count"`
	LastError         string     `json:"last_error,omitempty"`
}

// NodeSyncer periodically fetches zstaticcdn.com nodes and reconciles
// them into netquality_targets (source='builtin') without touching custom
// targets or overwriting operator enable/disable preferences.
type NodeSyncer struct {
	DB         *sqlx.DB
	HubSend    func(serverID int64, env agentapi.Envelope) error
	Enabled    func() bool
	Endpoint   string
	Interval   time.Duration
	HTTPClient *http.Client
	Now        func() time.Time

	runMu  sync.Mutex // serializes SyncNow calls
	statMu sync.RWMutex
	status SyncStatus
}

func (s *NodeSyncer) endpoint() string {
	if s.Endpoint != "" {
		return s.Endpoint
	}
	return DefaultZstaticURL
}

func (s *NodeSyncer) interval() time.Duration {
	if s.Interval > 0 {
		return s.Interval
	}
	return DefaultSyncInterval
}

func (s *NodeSyncer) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *NodeSyncer) httpClient() *http.Client {
	if s.HTTPClient != nil {
		return s.HTTPClient
	}
	return &http.Client{Timeout: 20 * time.Second}
}

// Status returns a point-in-time copy of the sync status.
func (s *NodeSyncer) Status() SyncStatus {
	s.statMu.RLock()
	st := s.status
	s.statMu.RUnlock()
	st.SourceURL = s.endpoint()
	st.IntervalSeconds = int(s.interval().Seconds())
	return st
}

// Run starts the background periodic sync loop. Blocks until ctx is canceled.
func (s *NodeSyncer) Run(ctx context.Context) {
	if s.Enabled == nil || s.Enabled() {
		if _, err := s.SyncNow(ctx); err != nil && ctx.Err() == nil {
			log.Printf("netquality zstatic sync (startup): %v", err)
		}
	}
	ticker := time.NewTicker(s.interval())
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if s.Enabled != nil && !s.Enabled() {
				continue
			}
			if _, err := s.SyncNow(ctx); err != nil && ctx.Err() == nil {
				log.Printf("netquality zstatic sync: %v", err)
			}
		}
	}
}

// Configure updates the syncer's dependencies under its internal lock so
// concurrent Run/OnEnable/SyncNow calls never data-race.
func (s *NodeSyncer) Configure(db *sqlx.DB, sendFn func(serverID int64, env agentapi.Envelope) error, enabled func() bool) {
	s.statMu.Lock()
	if db != nil {
		s.DB = db
	}
	if sendFn != nil {
		s.HubSend = sendFn
	}
	if enabled != nil {
		s.Enabled = enabled
	}
	s.statMu.Unlock()
}

// SyncNow fetches the latest zstaticcdn.com catalog and reconciles it into DB.
func (s *NodeSyncer) SyncNow(ctx context.Context) (SyncResult, error) {
	s.statMu.RLock()
	db := s.DB
	hubSend := s.HubSend
	s.statMu.RUnlock()
	if db == nil {
		return SyncResult{}, errors.New("netquality syncer: DB not configured")
	}

	s.runMu.Lock()
	defer s.runMu.Unlock()

	s.statMu.Lock()
	s.status.Syncing = true
	s.statMu.Unlock()
	defer func() {
		s.statMu.Lock()
		s.status.Syncing = false
		s.statMu.Unlock()
	}()

	now := s.now()
	targets, provCount, cityCount, upstreamUpdatedAt, err := FetchZstaticNodes(ctx, s.httpClient(), s.endpoint())
	if err != nil {
		// Ensure built-in overseas anchors still exist even when zstaticcdn.com
		// is temporarily unreachable.
		_ = seedOverseasTargets(ctx, db, now)
		s.statMu.Lock()
		s.status.LastError = err.Error()
		s.statMu.Unlock()
		return SyncResult{}, err
	}

	// Merge built-in overseas anchors alongside zstaticcdn's mainland CN nodes
	// so overseas probes are preserved across every sync and never retired.
	allTargets := make([]syncedTarget, 0, len(targets)+len(builtinOverseasTargets))
	allTargets = append(allTargets, targets...)
	allTargets = append(allTargets, builtinOverseasTargets...)

	res, err := reconcileSyncedTargets(ctx, db, allTargets, now)
	if err != nil {
		s.statMu.Lock()
		s.status.LastError = err.Error()
		s.statMu.Unlock()
		return SyncResult{}, err
	}
	res.ProvinceCount = provCount
	res.CityCount = cityCount
	res.OverseasCount = len(builtinOverseasTargets)
	res.TotalCount = len(allTargets)
	res.UpstreamUpdatedAt = upstreamUpdatedAt
	res.SyncedAt = now

	s.statMu.Lock()
	t := now
	s.status.LastSyncAt = &t
	s.status.UpstreamUpdatedAt = upstreamUpdatedAt
	s.status.ProvinceCount = provCount
	s.status.CityCount = cityCount
	s.status.OverseasCount = len(builtinOverseasTargets)
	s.status.TotalCount = len(allTargets)
	s.status.LastError = ""
	s.statMu.Unlock()

	if res.Added > 0 || res.Updated > 0 || res.Retired > 0 {
		pushAllEnabledHostsWith(ctx, db, hubSend)
	}
	log.Printf("netquality zstatic sync: total=%d (province=%d city=%d overseas=%d) added=%d updated=%d retired=%d",
		res.TotalCount, res.ProvinceCount, res.CityCount, res.OverseasCount, res.Added, res.Updated, res.Retired)
	return res, nil
}

// FetchZstaticNodes downloads and parses DescribeAllNodes from zstaticcdn.com.
func FetchZstaticNodes(ctx context.Context, client *http.Client, endpoint string) (targets []syncedTarget, provinceCount, cityCount int, updatedAt string, err error) {
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	if endpoint == "" {
		endpoint = DefaultZstaticURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, 0, 0, "", err
	}
	req.Header.Set("User-Agent", "Shepherd-NetQuality/1.0")
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, 0, "", fmt.Errorf("fetch %s: %w", endpoint, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, 0, 0, "", fmt.Errorf("fetch %s: unexpected HTTP %d", endpoint, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, zstaticMaxBodyBytes))
	if err != nil {
		return nil, 0, 0, "", fmt.Errorf("read %s: %w", endpoint, err)
	}
	return parseZstaticResponse(body)
}

func parseZstaticResponse(body []byte) (targets []syncedTarget, provinceCount, cityCount int, updatedAt string, err error) {
	var payload zstaticResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, 0, 0, "", fmt.Errorf("decode zstaticcdn response: %w", err)
	}

	seen := make(map[string]struct{}, len(payload.ProvinceNodes)*3+len(payload.CityNodes))
	carrierOrder := []string{"telecom", "unicom", "mobile"}

	for _, pn := range payload.ProvinceNodes {
		prov := strings.TrimSpace(pn.Province)
		if prov == "" {
			continue
		}
		for _, isp := range carrierOrder {
			host := strings.TrimSpace(pn.Carriers[isp])
			if host == "" {
				continue
			}
			if _, dup := seen[host]; dup {
				continue
			}
			seen[host] = struct{}{}
			targets = append(targets, syncedTarget{
				ISP:            isp,
				Region:         prov,
				Label:          ispDisplayCN(isp) + " " + prov,
				Host:           host,
				DefaultEnabled: true,
			})
			provinceCount++
		}
	}

	for _, cn := range payload.CityNodes {
		isp := strings.TrimSpace(cn.Carrier)
		if !validCNCarrier(isp) {
			continue
		}
		prov := strings.TrimSpace(cn.Province)
		city := strings.TrimSpace(cn.City)
		host := strings.TrimSpace(cn.Endpoint)
		if host == "" || city == "" {
			continue
		}
		if _, dup := seen[host]; dup {
			continue
		}
		seen[host] = struct{}{}
		region := city
		if prov != "" {
			region = prov + "·" + city
		}
		targets = append(targets, syncedTarget{
			ISP:            isp,
			Region:         region,
			Label:          ispDisplayCN(isp) + " " + region,
			Host:           host,
			DefaultEnabled: false,
		})
		cityCount++
	}

	if len(targets) == 0 {
		return nil, 0, 0, "", errors.New("zstaticcdn returned zero valid nodes")
	}
	return targets, provinceCount, cityCount, strings.TrimSpace(payload.UpdatedAt), nil
}

func validCNCarrier(isp string) bool {
	return isp == "telecom" || isp == "unicom" || isp == "mobile"
}

func ispDisplayCN(isp string) string {
	switch isp {
	case "telecom":
		return "电信"
	case "unicom":
		return "联通"
	case "mobile":
		return "移动"
	default:
		return isp
	}
}

// reconcileSyncedTargets upserts fetched nodes into netquality_targets
// (source='builtin') and retires builtin rows no longer published upstream.
// Custom rows (source='custom') are never modified.
func reconcileSyncedTargets(ctx context.Context, db *sqlx.DB, targets []syncedTarget, now time.Time) (SyncResult, error) {
	tx, err := db.BeginTxx(ctx, nil)
	if err != nil {
		return SyncResult{}, err
	}
	defer func() { _ = tx.Rollback() }()

	type existingRow struct {
		ID      int64  `db:"id"`
		ISP     string `db:"isp"`
		Region  string `db:"region"`
		Label   string `db:"label"`
		Host    string `db:"host"`
		Enabled bool   `db:"enabled"`
	}
	var existing []existingRow
	if err := tx.SelectContext(ctx, &existing, `
		SELECT id, isp, region, label, host, enabled
		  FROM netquality_targets
		 WHERE source = 'builtin'`); err != nil {
		return SyncResult{}, err
	}
	existingByHost := make(map[string]existingRow, len(existing))
	for _, r := range existing {
		existingByHost[r.Host] = r
	}

	var res SyncResult
	incomingHosts := make(map[string]struct{}, len(targets))
	for _, t := range targets {
		incomingHosts[t.Host] = struct{}{}
		cur, ok := existingByHost[t.Host]
		if !ok {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO netquality_targets
				  (source, isp, region, label, host, enabled, created_at)
				VALUES ('builtin', $1, $2, $3, $4, $5, $6)
				ON CONFLICT (source, host) DO UPDATE SET
				  isp = excluded.isp,
				  region = excluded.region,
				  label = excluded.label`,
				t.ISP, t.Region, t.Label, t.Host, t.DefaultEnabled, now); err != nil {
				return SyncResult{}, err
			}
			res.Added++
			continue
		}
		if cur.ISP != t.ISP || cur.Region != t.Region || cur.Label != t.Label {
			if _, err := tx.ExecContext(ctx, `
				UPDATE netquality_targets
				   SET isp = $1, region = $2, label = $3
				 WHERE id = $4`,
				t.ISP, t.Region, t.Label, cur.ID); err != nil {
				return SyncResult{}, err
			}
			res.Updated++
		}
	}

	// Retire builtin targets that are no longer in zstaticcdn's list (this
	// also retires legacy hardcoded DNS rows on upgrade). Rows with zero
	// historical samples are deleted cleanly; rows with history are disabled
	// so historical queries keep resolving their labels.
	for _, cur := range existing {
		if _, keep := incomingHosts[cur.Host]; keep {
			continue
		}
		hasHistory, err := targetHasSamples(ctx, tx, cur.ID)
		if err != nil {
			return SyncResult{}, err
		}
		if !hasHistory {
			if _, err := tx.ExecContext(ctx, `DELETE FROM netquality_targets WHERE id = $1`, cur.ID); err != nil {
				return SyncResult{}, err
			}
			res.Retired++
		} else if cur.Enabled {
			if _, err := tx.ExecContext(ctx, `UPDATE netquality_targets SET enabled = false WHERE id = $1`, cur.ID); err != nil {
				return SyncResult{}, err
			}
			res.Retired++
		}
	}

	if err := tx.Commit(); err != nil {
		return SyncResult{}, err
	}

	// Seamless transition: if we retired legacy/removed builtin targets or
	// populated the catalog for the first time, any enabled host whose
	// active target set dropped to 0 is re-seeded with the currently-enabled
	// catalog targets so probing continues automatically.
	if res.Retired > 0 || (len(existing) == 0 && res.Added > 0) {
		var hostIDs []int64
		if err := db.SelectContext(ctx, &hostIDs, `SELECT server_id FROM netquality_hosts WHERE enabled = true`); err == nil {
			for _, sid := range hostIDs {
				var activeCount int
				if err := db.GetContext(ctx, &activeCount, `
					SELECT COUNT(*)
					  FROM netquality_host_targets ht
					  JOIN netquality_targets t ON t.id = ht.target_id
					 WHERE ht.server_id = $1 AND ht.enabled = true AND t.enabled = true`, sid); err != nil {
					continue
				}
				if activeCount == 0 {
					_ = seedHostTargets(ctx, db, sid)
				}
			}
		}
	}

	return res, nil
}

func targetHasSamples(ctx context.Context, tx *sqlx.Tx, targetID int64) (bool, error) {
	for _, table := range []string{"netquality_samples_raw", "netquality_samples_minute", "netquality_samples_hour"} {
		var one int
		err := tx.GetContext(ctx, &one, `SELECT 1 FROM `+table+` WHERE target_id = $1 LIMIT 1`, targetID)
		if err == nil {
			return true, nil
		}
	}
	return false, nil
}

func pushAllEnabledHostsWith(ctx context.Context, db *sqlx.DB, sendFn func(serverID int64, env agentapi.Envelope) error) {
	if sendFn == nil || db == nil {
		return
	}
	var ids []int64
	_ = db.SelectContext(ctx, &ids, `SELECT server_id FROM netquality_hosts WHERE enabled = true`)
	for _, id := range ids {
		PushConfig(ctx, db, sendFn, id)
	}
}
