package singbox

import (
	"encoding/json"
	"testing"
)

func TestParseCustomLandingURL(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want customLanding
	}{
		{"anytls", "anytls://secret@example.com:443?sni=edge.example.com&insecure=1", customLanding{Scheme: "anytls", Server: "example.com", Port: 443, Username: "secret", Password: "secret", SNI: "edge.example.com", Insecure: true}},
		{"http", "http://user:pass@example.com:8080", customLanding{Scheme: "http", Server: "example.com", Port: 8080, Username: "user", Password: "pass", SNI: "example.com"}},
		{"socks", "socks5://user:pass@example.com:1080", customLanding{Scheme: "socks5", Server: "example.com", Port: 1080, Username: "user", Password: "pass", SNI: "example.com"}},
		{"tuic", "tuic://22222222-2222-2222-2222-222222222222:hexpass@tuic.example.com:8443?sni=edge.example.com", customLanding{Scheme: "tuic", Server: "tuic.example.com", Port: 8443, Username: "22222222-2222-2222-2222-222222222222", Password: "hexpass", SNI: "edge.example.com", Insecure: true}},
		{"tuic-insecure-off", "tuic://u:p@example.com:443?sni=s.example.com&insecure=0", customLanding{Scheme: "tuic", Server: "example.com", Port: 443, Username: "u", Password: "p", SNI: "s.example.com", Insecure: false}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := parseCustomLandingURL(tt.raw)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Fatalf("got %#v, want %#v", got, tt.want)
			}
		})
	}
}

func TestParseCustomLandingURLRejectsInvalid(t *testing.T) {
	for _, raw := range []string{
		"vless://uuid@example.com:443",
		"http://example.com",
		"anytls://example.com:443",
		"socks5://example.com:0",
		"tuic://uuid-only@example.com:443",
		"tuic://example.com:443",
		"tuic://u:p@example.com:443?congestion_control=vegas",
	} {
		if _, err := parseCustomLandingURL(raw); err == nil {
			t.Errorf("parseCustomLandingURL(%q) unexpectedly succeeded", raw)
		}
	}
}

func TestRenderCustomRelayOutbound(t *testing.T) {
	in := InboundView{Inbound: Inbound{Tag: "relay-custom", CustomUpstreamURL: "anytls://secret@example.com:443?sni=edge.example.com&insecure=true"}}
	ob, err := renderCustomRelayOutbound(in)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(ob)
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got["type"] != "anytls" || got["tag"] != "to-custom-relay-custom" || got["server"] != "example.com" {
		t.Fatalf("unexpected outbound: %s", b)
	}
	tls, ok := got["tls"].(map[string]any)
	if !ok || tls["server_name"] != "edge.example.com" || tls["insecure"] != true {
		t.Fatalf("unexpected tls block: %s", b)
	}
}

func TestRenderCustomRelayOutboundTUIC(t *testing.T) {
	in := InboundView{Inbound: Inbound{
		Tag:               "relay-tuic",
		CustomUpstreamURL: "tuic://22222222-2222-2222-2222-222222222222:hexpass@tuic.example.com:8443?sni=edge.example.com",
	}}
	ob, err := renderCustomRelayOutbound(in)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(ob)
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got["type"] != "tuic" || got["tag"] != "to-custom-relay-tuic" || got["server"] != "tuic.example.com" {
		t.Fatalf("unexpected outbound: %s", b)
	}
	if got["server_port"] != float64(8443) || got["uuid"] != "22222222-2222-2222-2222-222222222222" || got["password"] != "hexpass" {
		t.Fatalf("unexpected credentials: %s", b)
	}
	if got["congestion_control"] != "cubic" || got["udp_relay_mode"] != "native" || got["zero_rtt_handshake"] != false {
		t.Fatalf("unexpected NoBrand TUIC contract fields: %s", b)
	}
	tls, ok := got["tls"].(map[string]any)
	if !ok {
		t.Fatalf("missing tls block: %s", b)
	}
	if tls["enabled"] != true || tls["server_name"] != "edge.example.com" || tls["insecure"] != true {
		t.Fatalf("unexpected tls block: %s", b)
	}
	alpn, _ := tls["alpn"].([]any)
	if len(alpn) != 1 || alpn[0] != "h3" {
		t.Fatalf("unexpected alpn: %s", b)
	}
}

func TestRenderCustomRelayOutboundTUICCongestionOverride(t *testing.T) {
	in := InboundView{Inbound: Inbound{
		Tag:               "relay-tuic",
		CustomUpstreamURL: "tuic://u:p@example.com:443?sni=s.example.com&congestion_control=bbr&udp_relay_mode=quic",
	}}
	ob, err := renderCustomRelayOutbound(in)
	if err != nil {
		t.Fatal(err)
	}
	if ob["congestion_control"] != "bbr" || ob["udp_relay_mode"] != "quic" {
		t.Fatalf("override not applied: %#v", ob)
	}
}

func TestRenderServerConfigCustomRelayWithoutUpstream(t *testing.T) {
	views := []InboundView{
		{Inbound: Inbound{Tag: "relay-custom", Port: 8443, Role: "relay", Protocol: "vless-ws-tls", RelayMode: "proxy", CustomUpstreamURL: "http://user:pass@example.com:8080"}},
	}
	b, err := RenderServerConfig(views, nil)
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(b, &cfg); err != nil {
		t.Fatal(err)
	}
	obs := cfg["outbounds"].([]any)
	found := false
	for _, raw := range obs {
		ob := raw.(map[string]any)
		if ob["tag"] == "to-custom-relay-custom" {
			found = true
			if ob["type"] != "http" || ob["username"] != "user" || ob["password"] != "pass" {
				t.Fatalf("unexpected custom HTTP outbound: %#v", ob)
			}
		}
	}
	if !found {
		t.Fatal("custom outbound not found")
	}
}

func TestParseDirectForwardTarget(t *testing.T) {
	tests := []struct {
		raw      string
		wantHost string
		wantPort int
		wantNorm string
	}{
		{"1.2.3.4:80", "1.2.3.4", 80, "1.2.3.4:80"},
		{"example.com:8080", "example.com", 8080, "example.com:8080"},
		{"[2001:db8::1]:443", "2001:db8::1", 443, "[2001:db8::1]:443"},
		{"http://origin.example.com", "origin.example.com", 80, "origin.example.com:80"},
		{"https://origin.example.com", "origin.example.com", 443, "origin.example.com:443"},
		{"http://10.0.0.5:8080/", "10.0.0.5", 8080, "10.0.0.5:8080"},
		{"tcp://127.0.0.1:3000", "127.0.0.1", 3000, "127.0.0.1:3000"},
		{"direct://[2001:db8::2]:8080", "2001:db8::2", 8080, "[2001:db8::2]:8080"},
	}
	for _, tt := range tests {
		t.Run(tt.raw, func(t *testing.T) {
			h, p, norm, err := parseDirectForwardTarget(tt.raw)
			if err != nil {
				t.Fatalf("parseDirectForwardTarget(%q): %v", tt.raw, err)
			}
			if h != tt.wantHost || p != tt.wantPort || norm != tt.wantNorm {
				t.Fatalf("got (%q, %d, %q), want (%q, %d, %q)", h, p, norm, tt.wantHost, tt.wantPort, tt.wantNorm)
			}
		})
	}
}

func TestParseDirectForwardTargetRejectsInvalid(t *testing.T) {
	for _, raw := range []string{
		"",
		"example.com",
		"example.com:0",
		"example.com:70000",
		"socks5://example.com:1080",
		"tuic://u:p@example.com:443",
		"http://user:pass@example.com:80",
		"http://example.com:80/api",
		"tcp://example.com",
	} {
		if _, _, _, err := parseDirectForwardTarget(raw); err == nil {
			t.Errorf("parseDirectForwardTarget(%q) unexpectedly succeeded", raw)
		}
	}
}

func TestRenderServerConfigDirectPortForward(t *testing.T) {
	tcpExtra := `{"network":"tcp"}`
	views := []InboundView{
		{
			Inbound: Inbound{
				Tag:               "relay-http",
				Port:              18080,
				Role:              "relay",
				Protocol:          "direct",
				RelayMode:         "forward",
				CustomUpstreamURL: "10.0.0.5:80",
				ExtraJSON:         &tcpExtra,
			},
		},
		{
			Inbound: Inbound{
				Tag:               "relay-both",
				Port:              18081,
				Role:              "relay",
				Protocol:          "direct",
				RelayMode:         "forward",
				CustomUpstreamURL: "origin.example.com:8080",
			},
		},
		// Co-existing landing ensures the private-IP block rule is appended AFTER
		// direct port-forward inbound rules so forwarding to 10.0.0.5:80 still works.
		{
			Inbound: Inbound{
				Tag:      "landing-vmess",
				Port:     18082,
				Role:     "landing",
				Protocol: "vmess-tcp",
			},
		},
	}
	b, err := RenderServerConfig(views, nil)
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(b, &cfg); err != nil {
		t.Fatal(err)
	}
	ibs := cfg["inbounds"].([]any)
	httpIB := ibs[0].(map[string]any)
	if httpIB["type"] != "direct" || httpIB["override_address"] != "10.0.0.5" || httpIB["override_port"] != float64(80) || httpIB["network"] != "tcp" {
		t.Fatalf("unexpected tcp direct forward inbound: %#v", httpIB)
	}
	bothIB := ibs[1].(map[string]any)
	if bothIB["type"] != "direct" || bothIB["override_address"] != "origin.example.com" || bothIB["override_port"] != float64(8080) {
		t.Fatalf("unexpected both direct forward inbound: %#v", bothIB)
	}
	if _, hasNet := bothIB["network"]; hasNet {
		t.Fatalf("expected network to be omitted when both tcp+udp, got %#v", bothIB["network"])
	}
	route := cfg["route"].(map[string]any)
	rules := route["rules"].([]any)
	if len(rules) != 3 {
		t.Fatalf("want 3 route rules (2 relays + 1 landing private-ip block), got %d: %#v", len(rules), rules)
	}
	r0 := rules[0].(map[string]any)
	if r0["outbound"] != "direct" || r0["inbound"].([]any)[0] != "relay-http" {
		t.Fatalf("unexpected first route rule: %#v", r0)
	}
	r2 := rules[2].(map[string]any)
	if r2["outbound"] != "block" {
		t.Fatalf("expected private-ip block rule last, got %#v", r2)
	}
}

func TestParseDirectForwardAllowIPs(t *testing.T) {
	raw := `{"allow_source_ips":["1.2.3.4","10.0.0.5/24","2001:db8::1","1.2.3.4/32"]}`
	got, err := parseDirectForwardAllowIPs(&raw)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"1.2.3.4/32", "10.0.0.0/24", "2001:db8::1/128"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got[%d]=%q, want %q", i, got[i], want[i])
		}
	}

	for _, bad := range []string{
		`{"allow_source_ips":["not-an-ip"]}`,
		`{"allow_source_ips":["999.1.1.1"]}`,
		`{"allow_source_ips":["10.0.0.0/33"]}`,
		`{"allow_source_ips":[123]}`,
	} {
		b := bad
		if _, err := parseDirectForwardAllowIPs(&b); err == nil {
			t.Errorf("parseDirectForwardAllowIPs(%s) unexpectedly succeeded", bad)
		}
	}
}

func TestRenderServerConfigDirectPortForwardWithWhitelist(t *testing.T) {
	extra := `{"network":"tcp","allow_source_ips":["1.2.3.4","10.0.0.5/24"]}`
	views := []InboundView{
		{
			Inbound: Inbound{
				Tag:               "relay-http-wl",
				Port:              18080,
				Role:              "relay",
				Protocol:          "direct",
				RelayMode:         "forward",
				CustomUpstreamURL: "127.0.0.1:8080",
				ExtraJSON:         &extra,
			},
		},
	}
	b, err := RenderServerConfig(views, nil)
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(b, &cfg); err != nil {
		t.Fatal(err)
	}
	rules := cfg["route"].(map[string]any)["rules"].([]any)
	if len(rules) != 2 {
		t.Fatalf("want 2 route rules (allow whitelist + block rest), got %d: %#v", len(rules), rules)
	}
	allowRule := rules[0].(map[string]any)
	if allowRule["outbound"] != "direct" || allowRule["inbound"].([]any)[0] != "relay-http-wl" {
		t.Fatalf("unexpected allow rule: %#v", allowRule)
	}
	cidrs := allowRule["source_ip_cidr"].([]any)
	if len(cidrs) != 2 || cidrs[0] != "1.2.3.4/32" || cidrs[1] != "10.0.0.0/24" {
		t.Fatalf("unexpected source_ip_cidr: %#v", cidrs)
	}
	blockRule := rules[1].(map[string]any)
	if blockRule["outbound"] != "block" || blockRule["inbound"].([]any)[0] != "relay-http-wl" {
		t.Fatalf("unexpected fallback block rule: %#v", blockRule)
	}
}
