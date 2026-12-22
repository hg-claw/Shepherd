package singbox

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/hg-claw/Shepherd/internal/plugins"
)

func TestWGKeypairAndSubnetAllocation(t *testing.T) {
	priv, pub, err := GenerateWGKeypair()
	if err != nil {
		t.Fatalf("GenerateWGKeypair: %v", err)
	}
	derived, err := DeriveWGPublicKey(priv)
	if err != nil {
		t.Fatalf("DeriveWGPublicKey: %v", err)
	}
	if derived != pub {
		t.Fatalf("derived pub mismatch: got %q want %q", derived, pub)
	}
	psk, err := GenerateWGPSK()
	if err != nil {
		t.Fatalf("GenerateWGPSK: %v", err)
	}
	if err := ValidateWGKey(psk); err != nil {
		t.Fatalf("ValidateWGKey(psk): %v", err)
	}

	e1 := `{"address":"10.67.0.1/24"}`
	e2 := `{"address":"10.67.1.1/24"}`
	sub := nextFreeWGSubnet([]Inbound{
		{Protocol: "wireguard", ExtraJSON: &e1},
		{Protocol: "wireguard", ExtraJSON: &e2},
	})
	if sub != "10.67.2.1/24" {
		t.Fatalf("nextFreeWGSubnet = %q, want 10.67.2.1/24", sub)
	}

	ip1, err := nextFreeWGPeerIP("10.67.0.1/24", nil)
	if err != nil || ip1 != "10.67.0.2/32" {
		t.Fatalf("nextFreeWGPeerIP(empty) = %q, %v", ip1, err)
	}
	ip2, err := nextFreeWGPeerIP("10.67.0.1/24", []WGPeer{{ClientIP: "10.67.0.2/32"}})
	if err != nil || ip2 != "10.67.0.3/32" {
		t.Fatalf("nextFreeWGPeerIP(one) = %q, %v", ip2, err)
	}
}

func TestRenderServerConfig_WireGuardEndpoint(t *testing.T) {
	srvPriv, srvPub, _ := GenerateWGKeypair()
	_, p1Pub, _ := GenerateWGKeypair()
	_, p2Pub, _ := GenerateWGKeypair()
	psk, _ := GenerateWGPSK()
	extraBytes, _ := json.Marshal(WGExtra{
		ServerPrivateKey: srvPriv,
		ServerPublicKey:  srvPub,
		Address:          "10.67.5.1/24",
		MTU:              1408,
	})
	extraStr := string(extraBytes)

	raw, err := RenderServerConfig([]InboundView{{
		Inbound: Inbound{
			ID:        1,
			ServerID:  1,
			Tag:       "landing-wg01",
			Port:      51820,
			Role:      "landing",
			Protocol:  "wireguard",
			ExtraJSON: &extraStr,
		},
		WGPeers: []WGPeer{
			{ID: 1, Name: "iPhone", ClientPublicKey: p1Pub, PresharedKey: psk, ClientIP: "10.67.5.2/32"},
			{ID: 2, Name: "MacBook", ClientPublicKey: p2Pub, ClientIP: "10.67.5.3/32", Reserved: "1,2,3"},
		},
	}}, nil)
	if err != nil {
		t.Fatalf("RenderServerConfig: %v", err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	inbs, _ := cfg["inbounds"].([]any)
	if len(inbs) != 0 {
		t.Fatalf("expected 0 inbounds for WG-only server, got %d", len(inbs))
	}
	eps, ok := cfg["endpoints"].([]any)
	if !ok || len(eps) != 1 {
		t.Fatalf("expected 1 endpoint, got %#v", cfg["endpoints"])
	}
	ep := eps[0].(map[string]any)
	if ep["type"] != "wireguard" || ep["tag"] != "landing-wg01" || ep["system"] != false {
		t.Fatalf("unexpected endpoint header: %#v", ep)
	}
	if int(ep["listen_port"].(float64)) != 51820 || int(ep["mtu"].(float64)) != 1408 {
		t.Fatalf("unexpected port/mtu: %#v", ep)
	}
	if ep["private_key"] != srvPriv {
		t.Fatalf("private_key mismatch")
	}
	peers := ep["peers"].([]any)
	if len(peers) != 2 {
		t.Fatalf("want 2 peers, got %d", len(peers))
	}
	pm0 := peers[0].(map[string]any)
	if pm0["public_key"] != p1Pub || pm0["pre_shared_key"] != psk {
		t.Fatalf("peer 0 mismatch: %#v", pm0)
	}
	pm1 := peers[1].(map[string]any)
	res := pm1["reserved"].([]any)
	if len(res) != 3 || int(res[0].(float64)) != 1 || int(res[2].(float64)) != 3 {
		t.Fatalf("peer 1 reserved mismatch: %#v", pm1)
	}
}

func TestWGInboundAndPeersRoutes(t *testing.T) {
	origDeploy := asyncDeploy
	asyncDeploy = func(plugins.Deps, int64) {}
	t.Cleanup(func() { asyncDeploy = origDeploy })

	d := newSingboxTestDB(t)
	runSingboxMigrations(t, d)
	seedSingboxServers(t, d, 1, 2)

	// Server 1 has sing-box 1.12.0 (meets 1.11+); server 2 has 1.10.0 (too old).
	now := time.Now().UTC()
	d.MustExec(`INSERT OR IGNORE INTO plugins(id, enabled, config_json, created_at)
		VALUES ('singbox', 1, '{}', ?)`, now)
	d.MustExec(`INSERT INTO plugin_hosts(plugin_id, server_id, config_json, status, deployed_version, updated_at)
		VALUES ('singbox', 1, '{}', 'running', 'v1.12.0', ?), ('singbox', 2, '{}', 'running', 'v1.10.0', ?)`, now, now)

	mux := http.NewServeMux()
	deps := plugins.Deps{DB: d}
	registerRoutes(mux, deps)

	req := func(method, path string, body any) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		r := httptest.NewRequest(method, path, &buf)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}

	// 1. Version gate rejects WG on server 2 (v1.10.0).
	if w := req("POST", "/inbounds", map[string]any{
		"server_id": 2, "port": 51820, "role": "landing", "protocol": "wireguard",
	}); w.Code != 409 {
		t.Fatalf("expected 409 on v1.10.0, got %d: %s", w.Code, w.Body.String())
	}

	// 2. Create WG landing on server 1 — auto-generates keys, subnet, and default peer.
	w := req("POST", "/inbounds", map[string]any{
		"server_id": 1, "port": 51820, "role": "landing", "protocol": "wireguard", "alias": "HK WG",
	})
	if w.Code != 201 {
		t.Fatalf("create WG landing: %d %s", w.Code, w.Body.String())
	}
	var created map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &created)
	inboundID := int64(created["id"].(float64))
	if int(created["wg_peer_count"].(float64)) != 1 {
		t.Fatalf("expected wg_peer_count=1, got %#v", created["wg_peer_count"])
	}
	extraStr, _ := created["extra_json"].(string)
	if !strings.Contains(extraStr, `"[REDACTED]"`) {
		t.Fatalf("server_private_key must be redacted in API response: %s", extraStr)
	}

	// 3. Proxy relay to WG landing must be rejected; forward relay must succeed (even on v1.10.0!).
	if w := req("POST", "/inbounds", map[string]any{
		"server_id": 2, "port": 51821, "role": "relay", "relay_mode": "proxy",
		"protocol": "vless-reality", "upstream_inbound_id": inboundID,
	}); w.Code != 409 {
		t.Fatalf("expected 409 for proxy relay to WG landing, got %d: %s", w.Code, w.Body.String())
	}
	if w := req("POST", "/inbounds", map[string]any{
		"server_id": 2, "port": 51821, "role": "relay", "relay_mode": "forward",
		"protocol": "wireguard", "upstream_inbound_id": inboundID,
	}); w.Code != 201 {
		t.Fatalf("expected 201 for forward relay to WG landing, got %d: %s", w.Code, w.Body.String())
	}

	// 4. Add two device peers: iPhone (with PSK) and MacBook (with reserved).
	w = req("POST", "/inbounds/"+strconv.FormatInt(inboundID, 10)+"/peers", map[string]any{
		"name": "iPhone", "generate_psk": true,
	})
	if w.Code != 201 {
		t.Fatalf("add iPhone peer: %d %s", w.Code, w.Body.String())
	}
	var iphone WGPeer
	_ = json.Unmarshal(w.Body.Bytes(), &iphone)
	if iphone.ClientIP != "10.67.0.3/32" || iphone.PresharedKey == "" {
		t.Fatalf("unexpected iPhone peer: %+v", iphone)
	}

	// Duplicate IP rejected with 409.
	if w := req("POST", "/inbounds/"+strconv.FormatInt(inboundID, 10)+"/peers", map[string]any{
		"name": "Dup", "client_ip": "10.67.0.3/32",
	}); w.Code != 409 {
		t.Fatalf("expected 409 on duplicate client_ip, got %d: %s", w.Code, w.Body.String())
	}

	// 5. Rotate keys on iPhone peer.
	oldPub := iphone.ClientPublicKey
	w = req("PATCH", "/inbounds/"+strconv.FormatInt(inboundID, 10)+"/peers/"+strconv.FormatInt(iphone.ID, 10), map[string]any{
		"name": "iPhone 16", "rotate_keys": true,
	})
	if w.Code != 200 {
		t.Fatalf("patch peer: %d %s", w.Code, w.Body.String())
	}
	var rotated WGPeer
	_ = json.Unmarshal(w.Body.Bytes(), &rotated)
	if rotated.Name != "iPhone 16" || rotated.ClientPublicKey == oldPub {
		t.Fatalf("expected rotated key and updated name: %+v", rotated)
	}

	// 6. Patching inbound extra without server_private_key preserves stored private key.
	origRow, _ := (&InboundStore{DB: d}).GetByID(context.Background(), inboundID)
	origWG, _ := parseWGExtra(origRow.ExtraJSON)
	w = req("PATCH", "/inbounds/"+strconv.FormatInt(inboundID, 10), map[string]any{
		"extra": `{"address":"10.67.0.1/24","mtu":1400}`,
	})
	if w.Code != 200 {
		t.Fatalf("patch WG inbound: %d %s", w.Code, w.Body.String())
	}
	afterRow, _ := (&InboundStore{DB: d}).GetByID(context.Background(), inboundID)
	afterWG, _ := parseWGExtra(afterRow.ExtraJSON)
	if afterWG.ServerPrivateKey != origWG.ServerPrivateKey || afterWG.MTU != 1400 {
		t.Fatalf("patch corrupted WG extra: %+v", afterWG)
	}

	// 7. Delete peer.
	if w := req("DELETE", "/inbounds/"+strconv.FormatInt(inboundID, 10)+"/peers/"+strconv.FormatInt(iphone.ID, 10), nil); w.Code != 204 {
		t.Fatalf("delete peer: %d %s", w.Code, w.Body.String())
	}
	peers, _ := (&WGPeerStore{DB: d}).ListByInbound(context.Background(), inboundID)
	if len(peers) != 1 {
		t.Fatalf("expected 1 remaining peer, got %d", len(peers))
	}
}
