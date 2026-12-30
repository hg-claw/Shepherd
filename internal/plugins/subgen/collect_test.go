package subgen

import (
	"context"
	"testing"
)

func TestCollectNodes_MapsAndSkipsMissingHost(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	// xray_inbounds table — minimal columns collect.go selects
	d.MustExec(`CREATE TABLE xray_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, protocol TEXT,
		uuid TEXT, sni TEXT, public_key TEXT, short_id TEXT, ws_path TEXT, ss_method TEXT, ss_password TEXT)`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (1,'tokyo','1.2.3.4','JP')`)
	d.MustExec(`INSERT INTO servers(id,name,country_code) VALUES (2,'nohost','US')`) // ssh_host NULL
	d.MustExec(`INSERT INTO xray_inbounds(id,server_id,tag,port,role,protocol,uuid,sni,public_key,short_id)
	            VALUES (10,1,'r',443,'landing','vless-reality','u','sni','PBK','aa')`)
	d.MustExec(`INSERT INTO xray_inbounds(id,server_id,tag,port,role,protocol,uuid)
	            VALUES (11,2,'r',443,'landing','vless-reality','u')`)

	nodes, warns, err := CollectNodes(ctx, d, []Selection{
		{Source: "xray", InboundID: 10},
		{Source: "xray", InboundID: 11},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(nodes) != 1 || nodes[0].Server != "1.2.3.4" {
		t.Fatalf("nodes = %+v", nodes)
	}
	if len(warns) != 1 {
		t.Fatalf("expected 1 skip warning, got %v", warns)
	}
}

func TestCollectNodes_Singbox(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	d.MustExec(`CREATE TABLE singbox_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, relay_mode TEXT, protocol TEXT,
		uuid TEXT, flow TEXT, password TEXT, sni TEXT, reality_public_key TEXT, reality_short_id TEXT,
		transport_path TEXT, transport_host TEXT, ss_method TEXT, extra_json TEXT, upstream_inbound_id INTEGER, cert_id INTEGER,
		ssh_forward_enabled INTEGER DEFAULT 0, ssh_host TEXT DEFAULT '', ssh_port INTEGER DEFAULT 22,
		ssh_username TEXT DEFAULT '', ssh_private_key TEXT DEFAULT '', ssh_use_localhost INTEGER DEFAULT 0)`)
	d.MustExec(`CREATE TABLE singbox_certificates (id INTEGER PRIMARY KEY, domain TEXT)`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (1,'hk','9.9.9.9','HK')`)
	d.MustExec(`INSERT INTO singbox_inbounds(
		id,server_id,tag,port,role,relay_mode,protocol,password,sni,extra_json,
		ssh_forward_enabled,ssh_host,ssh_port,ssh_username,ssh_private_key,ssh_use_localhost)
		VALUES (20,1,'h',443,'landing','proxy','hysteria2','pw','h.example.com','{"up_mbps":100}',
		1,'10.0.0.8',2222,'root','edge-key',1)`)
	nodes, warns, err := CollectNodes(ctx, d, []Selection{{Source: "singbox", InboundID: 20}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(nodes) != 1 || nodes[0].Protocol != "hysteria2" || nodes[0].Server != "9.9.9.9" {
		t.Fatalf("nodes=%+v warns=%v", nodes, warns)
	}
	if nodes[0].SSH == nil || nodes[0].SSH.Host != "10.0.0.8" || nodes[0].SSH.Port != 2222 || !nodes[0].SSH.UseLocalhost {
		t.Fatalf("SSH forwarding not collected: %+v", nodes[0].SSH)
	}
}

func TestCollectNodes_SkipsForwardRelay(t *testing.T) {
	// forward relay with missing upstream is skipped
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	d.MustExec(`CREATE TABLE singbox_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, relay_mode TEXT, protocol TEXT,
		uuid TEXT, flow TEXT, password TEXT, sni TEXT, reality_public_key TEXT, reality_short_id TEXT,
		transport_path TEXT, transport_host TEXT, ss_method TEXT, extra_json TEXT, upstream_inbound_id INTEGER, cert_id INTEGER,
		ssh_forward_enabled INTEGER DEFAULT 0, ssh_host TEXT DEFAULT '', ssh_port INTEGER DEFAULT 22,
		ssh_username TEXT DEFAULT '', ssh_private_key TEXT DEFAULT '', ssh_use_localhost INTEGER DEFAULT 0)`)
	d.MustExec(`CREATE TABLE singbox_certificates (id INTEGER PRIMARY KEY, domain TEXT)`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (1,'hk','9.9.9.9','HK')`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol)
	            VALUES (30,1,'fwd',443,'relay','forward','hysteria2')`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol)
	            VALUES (31,1,'direct-http',8080,'relay','forward','direct')`)
	nodes, warns, err := CollectNodes(ctx, d, []Selection{
		{Source: "singbox", InboundID: 30},
		{Source: "singbox", InboundID: 31},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(nodes) != 0 {
		t.Fatalf("expected 0 nodes for forward/direct relays, got %+v", nodes)
	}
	if len(warns) != 2 {
		t.Fatalf("expected 2 skip warnings, got %v", warns)
	}
}

func TestCollectNodes_ForwardRelayUsesLandingCreds(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	d.MustExec(`CREATE TABLE singbox_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, relay_mode TEXT, protocol TEXT,
		uuid TEXT, flow TEXT, password TEXT, sni TEXT, reality_public_key TEXT, reality_short_id TEXT,
		transport_path TEXT, transport_host TEXT, ss_method TEXT, extra_json TEXT, upstream_inbound_id INTEGER, cert_id INTEGER,
		ssh_forward_enabled INTEGER DEFAULT 0, ssh_host TEXT DEFAULT '', ssh_port INTEGER DEFAULT 22,
		ssh_username TEXT DEFAULT '', ssh_private_key TEXT DEFAULT '', ssh_use_localhost INTEGER DEFAULT 0)`)
	d.MustExec(`CREATE TABLE singbox_certificates (id INTEGER PRIMARY KEY, domain TEXT)`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (1,'jp','1.1.1.1','JP')`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (2,'hk','2.2.2.2','HK')`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol,uuid,sni,reality_public_key,reality_short_id)
	            VALUES (40,1,'land',8443,'landing','proxy','vless-reality','LU','landing.example.com','LPBK','ab')`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol,upstream_inbound_id)
	            VALUES (41,2,'rly',443,'relay','forward','vless-reality',40)`)

	nodes, warns, err := CollectNodes(ctx, d, []Selection{{Source: "singbox", InboundID: 41}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warns: %v", warns)
	}
	if len(nodes) != 1 {
		t.Fatalf("expected 1 node, got %+v", nodes)
	}
	n := nodes[0]
	if n.Server != "2.2.2.2" || n.Port != 443 {
		t.Errorf("relay endpoint: got %s:%d", n.Server, n.Port)
	}
	if n.Protocol != "vless" || n.UUID != "LU" || n.SNI != "landing.example.com" || n.RealityPublicKey != "LPBK" || n.RealityShortID != "ab" {
		t.Errorf("relay should use landing creds: %+v", n)
	}
}

func TestCollectNodes_UsesAlias(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	d.MustExec(`CREATE TABLE xray_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, protocol TEXT,
		uuid TEXT, sni TEXT, public_key TEXT, short_id TEXT, ws_path TEXT, ss_method TEXT, ss_password TEXT)`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (1,'Tokyo','1.2.3.4','US')`)
	d.MustExec(`INSERT INTO xray_inbounds(id,server_id,tag,alias,port,role,protocol,uuid,sni,public_key,short_id)
	            VALUES (10,1,'r','🇭🇰 HK Custom',443,'landing','vless-reality','u','sni','PBK','aa')`)

	nodes, warns, err := CollectNodes(ctx, d, []Selection{{Source: "xray", InboundID: 10}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warns: %v", warns)
	}
	if len(nodes) != 1 {
		t.Fatalf("expected 1 node, got %d: %+v", len(nodes), nodes)
	}
	if nodes[0].Name != "🇭🇰 HK Custom" {
		t.Fatalf("expected Name %q, got %q", "🇭🇰 HK Custom", nodes[0].Name)
	}
}

func TestCollectNodes_UnknownSource(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	nodes, warns, err := CollectNodes(ctx, s.DB, []Selection{
		{Source: "bogus", InboundID: 99},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(nodes) != 0 {
		t.Fatalf("expected 0 nodes, got %v", nodes)
	}
	if len(warns) != 1 {
		t.Fatalf("expected 1 warning, got %v", warns)
	}
}

func TestCollectNodes_SingboxCertSNIInsecure(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	d.MustExec(`CREATE TABLE singbox_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, relay_mode TEXT, protocol TEXT,
		uuid TEXT, flow TEXT, password TEXT, sni TEXT, reality_public_key TEXT, reality_short_id TEXT,
		transport_path TEXT, transport_host TEXT, ss_method TEXT, extra_json TEXT, upstream_inbound_id INTEGER, cert_id INTEGER,
		ssh_forward_enabled INTEGER DEFAULT 0, ssh_host TEXT DEFAULT '', ssh_port INTEGER DEFAULT 22,
		ssh_username TEXT DEFAULT '', ssh_private_key TEXT DEFAULT '', ssh_use_localhost INTEGER DEFAULT 0)`)
	d.MustExec(`CREATE TABLE singbox_certificates (id INTEGER PRIMARY KEY, domain TEXT)`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (1,'s','1.1.1.1','JP')`)
	d.MustExec(`INSERT INTO singbox_certificates(id,domain) VALUES (1,'vpn.example.com'),(2,'*.example.com')`)

	cases := []struct {
		id           int
		protocol     string
		sni          string
		certID       interface{} // nil → no cert
		wantInsecure bool
	}{
		{10, "anytls", "vpn.example.com", 1, false},
		{11, "anytls", "www.bing.com", 1, true},
		{12, "anytls", "a.example.com", 2, false},
		{13, "anytls", "", 1, false},
		// A TLS node with no managed cert cannot prove that the endpoint's
		// certificate covers its SNI; generated clients must opt out.
		{14, "anytls", "vpn.example.com", nil, true},
		{15, "shadowsocks-2022", "www.bing.com", 1, false},
	}
	for _, c := range cases {
		d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol,sni,password,cert_id)
		            VALUES (?,1,'t',443,'landing','proxy',?,?, 'pw',?)`, c.id, c.protocol, c.sni, c.certID)
	}
	for _, c := range cases {
		nodes, warns, err := CollectNodes(ctx, d, []Selection{{Source: "singbox", InboundID: int64(c.id)}})
		if err != nil {
			t.Fatalf("id %d: %v", c.id, err)
		}
		if len(warns) != 0 || len(nodes) != 1 {
			t.Fatalf("id %d: nodes=%+v warns=%v", c.id, nodes, warns)
		}
		if nodes[0].Insecure != c.wantInsecure {
			t.Errorf("id %d (proto=%s sni=%q certID=%v): Insecure=%v want %v", c.id, c.protocol, c.sni, c.certID, nodes[0].Insecure, c.wantInsecure)
		}
		if c.id == 13 && nodes[0].SNI != "vpn.example.com" {
			t.Errorf("id %d: SNI=%q want certificate domain fallback", c.id, nodes[0].SNI)
		}
	}
}

func TestCollectNodes_ForwardRelayCertSNIInsecure(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	d.MustExec(`CREATE TABLE singbox_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, relay_mode TEXT, protocol TEXT,
		uuid TEXT, flow TEXT, password TEXT, sni TEXT, reality_public_key TEXT, reality_short_id TEXT,
		transport_path TEXT, transport_host TEXT, ss_method TEXT, extra_json TEXT, upstream_inbound_id INTEGER, cert_id INTEGER,
		ssh_forward_enabled INTEGER DEFAULT 0, ssh_host TEXT DEFAULT '', ssh_port INTEGER DEFAULT 22,
		ssh_username TEXT DEFAULT '', ssh_private_key TEXT DEFAULT '', ssh_use_localhost INTEGER DEFAULT 0)`)
	d.MustExec(`CREATE TABLE singbox_certificates (id INTEGER PRIMARY KEY, domain TEXT)`)
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,country_code) VALUES (1,'jp','1.1.1.1','JP'),(2,'hk','2.2.2.2','HK')`)
	d.MustExec(`INSERT INTO singbox_certificates(id,domain) VALUES (1,'vpn.example.com')`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol,sni,password,cert_id)
	            VALUES (40,1,'landX',8443,'landing','proxy','anytls','www.bing.com','pw',1)`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol,sni,password,cert_id)
	            VALUES (42,1,'landOK',8443,'landing','proxy','anytls','vpn.example.com','pw',1)`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol,upstream_inbound_id)
	            VALUES (41,2,'rlyX',443,'relay','forward','anytls',40)`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,port,role,relay_mode,protocol,upstream_inbound_id)
	            VALUES (43,2,'rlyOK',443,'relay','forward','anytls',42)`)

	get := func(id int64) Node {
		nodes, warns, err := CollectNodes(ctx, d, []Selection{{Source: "singbox", InboundID: id}})
		if err != nil || len(warns) != 0 || len(nodes) != 1 {
			t.Fatalf("id %d: nodes=%+v warns=%v err=%v", id, nodes, warns, err)
		}
		return nodes[0]
	}
	if n := get(41); !n.Insecure || n.Server != "2.2.2.2" {
		t.Errorf("relay over mismatched landing: %+v", n)
	}
	if n := get(43); n.Insecure {
		t.Errorf("relay over matched landing should be secure: %+v", n)
	}
}

func TestCollectNodes_MultiEntryIPsOverrideSSHHost(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	d := s.DB
	d.MustExec(`CREATE TABLE xray_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, protocol TEXT,
		uuid TEXT, sni TEXT, public_key TEXT, short_id TEXT, ws_path TEXT, ss_method TEXT, ss_password TEXT)`)
	d.MustExec(`CREATE TABLE singbox_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, role TEXT, relay_mode TEXT, protocol TEXT,
		uuid TEXT, flow TEXT, password TEXT, sni TEXT, reality_public_key TEXT, reality_short_id TEXT,
		transport_path TEXT, transport_host TEXT, ss_method TEXT, extra_json TEXT, upstream_inbound_id INTEGER, cert_id INTEGER,
		ssh_forward_enabled INTEGER DEFAULT 0, ssh_host TEXT DEFAULT '', ssh_port INTEGER DEFAULT 22,
		ssh_username TEXT DEFAULT '', ssh_private_key TEXT DEFAULT '', ssh_use_localhost INTEGER DEFAULT 0)`)
	d.MustExec(`CREATE TABLE singbox_certificates (id INTEGER PRIMARY KEY, domain TEXT)`)
	d.MustExec(`CREATE TABLE mieru_inbounds (
		id INTEGER PRIMARY KEY, server_id INTEGER, tag TEXT, alias TEXT, port INTEGER, protocol TEXT,
		username TEXT, password TEXT, mtu INTEGER, multiplexing TEXT, handshake_mode TEXT)`)

	entryJSON := `[{"host":"1.1.1.1","label":"电信","enabled":true},{"host":"2.2.2.2","label":"联通","enabled":true},{"host":"3.3.3.3","label":"停用","enabled":false}]`
	d.MustExec(`INSERT INTO servers(id,name,ssh_host,entry_ips,country_code) VALUES (1,'hk-iepl','9.9.9.9',?,'HK')`, entryJSON)
	d.MustExec(`INSERT INTO xray_inbounds(id,server_id,tag,alias,port,role,protocol,uuid,sni,public_key,short_id)
	            VALUES (10,1,'xr','香港专线',443,'landing','vless-reality','u','sni','PBK','aa')`)
	d.MustExec(`INSERT INTO singbox_inbounds(id,server_id,tag,alias,port,role,relay_mode,protocol,password,sni)
	            VALUES (20,1,'sb','',8443,'landing','proxy','hysteria2','pw','h.example.com')`)
	d.MustExec(`INSERT INTO mieru_inbounds(id,server_id,tag,alias,port,protocol,username,password,mtu,multiplexing,handshake_mode)
	            VALUES (30,1,'mi','Mieru专线',9000,'TCP','u','p',1400,'MULTIPLEXING_LOW','HANDSHAKE_NO_WAIT')`)

	nodes, warns, err := CollectNodes(ctx, d, []Selection{
		{Source: "xray", InboundID: 10},
		{Source: "singbox", InboundID: 20},
		{Source: "mieru", InboundID: 30},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(warns) != 0 {
		t.Fatalf("unexpected warns: %v", warns)
	}
	if len(nodes) != 6 {
		t.Fatalf("expected 6 expanded nodes (2 entries × 3 inbounds), got %d: %+v", len(nodes), nodes)
	}
	// Verify full override (9.9.9.9 is NOT emitted; 3.3.3.3 disabled is NOT emitted).
	wantServers := []string{"1.1.1.1", "2.2.2.2", "1.1.1.1", "2.2.2.2", "1.1.1.1", "2.2.2.2"}
	for i, w := range wantServers {
		if nodes[i].Server != w {
			t.Errorf("nodes[%d].Server = %q, want %q", i, nodes[i].Server, w)
		}
	}
	if nodes[0].Name != "香港专线 - 电信" || nodes[1].Name != "香港专线 - 联通" {
		t.Errorf("xray names = %q, %q", nodes[0].Name, nodes[1].Name)
	}
	if nodes[4].Name != "Mieru专线 - 电信" || nodes[5].Name != "Mieru专线 - 联通" {
		t.Errorf("mieru names = %q, %q", nodes[4].Name, nodes[5].Name)
	}
}
