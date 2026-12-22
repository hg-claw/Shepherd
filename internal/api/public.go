package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	"github.com/hg-claw/Shepherd/internal/agentsvc"
	"github.com/hg-claw/Shepherd/internal/livenet"
	"github.com/hg-claw/Shepherd/internal/serversvc"
	"github.com/hg-claw/Shepherd/internal/telemetrysvc"
)

// maxPublicLiveNetConns is the global cap on concurrent anonymous
// LiveNetWS connections. Excess connections are rejected with 503.
const maxPublicLiveNetConns = 256

type PublicAPI struct {
	Servers      *serversvc.Service
	Settings     *serversvc.SettingsStore
	Query        *telemetrysvc.Query
	Hub          *agentsvc.Hub
	Tokens       *agentsvc.Service // for AgentStatus token lookup
	BuildVersion string            // injected from cfg.BuildVersion; surfaced via /api/version
	// DBDriver is the configured database driver ("sqlite" or "postgres");
	// surfaced via /api/version so the admin UI can show the real backend
	// instead of a hardcoded "SQLite" label. The driver name itself is not
	// sensitive (no DSN/credentials leaked), so exposing it on the public
	// endpoint is fine.
	DBDriver string
	// LiveNet is the live-net hub used to stream per-server throughput to
	// anonymous public browsers. Optional — nil disables the endpoint.
	LiveNet *livenet.Hub
	// NetqualitySummary is set by main.go to the netquality plugin's
	// LatestPerISP helper. Left nil in tests / when the plugin isn't
	// linked; nil-safe (the public list handler skips the augmentation).
	NetqualitySummary func(ctx context.Context, serverID int64) []NetqualityISPSummary
	// NetqualitySummaryForAll is the batch form used by the wall list; nil when
	// the netquality plugin isn't wired. Keyed by server_id; absent → no data.
	NetqualitySummaryForAll func(ctx context.Context, ids []int64) map[int64][]NetqualityISPSummary
	// NetqualityHistory powers the public detail page chart. Same nil-
	// safe contract — the handler returns an empty list if unset, never
	// 500s. range is one of "1h" / "24h" / "7d"; sloppy values are
	// silently downgraded by the helper.
	NetqualityHistory func(ctx context.Context, serverID int64, rng string) []NetqualityISPHistoryRow
	statusLimit       *tokenRateLimiter
	liveNetConns      atomic.Int64
}

// NetqualityISPSummary is one ISP's recent average RTT/loss for a
// public-wall card. Kept here (not imported from the plugin) so
// PublicAPI doesn't pull in plugins/* in tests.
type NetqualityISPSummary struct {
	ISP      string  `json:"isp"`
	RTTAvgMs float64 `json:"rtt_avg_ms"`
	LossPct  float64 `json:"loss_pct"`
}

// NetqualityISPHistoryRow is one ISP's time-series for the public chart.
// One row per ISP per request; points already ordered by ts ascending.
type NetqualityISPHistoryRow struct {
	ISP    string                      `json:"isp"`
	Points []NetqualityISPHistoryPoint `json:"points"`
}

type NetqualityISPHistoryPoint struct {
	TS       time.Time `json:"ts"`
	RTTAvgMs *float64  `json:"rtt_avg_ms,omitempty"`
	LossPct  *float64  `json:"loss_pct,omitempty"`
}

// Version returns the running server's BuildVersion and DB driver. Public —
// admin UI uses this to display the current release tag in the settings page
// and side nav, replacing a previously hardcoded version literal that went
// stale. db_driver lets the Storage settings tab show the real database
// backend instead of a hardcoded "SQLite" pill.
func (a *PublicAPI) Version(w http.ResponseWriter, _ *http.Request) {
	v := a.BuildVersion
	if v == "" {
		v = "dev"
	}
	d := a.DBDriver
	if d == "" {
		d = "sqlite"
	}
	writeJSON(w, 200, map[string]any{"version": v, "db_driver": d})
}

// InitRateLimit configures the per-token rate limit for AgentStatus.
// Called once at startup; tests set their own via direct field access.
func (a *PublicAPI) InitRateLimit(max int, window time.Duration) {
	a.statusLimit = newTokenRateLimiter(max, window)
}

type publicCard struct {
	ID             int64   `json:"id"`
	Alias          string  `json:"alias"`
	Group          string  `json:"group"`
	CountryCode    string  `json:"country_code"`
	Online         bool    `json:"online"`
	Platform       string  `json:"platform,omitempty"`
	Arch           string  `json:"arch,omitempty"`
	TrafficRxBytes int64   `json:"traffic_rx_bytes"`
	TrafficTxBytes int64   `json:"traffic_tx_bytes"`
	Latest         *latest `json:"latest,omitempty"`
	// Netquality is per-ISP RTT/loss the netquality plugin recorded
	// recently for this server. Omitted from the wire when the plugin
	// isn't enabled or hasn't sampled yet — the wall UI just renders
	// the rest of the card.
	Netquality []NetqualityISPSummary `json:"netquality,omitempty"`
}

type latest struct {
	TS        time.Time           `json:"ts"`
	CPUPct    float64             `json:"cpu_pct"`
	MemPct    float64             `json:"mem_pct"`
	DisksPct  []float64           `json:"disks_pct"`
	NetRxBps  int64               `json:"net_rx_bps"`
	NetTxBps  int64               `json:"net_tx_bps"`
	NetIfaces []agentapi.NetIface `json:"net_ifaces,omitempty"`
	Load1     float64             `json:"load_1"`
	TCPConn   int                 `json:"tcp_conn"`
}

func (a *PublicAPI) Servers_ListPublic(w http.ResponseWriter, r *http.Request) {
	all, err := a.Servers.List(r.Context())
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	intervalStr, _ := a.Settings.Get(r.Context(), "default_telemetry_interval_seconds")
	intervalSecs, _ := strconv.Atoi(intervalStr)
	if intervalSecs <= 0 {
		intervalSecs = 30
	}
	threshold := time.Duration(intervalSecs*3) * time.Second
	if threshold < 90*time.Second {
		threshold = 90 * time.Second
	}

	out := []publicCard{}
	ids := make([]int64, 0, len(all))
	for _, s := range all {
		if s.ShowOnPublic {
			ids = append(ids, s.ID)
		}
	}
	latestByID, _ := a.Query.LatestForAll(r.Context(), ids)
	trafficByID, _ := a.Query.HostTrafficForAll(r.Context(), ids)
	var nqByID map[int64][]NetqualityISPSummary
	if a.NetqualitySummaryForAll != nil {
		nqByID = a.NetqualitySummaryForAll(r.Context(), ids)
	}

	for _, s := range all {
		if !s.ShowOnPublic {
			continue
		}
		alias := s.PublicAlias.String
		if !s.PublicAlias.Valid || alias == "" {
			alias = s.Name
		}
		card := publicCard{
			ID:          s.ID,
			Alias:       alias,
			Group:       s.PublicGroup.String,
			CountryCode: s.CountryCode.String,
			Online:      s.AgentLastSeen.Valid && time.Since(s.AgentLastSeen.Time) <= threshold,
		}
		if pt := latestByID[s.ID]; pt != nil {
			card.Latest = renderLatest(pt)
		}
		if a.LiveNet != nil && card.Online {
			if liveSample, recvAt, ok := a.LiveNet.LatestWithTime(s.ID); ok && time.Since(recvAt) <= threshold {
				card.Latest = overlayPublicLive(card.Latest, liveSample)
			}
		}
		if s.AgentOS.Valid {
			card.Platform = s.AgentOS.String
		}
		if s.AgentArch.Valid {
			card.Arch = s.AgentArch.String
		}
		if tr := trafficByID[s.ID]; tr != nil {
			card.TrafficRxBytes = tr.CumBytesDown
			card.TrafficTxBytes = tr.CumBytesUp
		}
		if nq := nqByID[s.ID]; len(nq) > 0 {
			card.Netquality = nq
		}
		out = append(out, card)
	}
	writeJSON(w, 200, out)
}

// NetqualityHistoryHandler serves the public per-server netquality chart.
// GET /api/public/servers/{id}/netquality?range=1h|24h|7d
//
// The server must be opt-in to public visibility (show_on_public) AND
// have the netquality plugin enabled, otherwise we return an empty
// array — never a 4xx. Public callers must not be able to fingerprint
// "is the plugin on" from this endpoint.
func (a *PublicAPI) NetqualityHistoryHandler(w http.ResponseWriter, r *http.Request) {
	const prefix = "/api/public/servers/"
	rest := strings.TrimPrefix(r.URL.Path, prefix)
	// path = "{id}/netquality"
	parts := strings.SplitN(rest, "/", 2)
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		writeError(w, 400, "bad id")
		return
	}
	s, err := a.Servers.Get(r.Context(), id)
	if err != nil || s == nil || !s.ShowOnPublic {
		// Mirror Telemetry: hide unpublished servers from the public.
		writeJSON(w, 200, []any{})
		return
	}
	rng := r.URL.Query().Get("range")
	if rng == "" {
		rng = "1h"
	}
	if a.NetqualityHistory == nil {
		writeJSON(w, 200, []any{})
		return
	}
	rows := a.NetqualityHistory(r.Context(), id, rng)
	if rows == nil {
		writeJSON(w, 200, []any{})
		return
	}
	writeJSON(w, 200, rows)
}

func renderLatest(p *telemetrysvc.Point) *latest {
	l := &latest{}
	l.TS = p.TS
	if p.CPU != nil {
		l.CPUPct = *p.CPU
	}
	if p.MemUsed != nil && p.MemTotal != nil && *p.MemTotal > 0 {
		l.MemPct = float64(*p.MemUsed) / float64(*p.MemTotal) * 100
	}
	if p.Load1 != nil {
		l.Load1 = *p.Load1
	}
	if p.NetRxBps != nil {
		l.NetRxBps = *p.NetRxBps
	}
	if p.NetTxBps != nil {
		l.NetTxBps = *p.NetTxBps
	}
	if p.TCPConn != nil {
		l.TCPConn = *p.TCPConn
	}
	if p.DisksJSON != nil {
		var disks []struct {
			Used  int64 `json:"used"`
			Total int64 `json:"total"`
		}
		if err := json.Unmarshal([]byte(*p.DisksJSON), &disks); err == nil {
			for _, d := range disks {
				if d.Total > 0 {
					l.DisksPct = append(l.DisksPct, float64(d.Used)/float64(d.Total)*100)
				}
			}
		}
	}
	return l
}

func (a *PublicAPI) Telemetry(w http.ResponseWriter, r *http.Request) {
	const prefix = "/api/public/servers/"
	const suffix = "/telemetry"
	if !strings.HasPrefix(r.URL.Path, prefix) || !strings.HasSuffix(r.URL.Path, suffix) {
		writeError(w, 400, "bad path")
		return
	}
	mid := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, prefix), suffix)
	id, err := strconv.ParseInt(mid, 10, 64)
	if err != nil {
		writeError(w, 400, "bad id")
		return
	}
	srv, err := a.Servers.Get(r.Context(), id)
	if err != nil || !srv.ShowOnPublic {
		writeError(w, 404, "not found")
		return
	}
	rng := telemetrysvc.Range(r.URL.Query().Get("range"))
	pts, err := a.Query.Series(r.Context(), id, rng)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, pts)
}

func (a *PublicAPI) GetSettings(w http.ResponseWriter, r *http.Request) {
	mode, _ := a.Settings.Get(r.Context(), "public_display_mode")
	if mode == "" {
		mode = "both"
	}
	writeJSON(w, 200, map[string]string{"public_display_mode": mode})
}

// Healthz is a liveness probe used by docker compose's healthcheck.
// Returns 200 immediately as long as the HTTP server can answer.
// Does not touch the DB; if you want a readiness probe that does, add a
// separate /readyz.
func (a *PublicAPI) Healthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, 200, map[string]any{"ok": true})
}

// AgentStatus is a public, token-authenticated endpoint used by the
// install script to verify the agent has connected. Returns 404 for
// unknown / expired tokens, 429 when the per-token rate limit is hit,
// and 200 with {online, last_seen_at} otherwise.
//
// `online` is true if agent_last_seen is non-null and within the last 60s.
func overlayPublicLive(cur *latest, s agentapi.LiveNetSample) *latest {
	if cur == nil {
		if s.CPUPct == nil {
			return nil
		}
		cur = &latest{}
	}
	if !s.TS.IsZero() && s.TS.After(cur.TS) {
		cur.TS = s.TS
	}
	cur.NetRxBps = s.RxBps
	cur.NetTxBps = s.TxBps
	if len(s.NetIfaces) > 0 {
		cur.NetIfaces = append([]agentapi.NetIface(nil), s.NetIfaces...)
	}
	if s.CPUPct != nil {
		cur.CPUPct = *s.CPUPct
	}
	if s.MemPct != nil {
		cur.MemPct = *s.MemPct
	} else if s.MemUsed != nil && s.MemTotal != nil && *s.MemTotal > 0 {
		cur.MemPct = float64(*s.MemUsed) / float64(*s.MemTotal) * 100
	}
	if len(s.DisksPct) > 0 {
		cur.DisksPct = append([]float64(nil), s.DisksPct...)
	}
	if s.Load1 != nil {
		cur.Load1 = *s.Load1
	}
	if s.TCPConn != nil {
		cur.TCPConn = *s.TCPConn
	}
	return cur
}

// wallLiveFrame is one live telemetry sample tagged with its server, streamed
// to the public wall's multiplexed WebSocket.
type wallLiveFrame struct {
	ServerID  int64               `json:"server_id"`
	TS        time.Time           `json:"ts"`
	RxBps     int64               `json:"rx_bps"`
	TxBps     int64               `json:"tx_bps"`
	NetIfaces []agentapi.NetIface `json:"net_ifaces,omitempty"`
	CPUPct    *float64            `json:"cpu_pct,omitempty"`
	MemPct    *float64            `json:"mem_pct,omitempty"`
	DisksPct  []float64           `json:"disks_pct,omitempty"`
	Load1     *float64            `json:"load_1,omitempty"`
	TCPConn   *int                `json:"tcp_conn,omitempty"`
}

func makeWallLiveFrame(serverID int64, s agentapi.LiveNetSample) wallLiveFrame {
	memPct := s.MemPct
	if memPct == nil && s.MemUsed != nil && s.MemTotal != nil && *s.MemTotal > 0 {
		p := float64(*s.MemUsed) / float64(*s.MemTotal) * 100
		memPct = &p
	}
	return wallLiveFrame{
		ServerID:  serverID,
		TS:        s.TS,
		RxBps:     s.RxBps,
		TxBps:     s.TxBps,
		NetIfaces: s.NetIfaces,
		CPUPct:    s.CPUPct,
		MemPct:    memPct,
		DisksPct:  s.DisksPct,
		Load1:     s.Load1,
		TCPConn:   s.TCPConn,
	}
}

// taggingConn adapts a single browser conn into N per-server hub watchers,
// tagging each LiveNetSample with its server_id. The inner conn (wsLiveConn)
// serializes the concurrent writes from those watchers via its own mutex.
type taggingConn struct {
	serverID int64
	inner    livenet.Conn
}

func (t *taggingConn) WriteJSON(v any) error {
	s, ok := v.(agentapi.LiveNetSample)
	if !ok {
		return nil // hub only ever sends LiveNetSample
	}
	return t.inner.WriteJSON(makeWallLiveFrame(t.serverID, s))
}

// tryAcquireLiveNetSlot reserves a public live-net connection slot, returning
// false when the global cap is already reached.
func (a *PublicAPI) tryAcquireLiveNetSlot() bool {
	if a.liveNetConns.Add(1) > maxPublicLiveNetConns {
		a.liveNetConns.Add(-1)
		return false
	}
	return true
}

func (a *PublicAPI) releaseLiveNetSlot() { a.liveNetConns.Add(-1) }

// LiveNetWS streams ~1s live network throughput for every opted-in server to an
// anonymous public browser. One socket, multiplexed: the browser conn is
// subscribed to each show_on_public server in the hub via a taggingConn.
// GET /api/public/net-live/ws
func (a *PublicAPI) LiveNetWS(w http.ResponseWriter, r *http.Request) {
	if a.LiveNet == nil {
		writeError(w, 503, "unavailable")
		return
	}
	if !a.tryAcquireLiveNetSlot() {
		writeError(w, 503, "too many live connections")
		return
	}
	defer a.releaseLiveNetSlot()
	all, err := a.Servers.List(r.Context())
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	conn, err := liveNetUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()
	shared := &wsLiveConn{conn: conn}
	var detaches []func()
	for _, s := range all {
		if !s.ShowOnPublic {
			continue
		}
		detaches = append(detaches, a.LiveNet.Subscribe(s.ID, &taggingConn{serverID: s.ID, inner: shared}))
		if latestSample, recvAt, ok := a.LiveNet.LatestWithTime(s.ID); ok && time.Since(recvAt) <= 90*time.Second {
			_ = shared.WriteJSON(makeWallLiveFrame(s.ID, latestSample))
		}
	}
	defer func() {
		for _, d := range detaches {
			d()
		}
	}()
	runLiveWSReadLoop(conn, shared)
}

func (a *PublicAPI) AgentStatus(w http.ResponseWriter, r *http.Request) {
	token := r.URL.Query().Get("token")
	if token == "" {
		writeError(w, 400, "token required")
		return
	}
	if a.statusLimit != nil && !a.statusLimit.allow(token) {
		writeError(w, 429, "rate limit exceeded")
		return
	}
	serverID, err := a.Tokens.LookupEnrollment(r.Context(), token)
	if err != nil {
		writeError(w, 404, "unknown or expired token")
		return
	}
	srv, err := a.Servers.Get(r.Context(), serverID)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	online := srv.AgentLastSeen.Valid &&
		time.Since(srv.AgentLastSeen.Time) <= 60*time.Second
	var lastSeenAt *string
	if srv.AgentLastSeen.Valid {
		s := srv.AgentLastSeen.Time.UTC().Format(time.RFC3339)
		lastSeenAt = &s
	}
	writeJSON(w, 200, map[string]any{
		"online":       online,
		"last_seen_at": lastSeenAt,
	})
}
