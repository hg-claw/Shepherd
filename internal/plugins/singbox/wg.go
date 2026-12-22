package singbox

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/hg-claw/Shepherd/internal/plugins"
)

const (
	defaultWGMTU    = 1420
	defaultWGSubnet = "10.67.0.1/24"
)

func isWireGuardEndpoint(protocol, role, relayMode string) bool {
	return protocol == "wireguard" && (role != "relay" || relayMode != "forward")
}

// WGExtra is stored as JSON in singbox_inbounds.extra_json for protocol="wireguard".
type WGExtra struct {
	ServerPrivateKey string `json:"server_private_key"`
	ServerPublicKey  string `json:"server_public_key"`
	Address          string `json:"address"` // e.g. "10.67.0.1/24"
	MTU              int    `json:"mtu"`     // default 1420
}

// WGPeer represents one client peer attached to a sing-box WireGuard endpoint.
type WGPeer struct {
	ID               int64     `db:"id"                 json:"id"`
	InboundID        int64     `db:"inbound_id"         json:"inbound_id"`
	Name             string    `db:"name"               json:"name"`
	ClientPrivateKey string    `db:"client_private_key" json:"client_private_key"`
	ClientPublicKey  string    `db:"client_public_key"  json:"client_public_key"`
	PresharedKey     string    `db:"preshared_key"      json:"preshared_key"`
	ClientIP         string    `db:"client_ip"          json:"client_ip"`
	Reserved         string    `db:"reserved"           json:"reserved"`
	CreatedAt        time.Time `db:"created_at"         json:"created_at"`
	UpdatedAt        time.Time `db:"updated_at"         json:"updated_at"`
}

// GenerateWGKeypair creates a standard WireGuard Curve25519 keypair (Base64-encoded).
func GenerateWGKeypair() (privB64, pubB64 string, err error) {
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", "", fmt.Errorf("generate wg key: %w", err)
	}
	return base64.StdEncoding.EncodeToString(priv.Bytes()),
		base64.StdEncoding.EncodeToString(priv.PublicKey().Bytes()),
		nil
}

// GenerateWGPSK creates a 32-byte random Base64-encoded WireGuard preshared key.
func GenerateWGPSK() (string, error) {
	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", fmt.Errorf("generate wg psk: %w", err)
	}
	return base64.StdEncoding.EncodeToString(buf[:]), nil
}

// DeriveWGPublicKey computes the Curve25519 public key for a Base64 private key.
func DeriveWGPublicKey(privB64 string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(privB64))
	if err != nil || len(raw) != 32 {
		return "", errors.New("invalid wireguard private key (expected 32-byte base64)")
	}
	priv, err := ecdh.X25519().NewPrivateKey(raw)
	if err != nil {
		return "", fmt.Errorf("invalid wireguard private key: %w", err)
	}
	return base64.StdEncoding.EncodeToString(priv.PublicKey().Bytes()), nil
}

// ValidateWGKey checks that b64 decodes to a 32-byte WireGuard key.
func ValidateWGKey(b64 string) error {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil || len(raw) != 32 {
		return errors.New("invalid wireguard key (expected 32-byte base64)")
	}
	return nil
}

func parseWGExtra(raw *string) (WGExtra, error) {
	var cfg WGExtra
	if raw != nil && strings.TrimSpace(*raw) != "" {
		if err := json.Unmarshal([]byte(*raw), &cfg); err != nil {
			return WGExtra{}, fmt.Errorf("invalid wireguard extra json: %w", err)
		}
	}
	cfg.ServerPrivateKey = strings.TrimSpace(cfg.ServerPrivateKey)
	cfg.ServerPublicKey = strings.TrimSpace(cfg.ServerPublicKey)
	cfg.Address = strings.TrimSpace(cfg.Address)
	if cfg.MTU <= 0 {
		cfg.MTU = defaultWGMTU
	}
	return cfg, nil
}

// sanitizeWGExtraForAPI strips server_private_key before returning extra_json
// to the frontend (matching reality_private_key redaction).
func sanitizeWGExtraForAPI(raw *string) *string {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return raw
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(*raw), &m); err != nil {
		return raw
	}
	if _, ok := m["server_private_key"]; ok {
		m["server_private_key"] = "[REDACTED]"
	}
	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}
	s := string(b)
	return &s
}

func validateWGServerAddress(addr string) (netip.Prefix, error) {
	p, err := netip.ParsePrefix(strings.TrimSpace(addr))
	if err != nil || !p.IsValid() {
		return netip.Prefix{}, fmt.Errorf("wireguard address must be valid CIDR (e.g. %s)", defaultWGSubnet)
	}
	if p.Addr().Is4() && (p.Bits() < 8 || p.Bits() > 30) {
		return netip.Prefix{}, errors.New("wireguard IPv4 address prefix must be between /8 and /30")
	}
	return p, nil
}

func normalizeWGPeerIP(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", errors.New("client_ip required")
	}
	if strings.Contains(s, "/") {
		p, err := netip.ParsePrefix(s)
		if err != nil || !p.IsValid() {
			return "", fmt.Errorf("invalid client_ip %q", raw)
		}
		return p.String(), nil
	}
	a, err := netip.ParseAddr(s)
	if err != nil || !a.IsValid() {
		return "", fmt.Errorf("invalid client_ip %q", raw)
	}
	if a.Is4() {
		return netip.PrefixFrom(a, 32).String(), nil
	}
	return netip.PrefixFrom(a, 128).String(), nil
}

// nextFreeWGSubnet picks an unused 10.67.<n>.1/24 address across existing
// WireGuard inbounds on the same server.
func nextFreeWGSubnet(existing []Inbound) string {
	used := map[netip.Prefix]bool{}
	for _, in := range existing {
		if in.Protocol != "wireguard" {
			continue
		}
		cfg, err := parseWGExtra(in.ExtraJSON)
		if err != nil || cfg.Address == "" {
			continue
		}
		if p, err := netip.ParsePrefix(cfg.Address); err == nil {
			used[p.Masked()] = true
		}
	}
	for n := 0; n <= 254; n++ {
		cand := fmt.Sprintf("10.67.%d.1/24", n)
		p := netip.MustParsePrefix(cand)
		if !used[p.Masked()] {
			return cand
		}
	}
	return defaultWGSubnet
}

// nextFreeWGPeerIP allocates the next unused host IP inside serverCIDR.
func nextFreeWGPeerIP(serverCIDR string, existing []WGPeer) (string, error) {
	prefix, err := validateWGServerAddress(serverCIDR)
	if err != nil {
		return "", err
	}
	used := map[netip.Addr]bool{
		prefix.Addr():          true,
		prefix.Masked().Addr(): true,
	}
	for _, peer := range existing {
		if p, err := netip.ParsePrefix(strings.TrimSpace(peer.ClientIP)); err == nil {
			used[p.Addr()] = true
		} else if a, err := netip.ParseAddr(strings.TrimSpace(peer.ClientIP)); err == nil {
			used[a] = true
		}
	}
	masked := prefix.Masked()
	cur := masked.Addr().Next()
	for masked.Contains(cur) {
		next := cur.Next()
		// Skip IPv4 broadcast address (last address in prefix).
		if cur.Is4() && (!next.IsValid() || !masked.Contains(next)) {
			break
		}
		if !used[cur] {
			if cur.Is4() {
				return netip.PrefixFrom(cur, 32).String(), nil
			}
			return netip.PrefixFrom(cur, 128).String(), nil
		}
		cur = next
	}
	return "", fmt.Errorf("no free IP addresses left in %s", serverCIDR)
}

func parseWGReservedInts(s string) []int {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	if len(parts) != 3 {
		return nil
	}
	out := make([]int, 0, 3)
	for _, p := range parts {
		v, err := strconv.Atoi(strings.TrimSpace(p))
		if err != nil || v < 0 || v > 255 {
			return nil
		}
		out = append(out, v)
	}
	return out
}

func validateWGReserved(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", nil
	}
	vals := parseWGReservedInts(s)
	if len(vals) != 3 {
		return "", errors.New("reserved must be 3 comma-separated integers 0..255 (e.g. 0,0,0)")
	}
	return fmt.Sprintf("%d,%d,%d", vals[0], vals[1], vals[2]), nil
}

// prepareWGExtraForCreate ensures a newly created wireguard inbound has a
// valid keypair, CIDR subnet, and MTU.
func prepareWGExtraForCreate(raw *string, existingOnServer []Inbound) (*string, WGExtra, error) {
	cfg, err := parseWGExtra(raw)
	if err != nil {
		return nil, WGExtra{}, err
	}
	if cfg.ServerPrivateKey == "" || cfg.ServerPrivateKey == "[REDACTED]" {
		priv, pub, err := GenerateWGKeypair()
		if err != nil {
			return nil, WGExtra{}, err
		}
		cfg.ServerPrivateKey = priv
		cfg.ServerPublicKey = pub
	} else {
		pub, err := DeriveWGPublicKey(cfg.ServerPrivateKey)
		if err != nil {
			return nil, WGExtra{}, err
		}
		cfg.ServerPublicKey = pub
	}
	if cfg.Address == "" {
		cfg.Address = nextFreeWGSubnet(existingOnServer)
	}
	if _, err := validateWGServerAddress(cfg.Address); err != nil {
		return nil, WGExtra{}, err
	}
	if cfg.MTU < 1280 || cfg.MTU > 1500 {
		return nil, WGExtra{}, errors.New("wireguard mtu must be between 1280 and 1500")
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		return nil, WGExtra{}, err
	}
	s := string(b)
	return &s, cfg, nil
}

// mergeWGExtraForPatch preserves the existing server_private_key when omitted
// or "[REDACTED]", and validates updated address/mtu/key fields.
func mergeWGExtraForPatch(existingRaw, patchRaw *string) (*string, error) {
	cur, err := parseWGExtra(existingRaw)
	if err != nil {
		return nil, err
	}
	next, err := parseWGExtra(patchRaw)
	if err != nil {
		return nil, err
	}
	if next.ServerPrivateKey == "" || next.ServerPrivateKey == "[REDACTED]" {
		next.ServerPrivateKey = cur.ServerPrivateKey
		next.ServerPublicKey = cur.ServerPublicKey
	} else {
		pub, err := DeriveWGPublicKey(next.ServerPrivateKey)
		if err != nil {
			return nil, err
		}
		next.ServerPublicKey = pub
	}
	if next.Address == "" {
		next.Address = cur.Address
	}
	if _, err := validateWGServerAddress(next.Address); err != nil {
		return nil, err
	}
	if next.MTU < 1280 || next.MTU > 1500 {
		return nil, errors.New("wireguard mtu must be between 1280 and 1500")
	}
	b, err := json.Marshal(next)
	if err != nil {
		return nil, err
	}
	s := string(b)
	return &s, nil
}

// ── WGPeerStore ──────────────────────────────────────────────────────────────

type WGPeerStore struct {
	DB  *sqlx.DB
	Now func() time.Time
}

func (s *WGPeerStore) now() time.Time {
	if s.Now == nil {
		return time.Now().UTC()
	}
	return s.Now().UTC()
}

func (s *WGPeerStore) Insert(ctx context.Context, p WGPeer) (int64, error) {
	now := s.now()
	var id int64
	if err := s.DB.QueryRowxContext(ctx, `
		INSERT INTO singbox_wg_peers (
			inbound_id, name, client_private_key, client_public_key,
			preshared_key, client_ip, reserved, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING id`,
		p.InboundID, p.Name, p.ClientPrivateKey, p.ClientPublicKey,
		p.PresharedKey, p.ClientIP, p.Reserved, now, now).Scan(&id); err != nil {
		return 0, err
	}
	return id, nil
}

func (s *WGPeerStore) GetByID(ctx context.Context, id int64) (WGPeer, error) {
	var p WGPeer
	err := s.DB.GetContext(ctx, &p, `SELECT * FROM singbox_wg_peers WHERE id=$1`, id)
	return p, err
}

func (s *WGPeerStore) ListByInbound(ctx context.Context, inboundID int64) ([]WGPeer, error) {
	rows := []WGPeer{}
	err := s.DB.SelectContext(ctx, &rows,
		`SELECT * FROM singbox_wg_peers WHERE inbound_id=$1 ORDER BY id`, inboundID)
	return rows, err
}

func (s *WGPeerStore) ListAll(ctx context.Context) ([]WGPeer, error) {
	rows := []WGPeer{}
	err := s.DB.SelectContext(ctx, &rows,
		`SELECT * FROM singbox_wg_peers ORDER BY inbound_id, id`)
	return rows, err
}

func (s *WGPeerStore) ListByInbounds(ctx context.Context, inboundIDs []int64) (map[int64][]WGPeer, error) {
	out := map[int64][]WGPeer{}
	if len(inboundIDs) == 0 {
		return out, nil
	}
	q, args, err := sqlx.In(`SELECT * FROM singbox_wg_peers WHERE inbound_id IN (?) ORDER BY inbound_id, id`, inboundIDs)
	if err != nil {
		return nil, err
	}
	rows := []WGPeer{}
	if err := s.DB.SelectContext(ctx, &rows, s.DB.Rebind(q), args...); err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.InboundID] = append(out[r.InboundID], r)
	}
	return out, nil
}

func (s *WGPeerStore) CountByInbound(ctx context.Context) (map[int64]int, error) {
	type row struct {
		InboundID int64 `db:"inbound_id"`
		Count     int   `db:"cnt"`
	}
	rows := []row{}
	if err := s.DB.SelectContext(ctx, &rows,
		`SELECT inbound_id, COUNT(*) AS cnt FROM singbox_wg_peers GROUP BY inbound_id`); err != nil {
		return nil, err
	}
	out := make(map[int64]int, len(rows))
	for _, r := range rows {
		out[r.InboundID] = r.Count
	}
	return out, nil
}

func (s *WGPeerStore) Update(ctx context.Context, p WGPeer) error {
	_, err := s.DB.ExecContext(ctx, `
		UPDATE singbox_wg_peers
		   SET name=$1, client_private_key=$2, client_public_key=$3,
		       preshared_key=$4, client_ip=$5, reserved=$6, updated_at=$7
		 WHERE id=$8 AND inbound_id=$9`,
		p.Name, p.ClientPrivateKey, p.ClientPublicKey,
		p.PresharedKey, p.ClientIP, p.Reserved, s.now(), p.ID, p.InboundID)
	return err
}

func (s *WGPeerStore) Delete(ctx context.Context, inboundID, peerID int64) (int64, error) {
	res, err := s.DB.ExecContext(ctx,
		`DELETE FROM singbox_wg_peers WHERE id=$1 AND inbound_id=$2`, peerID, inboundID)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// ── HTTP Handlers ────────────────────────────────────────────────────────────

func postWGKeygenHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		priv, pub, err := GenerateWGKeypair()
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		psk, err := GenerateWGPSK()
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, map[string]string{
			"private_key":   priv,
			"public_key":    pub,
			"preshared_key": psk,
		})
	}
}

func getAllWGPeersHandler(deps plugins.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ps := &WGPeerStore{DB: deps.DB}
		peers, err := ps.ListAll(r.Context())
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, peers)
	}
}

func getInboundWGPeersHandler(deps plugins.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		inboundID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || inboundID <= 0 {
			writeErr(w, 400, "invalid inbound id")
			return
		}
		is := &InboundStore{DB: deps.DB}
		in, err := is.GetByID(r.Context(), inboundID)
		if err != nil {
			writeErr(w, 404, "inbound not found")
			return
		}
		if in.Protocol != "wireguard" {
			writeErr(w, 400, "inbound is not a wireguard endpoint")
			return
		}
		ps := &WGPeerStore{DB: deps.DB}
		peers, err := ps.ListByInbound(r.Context(), inboundID)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, peers)
	}
}

type postWGPeerBody struct {
	Name             string `json:"name"`
	ClientPrivateKey string `json:"client_private_key"`
	PresharedKey     string `json:"preshared_key"`
	GeneratePSK      bool   `json:"generate_psk"`
	ClientIP         string `json:"client_ip"`
	Reserved         string `json:"reserved"`
}

func postInboundWGPeerHandler(deps plugins.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		inboundID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || inboundID <= 0 {
			writeErr(w, 400, "invalid inbound id")
			return
		}
		var b postWGPeerBody
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			writeErr(w, 400, "bad json")
			return
		}
		is := &InboundStore{DB: deps.DB}
		in, err := is.GetByID(r.Context(), inboundID)
		if err != nil {
			writeErr(w, 404, "inbound not found")
			return
		}
		if in.Protocol != "wireguard" || (in.Role == "relay" && in.RelayMode == "forward") {
			writeErr(w, 409, "peers can only be managed on wireguard endpoints")
			return
		}
		wgCfg, err := parseWGExtra(in.ExtraJSON)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		ps := &WGPeerStore{DB: deps.DB}
		existing, err := ps.ListByInbound(r.Context(), inboundID)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		name := strings.TrimSpace(b.Name)
		if name == "" {
			name = fmt.Sprintf("peer-%d", len(existing)+1)
		}
		var priv, pub string
		if strings.TrimSpace(b.ClientPrivateKey) != "" {
			priv = strings.TrimSpace(b.ClientPrivateKey)
			pub, err = DeriveWGPublicKey(priv)
			if err != nil {
				writeErr(w, 400, err.Error())
				return
			}
		} else {
			priv, pub, err = GenerateWGKeypair()
			if err != nil {
				writeErr(w, 500, err.Error())
				return
			}
		}
		psk := strings.TrimSpace(b.PresharedKey)
		if psk != "" {
			if err := ValidateWGKey(psk); err != nil {
				writeErr(w, 400, "invalid preshared_key")
				return
			}
		} else if b.GeneratePSK {
			psk, err = GenerateWGPSK()
			if err != nil {
				writeErr(w, 500, err.Error())
				return
			}
		}
		var clientIP string
		if strings.TrimSpace(b.ClientIP) != "" {
			clientIP, err = normalizeWGPeerIP(b.ClientIP)
			if err != nil {
				writeErr(w, 400, err.Error())
				return
			}
		} else {
			clientIP, err = nextFreeWGPeerIP(wgCfg.Address, existing)
			if err != nil {
				writeErr(w, 409, err.Error())
				return
			}
		}
		reserved, err := validateWGReserved(b.Reserved)
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		for _, ep := range existing {
			if ep.ClientIP == clientIP {
				writeErr(w, 409, fmt.Sprintf("client_ip %s already assigned to peer %q", clientIP, ep.Name))
				return
			}
			if ep.ClientPublicKey == pub {
				writeErr(w, 409, fmt.Sprintf("client public key already assigned to peer %q", ep.Name))
				return
			}
		}
		id, err := ps.Insert(r.Context(), WGPeer{
			InboundID:        inboundID,
			Name:             name,
			ClientPrivateKey: priv,
			ClientPublicKey:  pub,
			PresharedKey:     psk,
			ClientIP:         clientIP,
			Reserved:         reserved,
		})
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		created, err := ps.GetByID(r.Context(), id)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		asyncDeploy(deps, in.ServerID)
		writeJSON(w, 201, created)
	}
}

type patchWGPeerBody struct {
	Name         *string `json:"name"`
	ClientIP     *string `json:"client_ip"`
	PresharedKey *string `json:"preshared_key"`
	Reserved     *string `json:"reserved"`
	RotateKeys   bool    `json:"rotate_keys"`
}

func patchInboundWGPeerHandler(deps plugins.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		inboundID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || inboundID <= 0 {
			writeErr(w, 400, "invalid inbound id")
			return
		}
		peerID, err := strconv.ParseInt(r.PathValue("peer_id"), 10, 64)
		if err != nil || peerID <= 0 {
			writeErr(w, 400, "invalid peer id")
			return
		}
		var b patchWGPeerBody
		if err := json.NewDecoder(r.Body).Decode(&b); err != nil {
			writeErr(w, 400, "bad json")
			return
		}
		is := &InboundStore{DB: deps.DB}
		in, err := is.GetByID(r.Context(), inboundID)
		if err != nil {
			writeErr(w, 404, "inbound not found")
			return
		}
		ps := &WGPeerStore{DB: deps.DB}
		peer, err := ps.GetByID(r.Context(), peerID)
		if err != nil || peer.InboundID != inboundID {
			writeErr(w, 404, "peer not found")
			return
		}
		if b.Name != nil {
			n := strings.TrimSpace(*b.Name)
			if n == "" {
				writeErr(w, 400, "name cannot be empty")
				return
			}
			peer.Name = n
		}
		if b.ClientIP != nil {
			ip, err := normalizeWGPeerIP(*b.ClientIP)
			if err != nil {
				writeErr(w, 400, err.Error())
				return
			}
			peer.ClientIP = ip
		}
		if b.PresharedKey != nil {
			psk := strings.TrimSpace(*b.PresharedKey)
			if psk != "" {
				if err := ValidateWGKey(psk); err != nil {
					writeErr(w, 400, "invalid preshared_key")
					return
				}
			}
			peer.PresharedKey = psk
		}
		if b.Reserved != nil {
			res, err := validateWGReserved(*b.Reserved)
			if err != nil {
				writeErr(w, 400, err.Error())
				return
			}
			peer.Reserved = res
		}
		if b.RotateKeys {
			priv, pub, err := GenerateWGKeypair()
			if err != nil {
				writeErr(w, 500, err.Error())
				return
			}
			peer.ClientPrivateKey = priv
			peer.ClientPublicKey = pub
		}
		existing, err := ps.ListByInbound(r.Context(), inboundID)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		for _, ep := range existing {
			if ep.ID == peer.ID {
				continue
			}
			if ep.ClientIP == peer.ClientIP {
				writeErr(w, 409, fmt.Sprintf("client_ip %s already assigned to peer %q", peer.ClientIP, ep.Name))
				return
			}
		}
		if err := ps.Update(r.Context(), peer); err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		updated, err := ps.GetByID(r.Context(), peer.ID)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		asyncDeploy(deps, in.ServerID)
		writeJSON(w, 200, updated)
	}
}

func deleteInboundWGPeerHandler(deps plugins.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		inboundID, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || inboundID <= 0 {
			writeErr(w, 400, "invalid inbound id")
			return
		}
		peerID, err := strconv.ParseInt(r.PathValue("peer_id"), 10, 64)
		if err != nil || peerID <= 0 {
			writeErr(w, 400, "invalid peer id")
			return
		}
		is := &InboundStore{DB: deps.DB}
		in, err := is.GetByID(r.Context(), inboundID)
		if err != nil {
			writeErr(w, 404, "inbound not found")
			return
		}
		ps := &WGPeerStore{DB: deps.DB}
		n, err := ps.Delete(r.Context(), inboundID, peerID)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		if n == 0 {
			writeErr(w, 404, "peer not found")
			return
		}
		asyncDeploy(deps, in.ServerID)
		w.WriteHeader(204)
	}
}
