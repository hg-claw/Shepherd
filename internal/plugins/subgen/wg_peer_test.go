package subgen

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	shepdb "github.com/hg-claw/Shepherd/internal/db"
	"github.com/hg-claw/Shepherd/internal/plugins"
	"github.com/hg-claw/Shepherd/internal/plugins/singbox"
)

func TestSubgen_WireGuardPeerSelectionAndForwardRelay(t *testing.T) {
	dsn := "file:" + filepath.Join(t.TempDir(), "subgen_wg.db") + "?_fk=1"
	db, err := shepdb.Open(context.Background(), shepdb.Config{Driver: shepdb.DriverSQLite, DSN: dsn})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := shepdb.Migrate(db, shepdb.DriverSQLite); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := plugins.RunPluginMigrations(ctx, db, "singbox", singbox.Migrations(shepdb.DriverSQLite)); err != nil {
		t.Fatal(err)
	}
	if err := plugins.RunPluginMigrations(ctx, db, "subgen", loadMigrations(shepdb.DriverSQLite)); err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	// Server 1: HK landing; Server 2: dual-entry forward relay.
	db.MustExec(`INSERT INTO servers(id, name, ssh_host, entry_ips, country_code, ssh_user, ssh_port, created_at)
		VALUES
		(1, 'hk-1', '198.51.100.10', '[]', 'HK', 'root', 22, ?),
		(2, 'cn-relay', '203.0.113.1', '[{"host":"203.0.113.10","label":"电信","enabled":true},{"host":"203.0.113.20","label":"联通","enabled":true}]', 'CN', 'root', 22, ?)`, now, now)

	srvPriv, srvPub, _ := singbox.GenerateWGKeypair()
	p1Priv, p1Pub, _ := singbox.GenerateWGKeypair()
	p2Priv, p2Pub, _ := singbox.GenerateWGKeypair()
	psk, _ := singbox.GenerateWGPSK()
	wgExtra, _ := json.Marshal(singbox.WGExtra{
		ServerPrivateKey: srvPriv,
		ServerPublicKey:  srvPub,
		Address:          "10.67.0.1/24",
		MTU:              1408,
	})
	extraStr := string(wgExtra)

	sbStore := &singbox.InboundStore{DB: db}
	wgLandingID, err := sbStore.Insert(ctx, singbox.Inbound{
		ServerID: 1, Tag: "landing-wg1", Alias: "HK WG", Port: 51820,
		Role: "landing", Protocol: "wireguard", ExtraJSON: &extraStr,
	})
	if err != nil {
		t.Fatalf("insert WG landing: %v", err)
	}
	fwdRelayID, err := sbStore.Insert(ctx, singbox.Inbound{
		ServerID: 2, Tag: "relay-wg1", Alias: "专线 WG", Port: 51821,
		Role: "relay", RelayMode: "forward", Protocol: "wireguard", UpstreamInboundID: &wgLandingID,
	})
	if err != nil {
		t.Fatalf("insert WG forward relay: %v", err)
	}

	peerStore := &singbox.WGPeerStore{DB: db}
	peer1ID, err := peerStore.Insert(ctx, singbox.WGPeer{
		InboundID: wgLandingID, Name: "iPhone", ClientPrivateKey: p1Priv, ClientPublicKey: p1Pub,
		PresharedKey: psk, ClientIP: "10.67.0.2/32",
	})
	if err != nil {
		t.Fatalf("insert peer1: %v", err)
	}
	peer2ID, err := peerStore.Insert(ctx, singbox.WGPeer{
		InboundID: wgLandingID, Name: "MacBook", ClientPrivateKey: p2Priv, ClientPublicKey: p2Pub,
		ClientIP: "10.67.0.3/32", Reserved: "1,2,3",
	})
	if err != nil {
		t.Fatalf("insert peer2: %v", err)
	}

	st := &Store{DB: db}
	tplID, err := st.CreateTemplate(ctx, "test", false, `{"dns_mode":"private"}`)
	if err != nil {
		t.Fatal(err)
	}
	subPhone, err := st.CreateSubscription(ctx, "my-iphone", tplID)
	if err != nil {
		t.Fatal(err)
	}
	subMac, err := st.CreateSubscription(ctx, "my-macbook", tplID)
	if err != nil {
		t.Fatal(err)
	}

	// Phone binds direct HK WG landing with peer1; Mac binds dual-entry forward relay with peer2.
	if err := st.SetInbounds(ctx, subPhone.ID, []Selection{{Source: "singbox", InboundID: wgLandingID, PeerID: peer1ID}}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetInbounds(ctx, subMac.ID, []Selection{{Source: "singbox", InboundID: fwdRelayID, PeerID: peer2ID}}); err != nil {
		t.Fatal(err)
	}

	// Peer usage query reports exact per-peer subscription ownership.
	usages, err := st.WGPeerUsages(ctx)
	if err != nil || len(usages) != 2 {
		t.Fatalf("WGPeerUsages = %+v, %v", usages, err)
	}

	svc := &Service{Store: st, PublicURL: "https://sub.example"}

	// 1. Phone Clash & Surge configs carry ONLY peer1 credentials & MTU 1408.
	clashPhone, _, err := svc.Generate(ctx, subPhone.Token, "clash")
	if err != nil {
		t.Fatalf("Generate(phone, clash): %v", err)
	}
	for _, want := range []string{
		"type: wireguard", "server: 198.51.100.10", "port: 51820",
		"private-key: " + p1Priv, "public-key: " + srvPub,
		"pre-shared-key: " + psk, "ip: 10.67.0.2/32", "mtu: 1408",
	} {
		if !strings.Contains(clashPhone, want) {
			t.Fatalf("phone clash missing %q:\n%s", want, clashPhone)
		}
	}
	if strings.Contains(clashPhone, p2Priv) {
		t.Fatalf("phone clash leaked peer2 private key")
	}

	surgePhone, _, err := svc.Generate(ctx, subPhone.Token, "surge")
	if err != nil {
		t.Fatalf("Generate(phone, surge): %v", err)
	}
	for _, want := range []string{
		"HK WG = wireguard, section-name=wg0",
		"self-ip = 10.67.0.2",
		"mtu = 1408",
		"endpoint = 198.51.100.10:51820",
	} {
		if !strings.Contains(surgePhone, want) {
			t.Fatalf("phone surge missing %q:\n%s", want, surgePhone)
		}
	}

	// 2. Mac forward relay expands to 2 dual-entry nodes using relay port 51821 and peer2 keys.
	clashMac, _, err := svc.Generate(ctx, subMac.Token, "clash")
	if err != nil {
		t.Fatalf("Generate(mac, clash): %v", err)
	}
	for _, want := range []string{
		"专线 WG - 电信", "203.0.113.10",
		"专线 WG - 联通", "203.0.113.20",
		"port: 51821", "private-key: " + p2Priv, "ip: 10.67.0.3/32",
	} {
		if !strings.Contains(clashMac, want) {
			t.Fatalf("mac clash missing %q:\n%s", want, clashMac)
		}
	}
	if strings.Contains(clashMac, p1Priv) {
		t.Fatalf("mac clash leaked peer1 private key")
	}

	// 3. Shadowrocket strips /32 from ip and renders reserved as slash-separated.
	srMac, _, err := svc.Generate(ctx, subMac.Token, "shadowrocket")
	if err != nil {
		t.Fatalf("Generate(mac, shadowrocket): %v", err)
	}
	if !strings.Contains(srMac, "ip=10.67.0.3, udp=1, mtu=1408, reserved=1/2/3") {
		t.Fatalf("mac shadowrocket missing expected WG line:\n%s", srMac)
	}
}

func TestParseShareLinks_WireGuardUserinfoAndDualStack(t *testing.T) {
	link := "wireguard://PRIV+KEY=@engage.cloudflareclient.com:2408?publickey=PUB+KEY=&address=172.16.0.2/32,2606:4700::2/128&mtu=1280&reserved=10,20,30#WARP"
	nodes, warns := ParseShareLinks(link)
	if len(warns) != 0 || len(nodes) != 1 {
		t.Fatalf("nodes=%d warns=%v", len(nodes), warns)
	}
	n := nodes[0]
	if n.Extra["private_key"] != "PRIV+KEY=" || n.Extra["public_key"] != "PUB+KEY=" {
		t.Fatalf("keys = %+v", n.Extra)
	}
	if n.Extra["ip"] != "172.16.0.2/32" || n.Extra["ipv6"] != "2606:4700::2/128" || n.Extra["mtu"] != 1280 {
		t.Fatalf("extra = %+v", n.Extra)
	}
}
