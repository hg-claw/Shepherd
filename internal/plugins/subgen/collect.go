package subgen

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/jmoiron/sqlx"

	"github.com/hg-claw/Shepherd/internal/serversvc"
)

func CollectNodes(ctx context.Context, db *sqlx.DB, sels []Selection) ([]Node, []string, error) {
	// Count how many distinct peers from the same singbox inbound appear in this
	// subscription so we can suffix peer names only when needed for clarity.
	peerCountByInbound := map[int64]int{}
	for _, sel := range sels {
		if sel.Source == "singbox" && sel.PeerID > 0 {
			peerCountByInbound[sel.InboundID]++
		}
	}
	var nodes []Node
	var warns []string
	for _, sel := range sels {
		switch sel.Source {
		case "xray":
			ns, w, err := collectXray(ctx, db, sel.InboundID)
			if err != nil {
				return nil, nil, err
			}
			if w != "" {
				warns = append(warns, w)
			} else {
				nodes = append(nodes, ns...)
			}
		case "singbox":
			ns, w, err := collectSingbox(ctx, db, sel.InboundID, sel.PeerID, peerCountByInbound[sel.InboundID] > 1)
			if err != nil {
				return nil, nil, err
			}
			if w != "" {
				warns = append(warns, w)
			} else {
				nodes = append(nodes, ns...)
			}
		case "mieru":
			ns, w, err := collectMieru(ctx, db, sel.InboundID)
			if err != nil {
				return nil, nil, err
			}
			if w != "" {
				warns = append(warns, w)
			} else {
				nodes = append(nodes, ns...)
			}
		default:
			warns = append(warns, fmt.Sprintf("unknown source %q for inbound %d", sel.Source, sel.InboundID))
		}
	}
	return nodes, warns, nil
}

func appendEntryLabel(base, label string) string {
	label = strings.TrimSpace(label)
	if label == "" {
		return base
	}
	return base + " - " + label
}

type xrayRow struct {
	Tag        string         `db:"tag"`
	Alias      string         `db:"alias"`
	Port       int            `db:"port"`
	Protocol   string         `db:"protocol"`
	UUID       sql.NullString `db:"uuid"`
	SNI        sql.NullString `db:"sni"`
	PublicKey  sql.NullString `db:"public_key"`
	ShortID    sql.NullString `db:"short_id"`
	WSPath     sql.NullString `db:"ws_path"`
	SSMethod   sql.NullString `db:"ss_method"`
	SSPassword sql.NullString `db:"ss_password"`
	SrvName     string         `db:"srv_name"`
	SrvHost     sql.NullString `db:"srv_host"`
	SrvEntryIPs string         `db:"srv_entry_ips"`
	SrvCountry  sql.NullString `db:"srv_country"`
}

func collectXray(ctx context.Context, db *sqlx.DB, id int64) ([]Node, string, error) {
	var r xrayRow
	err := db.GetContext(ctx, &r, `
		SELECT i.tag, COALESCE(i.alias,'') AS alias, i.port, i.protocol, i.uuid, i.sni, i.public_key, i.short_id,
		       i.ws_path, i.ss_method, i.ss_password,
		       s.name AS srv_name, s.ssh_host AS srv_host, COALESCE(s.entry_ips,'[]') AS srv_entry_ips, s.country_code AS srv_country
		  FROM xray_inbounds i JOIN servers s ON s.id=i.server_id WHERE i.id=$1`, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Sprintf("xray inbound %d not found", id), nil
		}
		return nil, "", err
	}
	entries := serversvc.EffectiveEntries(r.SrvHost.String, r.SrvEntryIPs)
	if len(entries) == 0 {
		return nil, fmt.Sprintf("xray %s on %s: no ssh_host, skipped", r.Tag, r.SrvName), nil
	}
	out := make([]Node, 0, len(entries))
	for _, entry := range entries {
		n := xrayInboundToNode(xrayLite{
			Tag: r.Tag, Alias: r.Alias, Port: r.Port, Protocol: r.Protocol,
			UUID: r.UUID.String, SNI: r.SNI.String, PublicKey: r.PublicKey.String,
			ShortID: r.ShortID.String, WSPath: r.WSPath.String,
			SSMethod: r.SSMethod.String, SSPassword: r.SSPassword.String,
		}, serverLite{Name: r.SrvName, Host: entry.Host, Country: r.SrvCountry.String})
		n.Name = appendEntryLabel(n.Name, entry.Label)
		out = append(out, n)
	}
	return out, "", nil
}

type singboxRow struct {
	Tag               string         `db:"tag"`
	Alias             string         `db:"alias"`
	Port              int            `db:"port"`
	Protocol          string         `db:"protocol"`
	Role              string         `db:"role"`
	RelayMode         string         `db:"relay_mode"`
	UUID              sql.NullString `db:"uuid"`
	Flow              sql.NullString `db:"flow"`
	Password          sql.NullString `db:"password"`
	SNI               sql.NullString `db:"sni"`
	RealityPub        sql.NullString `db:"reality_public_key"`
	RealitySID        sql.NullString `db:"reality_short_id"`
	TransportPath     sql.NullString `db:"transport_path"`
	TransportHost     sql.NullString `db:"transport_host"`
	SSMethod          sql.NullString `db:"ss_method"`
	ExtraJSON         sql.NullString `db:"extra_json"`
	UpInboundID       sql.NullInt64  `db:"upstream_inbound_id"`
	UpProtocol        sql.NullString `db:"upstream_protocol"`
	UpUUID            sql.NullString `db:"upstream_uuid"`
	UpFlow            sql.NullString `db:"upstream_flow"`
	UpPassword        sql.NullString `db:"upstream_password"`
	UpSNI             sql.NullString `db:"upstream_sni"`
	UpRealityPub      sql.NullString `db:"upstream_reality_public_key"`
	UpRealitySID      sql.NullString `db:"upstream_reality_short_id"`
	UpTransportPath   sql.NullString `db:"upstream_transport_path"`
	UpTransportHost   sql.NullString `db:"upstream_transport_host"`
	UpSSMethod        sql.NullString `db:"upstream_ss_method"`
	UpExtraJSON       sql.NullString `db:"upstream_extra_json"`
	SSHForwardEnabled bool           `db:"ssh_forward_enabled"`
	SSHHost           string         `db:"ssh_host"`
	SSHPort           int            `db:"ssh_port"`
	SSHUsername       string         `db:"ssh_username"`
	SSHPrivateKey     string         `db:"ssh_private_key"`
	SSHUseLocalhost   bool           `db:"ssh_use_localhost"`
	CertDomain        sql.NullString `db:"cert_domain"`
	UpCertDomain      sql.NullString `db:"upstream_cert_domain"`
	SrvName           string         `db:"srv_name"`
	SrvHost           sql.NullString `db:"srv_host"`
	SrvEntryIPs       string         `db:"srv_entry_ips"`
	SrvCountry        sql.NullString `db:"srv_country"`
}

func ns(v sql.NullString) *string {
	if v.Valid {
		s := v.String
		return &s
	}
	return nil
}

func collectSingbox(ctx context.Context, db *sqlx.DB, id, peerID int64, includePeerName bool) ([]Node, string, error) {
	var r singboxRow
	err := db.GetContext(ctx, &r, `
		SELECT i.tag, COALESCE(i.alias,'') AS alias, i.port, i.protocol, i.role, i.relay_mode, i.uuid, i.flow, i.password, i.sni,
		       i.reality_public_key, i.reality_short_id, i.transport_path, i.transport_host,
		       i.ss_method, i.extra_json, i.upstream_inbound_id,
		       i.ssh_forward_enabled, i.ssh_host, i.ssh_port, i.ssh_username, i.ssh_private_key, i.ssh_use_localhost,
		       u.protocol AS upstream_protocol, u.uuid AS upstream_uuid, u.flow AS upstream_flow,
		       u.password AS upstream_password, u.sni AS upstream_sni,
		       u.reality_public_key AS upstream_reality_public_key, u.reality_short_id AS upstream_reality_short_id,
		       u.transport_path AS upstream_transport_path, u.transport_host AS upstream_transport_host,
		       u.ss_method AS upstream_ss_method, u.extra_json AS upstream_extra_json,
		       c.domain AS cert_domain, uc.domain AS upstream_cert_domain,
		       s.name AS srv_name, s.ssh_host AS srv_host, COALESCE(s.entry_ips,'[]') AS srv_entry_ips, s.country_code AS srv_country
		  FROM singbox_inbounds i
		  JOIN servers s ON s.id=i.server_id
		  LEFT JOIN singbox_inbounds u ON u.id=i.upstream_inbound_id
		  LEFT JOIN singbox_certificates c ON c.id=i.cert_id
		  LEFT JOIN singbox_certificates uc ON uc.id=u.cert_id
		 WHERE i.id=$1`, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Sprintf("singbox inbound %d not found", id), nil
		}
		return nil, "", err
	}
	entries := serversvc.EffectiveEntries(r.SrvHost.String, r.SrvEntryIPs)
	if len(entries) == 0 {
		return nil, fmt.Sprintf("singbox %s on %s: no ssh_host, skipped", r.Tag, r.SrvName), nil
	}
	isForward := r.Role == "relay" && r.RelayMode == "forward"
	if r.Protocol == "direct" {
		return nil, fmt.Sprintf("singbox %s on %s: direct port forward is not a proxy node, skipped", r.Tag, r.SrvName), nil
	}
	effectiveProto := r.Protocol
	wgOwnerInboundID := id
	wgExtraRaw := r.ExtraJSON
	if isForward {
		if !r.UpProtocol.Valid || r.UpProtocol.String == "" {
			return nil, fmt.Sprintf("singbox %s on %s: forward relay upstream landing missing, skipped", r.Tag, r.SrvName), nil
		}
		effectiveProto = r.UpProtocol.String
		if r.UpInboundID.Valid {
			wgOwnerInboundID = r.UpInboundID.Int64
		}
		wgExtraRaw = r.UpExtraJSON
	}
	if effectiveProto == "wireguard" {
		return collectSingboxWireGuard(ctx, db, r, wgOwnerInboundID, peerID, wgExtraRaw.String, entries, includePeerName)
	}
	var lite singboxLite
	if isForward {
		// Forward relays are transparent forwarders: the client connects to the
		// relay's host:port but speaks the LANDING's protocol/creds. Build the
		// node from the upstream landing, keeping the relay's own server:port.
		lite = singboxLite{
			Tag: r.Tag, Alias: r.Alias, Port: r.Port, Protocol: r.UpProtocol.String, Role: r.Role, RelayMode: r.RelayMode,
			UUID: ns(r.UpUUID), Flow: ns(r.UpFlow), Password: ns(r.UpPassword), SNI: stringPtr(fallbackSNI(r.UpSNI, r.UpCertDomain.String)),
			RealityPublicKey: ns(r.UpRealityPub), RealityShortID: ns(r.UpRealitySID),
			TransportPath: ns(r.UpTransportPath), TransportHost: ns(r.UpTransportHost),
			SSMethod: ns(r.UpSSMethod), ExtraJSON: ns(r.UpExtraJSON),
			Insecure:          certVerificationInsecure(r.UpProtocol.String, r.UpCertDomain.String, r.UpSNI),
			SSHForwardEnabled: r.SSHForwardEnabled, SSHHost: r.SSHHost, SSHPort: r.SSHPort,
			SSHUsername: r.SSHUsername, SSHPrivateKey: r.SSHPrivateKey, SSHUseLocalhost: r.SSHUseLocalhost,
		}
	} else {
		lite = singboxLite{
			Tag: r.Tag, Alias: r.Alias, Port: r.Port, Protocol: r.Protocol, Role: r.Role, RelayMode: r.RelayMode,
			UUID: ns(r.UUID), Flow: ns(r.Flow), Password: ns(r.Password), SNI: stringPtr(fallbackSNI(r.SNI, r.CertDomain.String)),
			RealityPublicKey: ns(r.RealityPub), RealityShortID: ns(r.RealitySID),
			TransportPath: ns(r.TransportPath), TransportHost: ns(r.TransportHost),
			SSMethod: ns(r.SSMethod), ExtraJSON: ns(r.ExtraJSON),
			Insecure:          certVerificationInsecure(r.Protocol, r.CertDomain.String, r.SNI),
			SSHForwardEnabled: r.SSHForwardEnabled, SSHHost: r.SSHHost, SSHPort: r.SSHPort,
			SSHUsername: r.SSHUsername, SSHPrivateKey: r.SSHPrivateKey, SSHUseLocalhost: r.SSHUseLocalhost,
		}
	}
	out := make([]Node, 0, len(entries))
	for _, entry := range entries {
		n := singboxInboundToNode(lite, serverLite{Name: r.SrvName, Host: entry.Host, Country: r.SrvCountry.String})
		n.Name = appendEntryLabel(n.Name, entry.Label)
		out = append(out, n)
	}
	return out, "", nil
}

func collectSingboxWireGuard(
	ctx context.Context,
	db *sqlx.DB,
	r singboxRow,
	wgOwnerInboundID, peerID int64,
	wgExtraJSON string,
	entries []serversvc.EntryIP,
	includePeerName bool,
) ([]Node, string, error) {
	if peerID <= 0 {
		return nil, fmt.Sprintf("singbox wireguard %s on %s: no peer selected, skipped", r.Tag, r.SrvName), nil
	}
	var wgMeta struct {
		ServerPublicKey string `json:"server_public_key"`
		MTU             int    `json:"mtu"`
	}
	if err := json.Unmarshal([]byte(wgExtraJSON), &wgMeta); err != nil || strings.TrimSpace(wgMeta.ServerPublicKey) == "" {
		return nil, fmt.Sprintf("singbox wireguard %s on %s: missing server public key, skipped", r.Tag, r.SrvName), nil
	}
	var peer struct {
		Name             string `db:"name"`
		ClientPrivateKey string `db:"client_private_key"`
		PresharedKey     string `db:"preshared_key"`
		ClientIP         string `db:"client_ip"`
		Reserved         string `db:"reserved"`
	}
	err := db.GetContext(ctx, &peer, `
		SELECT name, client_private_key, preshared_key, client_ip, reserved
		  FROM singbox_wg_peers
		 WHERE id=$1 AND inbound_id=$2`, peerID, wgOwnerInboundID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Sprintf("singbox wireguard %s peer %d not found, skipped", r.Tag, peerID), nil
		}
		return nil, "", err
	}
	mtu := wgMeta.MTU
	if mtu <= 0 {
		mtu = 1420
	}
	out := make([]Node, 0, len(entries))
	for _, entry := range entries {
		extra := map[string]any{
			"private_key": peer.ClientPrivateKey,
			"public_key":  strings.TrimSpace(wgMeta.ServerPublicKey),
			"ip":          peer.ClientIP,
			"mtu":         mtu,
			"udp":         true,
		}
		if peer.PresharedKey != "" {
			extra["preshared_key"] = peer.PresharedKey
		}
		if peer.Reserved != "" {
			extra["reserved"] = peer.Reserved
		}
		baseName := aliasOrDefault(r.Alias, serverLite{Name: r.SrvName, Host: entry.Host, Country: r.SrvCountry.String}, "wireguard")
		if includePeerName && strings.TrimSpace(peer.Name) != "" {
			baseName += " (" + strings.TrimSpace(peer.Name) + ")"
		}
		out = append(out, Node{
			Name:     appendEntryLabel(baseName, entry.Label),
			Protocol: "wireguard",
			Server:   entry.Host,
			Port:     r.Port,
			Country:  r.SrvCountry.String,
			Extra:    extra,
		})
	}
	return out, "", nil
}

func stringPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// certVerificationInsecure is conservative for TLS landings: when the
// certificate domain is unknown (old rows or externally managed certs), the
// generated client cannot prove that the SNI is covered, so it must opt out of
// certificate verification. Non-TLS protocols never receive this flag.
func certVerificationInsecure(protocol, certDomain string, sni sql.NullString) bool {
	if !tlsProtocol(protocol) {
		return false
	}
	if certDomain == "" {
		return true
	}
	if !sni.Valid || sni.String == "" {
		// A wildcard certificate cannot be used as a ClientHello SNI. With no
		// explicit SNI the client falls back to the relay address, so verification
		// would fail even though the certificate may be otherwise valid.
		return strings.HasPrefix(strings.TrimSpace(certDomain), "*.")
	}
	return !certMatchesSNI(certDomain, sni.String)
}

func collectMieru(ctx context.Context, db *sqlx.DB, id int64) ([]Node, string, error) {
	var r struct {
		Tag           string         `db:"tag"`
		Alias         string         `db:"alias"`
		Port          int            `db:"port"`
		Protocol      string         `db:"protocol"`
		Username      string         `db:"username"`
		Password      string         `db:"password"`
		MTU           int            `db:"mtu"`
		Multiplexing  string         `db:"multiplexing"`
		HandshakeMode string         `db:"handshake_mode"`
		SrvName       string         `db:"srv_name"`
		SrvHost       sql.NullString `db:"srv_host"`
		SrvEntryIPs   string         `db:"srv_entry_ips"`
		SrvCountry    sql.NullString `db:"srv_country"`
	}
	err := db.GetContext(ctx, &r, `
		SELECT i.tag, i.alias, i.port, i.protocol, i.username, i.password,
		       i.mtu, i.multiplexing, i.handshake_mode,
		       s.name AS srv_name, s.ssh_host AS srv_host, COALESCE(s.entry_ips,'[]') AS srv_entry_ips, s.country_code AS srv_country
		  FROM mieru_inbounds i
		  JOIN servers s ON s.id=i.server_id
		 WHERE i.id=$1`, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Sprintf("mieru inbound %d not found", id), nil
		}
		return nil, "", err
	}
	entries := serversvc.EffectiveEntries(r.SrvHost.String, r.SrvEntryIPs)
	if len(entries) == 0 {
		return nil, fmt.Sprintf("mieru inbound %s has no server host", r.Tag), nil
	}
	transport := r.Protocol
	if transport == "BOTH" {
		transport = "TCP"
	}
	out := make([]Node, 0, len(entries))
	for _, entry := range entries {
		baseName := aliasOrDefault(r.Alias, serverLite{Name: r.SrvName, Host: entry.Host, Country: r.SrvCountry.String}, "mieru")
		out = append(out, Node{
			Name:     appendEntryLabel(baseName, entry.Label),
			Protocol: "mieru",
			Server:   entry.Host,
			Port:     r.Port,
			Country:  r.SrvCountry.String,
			Password: r.Password,
			Extra: map[string]any{
				"username":       r.Username,
				"transport":      transport,
				"multiplexing":   r.Multiplexing,
				"handshake_mode": r.HandshakeMode,
				"mtu":            r.MTU,
			},
		})
	}
	return out, "", nil
}
