package singbox

import (
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

type customLanding struct {
	Scheme            string
	Server            string
	Port              int
	Username          string
	Password          string
	SNI               string
	Insecure          bool
	CongestionControl string
	UDPRelayMode      string
}

func parseCustomLandingURL(raw string) (customLanding, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil {
		return customLanding{}, fmt.Errorf("invalid custom landing URL: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "anytls" && scheme != "http" && scheme != "https" && scheme != "socks5" && scheme != "socks" && scheme != "tuic" {
		return customLanding{}, fmt.Errorf("unsupported custom landing scheme %q", u.Scheme)
	}
	if u.Hostname() == "" {
		return customLanding{}, fmt.Errorf("custom landing URL must include host")
	}
	portText := u.Port()
	if portText == "" {
		return customLanding{}, fmt.Errorf("custom landing URL must include a valid port")
	}
	port, err := strconv.Atoi(portText)
	if err != nil || port < 1 || port > 65535 {
		return customLanding{}, fmt.Errorf("custom landing URL must include a valid port")
	}
	if u.Path != "" && u.Path != "/" {
		return customLanding{}, fmt.Errorf("custom landing URL must not include a path")
	}
	c := customLanding{Scheme: scheme, Server: u.Hostname(), Port: port}
	q := u.Query()
	if u.User != nil {
		c.Username = u.User.Username()
		if pw, ok := u.User.Password(); ok {
			c.Password = pw
		} else if scheme == "anytls" {
			c.Password = c.Username
		}
	}
	if q.Get("password") != "" && c.Password == "" {
		c.Password = q.Get("password")
	}
	c.SNI = q.Get("sni")
	if c.SNI == "" {
		c.SNI = c.Server
	}
	if value := q.Get("insecure"); value != "" {
		c.Insecure, err = strconv.ParseBool(value)
		if err != nil {
			return customLanding{}, fmt.Errorf("custom landing insecure must be true, false, 1, or 0")
		}
	} else if scheme == "tuic" {
		c.Insecure = true
	}
	if scheme == "anytls" && c.Password == "" {
		return customLanding{}, fmt.Errorf("anytls custom landing requires a password")
	}
	if scheme == "tuic" {
		if c.Username == "" || c.Password == "" {
			return customLanding{}, fmt.Errorf("tuic custom landing requires uuid and password")
		}
		c.CongestionControl = q.Get("congestion_control")
		if c.CongestionControl != "" && c.CongestionControl != "cubic" && c.CongestionControl != "new_reno" && c.CongestionControl != "bbr" {
			return customLanding{}, fmt.Errorf("tuic congestion_control must be cubic, new_reno, or bbr")
		}
		c.UDPRelayMode = q.Get("udp_relay_mode")
		if c.UDPRelayMode != "" && c.UDPRelayMode != "native" && c.UDPRelayMode != "quic" {
			return customLanding{}, fmt.Errorf("tuic udp_relay_mode must be native or quic")
		}
	}
	return c, nil
}

func renderCustomRelayOutbound(in InboundView) (map[string]any, error) {
	c, err := parseCustomLandingURL(in.CustomUpstreamURL)
	if err != nil {
		return nil, err
	}
	tag := "to-custom-" + in.Tag
	ob := map[string]any{"tag": tag, "server": c.Server, "server_port": c.Port}
	switch c.Scheme {
	case "anytls":
		ob["type"] = "anytls"
		ob["password"] = c.Password
		ob["tls"] = map[string]any{"enabled": true, "server_name": c.SNI, "insecure": c.Insecure}
	case "http", "https":
		ob["type"] = "http"
		if c.Username != "" {
			ob["username"] = c.Username
		}
		if c.Password != "" {
			ob["password"] = c.Password
		}
		if c.Scheme == "https" {
			ob["tls"] = map[string]any{"enabled": true, "server_name": c.SNI, "insecure": c.Insecure}
		}
	case "socks", "socks5":
		ob["type"] = "socks"
		ob["version"] = "5"
		if c.Username != "" {
			ob["username"] = c.Username
		}
		if c.Password != "" {
			ob["password"] = c.Password
		}
	case "tuic":
		ob["type"] = "tuic"
		ob["uuid"] = c.Username
		ob["password"] = c.Password
		cc := c.CongestionControl
		if cc == "" {
			cc = "cubic"
		}
		mode := c.UDPRelayMode
		if mode == "" {
			mode = "native"
		}
		ob["congestion_control"] = cc
		ob["udp_relay_mode"] = mode
		ob["zero_rtt_handshake"] = false
		ob["tls"] = map[string]any{
			"enabled":     true,
			"server_name": c.SNI,
			"insecure":    c.Insecure,
			"alpn":        []any{"h3"},
		}
	}
	return ob, nil
}

// isDirectPortForward reports whether a relay row represents a standalone
// direct TCP/UDP port forwarder (listening on the relay and forwarding raw
// bytes to an arbitrary target host:port stored in custom_upstream_url).
func isDirectPortForward(protocol, role, relayMode, customUpstreamURL string) bool {
	return role == "relay" && relayMode == "forward" && protocol == "direct" && strings.TrimSpace(customUpstreamURL) != ""
}

// parseDirectForwardTarget parses a target address for direct port forwarding.
// Accepts "host:port", "[ipv6]:port", or convenience URLs with direct/tcp/udp/http/https
// schemes (http defaults to :80, https to :443) and returns the host, port, and
// canonical host:port string.
func parseDirectForwardTarget(raw string) (host string, port int, normalized string, err error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", 0, "", fmt.Errorf("direct forward target required (e.g. 1.2.3.4:80)")
	}
	if strings.Contains(raw, "://") {
		u, parseErr := url.Parse(raw)
		if parseErr != nil {
			return "", 0, "", fmt.Errorf("invalid direct forward target: %w", parseErr)
		}
		scheme := strings.ToLower(u.Scheme)
		switch scheme {
		case "direct", "tcp", "udp", "http", "https":
		default:
			return "", 0, "", fmt.Errorf("unsupported direct forward scheme %q (use host:port, http://, https://, tcp://, or udp://)", u.Scheme)
		}
		if u.User != nil {
			return "", 0, "", fmt.Errorf("direct forward target must not include credentials")
		}
		if u.Path != "" && u.Path != "/" {
			return "", 0, "", fmt.Errorf("direct forward target must not include a path")
		}
		host = strings.TrimSpace(u.Hostname())
		if host == "" {
			return "", 0, "", fmt.Errorf("direct forward target must include host")
		}
		portText := u.Port()
		if portText == "" {
			switch scheme {
			case "http":
				port = 80
			case "https":
				port = 443
			default:
				return "", 0, "", fmt.Errorf("direct forward target must include a valid port")
			}
		} else {
			p, convErr := strconv.Atoi(portText)
			if convErr != nil || p < 1 || p > 65535 {
				return "", 0, "", fmt.Errorf("direct forward target port must be between 1 and 65535")
			}
			port = p
		}
		return host, port, net.JoinHostPort(host, strconv.Itoa(port)), nil
	}

	h, portText, splitErr := net.SplitHostPort(raw)
	if splitErr != nil {
		return "", 0, "", fmt.Errorf("direct forward target must be host:port (e.g. 1.2.3.4:80)")
	}
	host = strings.TrimSpace(h)
	if host == "" || strings.ContainsAny(host, " \t\r\n/") {
		return "", 0, "", fmt.Errorf("direct forward target host is invalid")
	}
	p, convErr := strconv.Atoi(portText)
	if convErr != nil || p < 1 || p > 65535 {
		return "", 0, "", fmt.Errorf("direct forward target port must be between 1 and 65535")
	}
	return host, p, net.JoinHostPort(host, strconv.Itoa(p)), nil
}

// parseDirectForwardNetwork reads the optional "network" field from extra_json
// for a direct port forward inbound. Empty or "both" returns "" (sing-box
// forwards both TCP and UDP); "tcp" and "udp" restrict the listener accordingly.
func parseDirectForwardNetwork(extraJSON *string) (string, error) {
	if extraJSON == nil || strings.TrimSpace(*extraJSON) == "" {
		return "", nil
	}
	var extra map[string]any
	if err := json.Unmarshal([]byte(*extraJSON), &extra); err != nil {
		return "", fmt.Errorf("invalid extra json: %w", err)
	}
	v, ok := extra["network"]
	if !ok || v == nil {
		return "", nil
	}
	s, ok := v.(string)
	if !ok {
		return "", fmt.Errorf("direct forward network must be a string")
	}
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "", "both":
		return "", nil
	case "tcp":
		return "tcp", nil
	case "udp":
		return "udp", nil
	default:
		return "", fmt.Errorf("direct forward network %q invalid (want tcp, udp, or empty for both)", s)
	}
}

// parseDirectForwardAllowIPs reads and normalizes the optional "allow_source_ips"
// whitelist from extra_json. Each entry may be a bare IP (normalized to /32 or /128)
// or a CIDR prefix (masked to its canonical network address). Empty returns nil
// (allow all source IPs).
func parseDirectForwardAllowIPs(extraJSON *string) ([]string, error) {
	if extraJSON == nil || strings.TrimSpace(*extraJSON) == "" {
		return nil, nil
	}
	var extra map[string]any
	if err := json.Unmarshal([]byte(*extraJSON), &extra); err != nil {
		return nil, fmt.Errorf("invalid extra json: %w", err)
	}
	raw, ok := extra["allow_source_ips"]
	if !ok || raw == nil {
		return nil, nil
	}
	var items []string
	switch v := raw.(type) {
	case string:
		items = splitIPList(v)
	case []any:
		for _, el := range v {
			s, ok := el.(string)
			if !ok {
				return nil, fmt.Errorf("allow_source_ips entries must be strings")
			}
			items = append(items, splitIPList(s)...)
		}
	default:
		return nil, fmt.Errorf("allow_source_ips must be an array of IP/CIDR strings")
	}
	if len(items) == 0 {
		return nil, nil
	}
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		norm, err := normalizeSourceIPCIDR(item)
		if err != nil {
			return nil, err
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		out = append(out, norm)
	}
	return out, nil
}

func splitIPList(s string) []string {
	fields := strings.FieldsFunc(s, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r' || r == '\t' || r == ' '
	})
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if f != "" {
			out = append(out, f)
		}
	}
	return out
}

func normalizeSourceIPCIDR(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if strings.Contains(raw, "/") {
		p, err := netip.ParsePrefix(raw)
		if err != nil {
			return "", fmt.Errorf("invalid allow_source_ips CIDR %q (expected IP or CIDR, e.g. 1.2.3.4 or 10.0.0.0/24)", raw)
		}
		if p.Addr().Is4In6() {
			bits := p.Bits() - 96
			if bits < 0 {
				bits = 0
			}
			p = netip.PrefixFrom(p.Addr().Unmap(), bits)
		}
		return p.Masked().String(), nil
	}
	addr, err := netip.ParseAddr(raw)
	if err != nil {
		return "", fmt.Errorf("invalid allow_source_ips IP %q (expected IP or CIDR, e.g. 1.2.3.4 or 10.0.0.0/24)", raw)
	}
	addr = addr.Unmap()
	return netip.PrefixFrom(addr, addr.BitLen()).String(), nil
}

// normalizeDirectForwardExtra validates and canonicalizes both network and
// allow_source_ips inside extra_json for direct port forward rows.
func normalizeDirectForwardExtra(extraJSON *string) (*string, error) {
	if extraJSON == nil || strings.TrimSpace(*extraJSON) == "" {
		return extraJSON, nil
	}
	var extra map[string]any
	if err := json.Unmarshal([]byte(*extraJSON), &extra); err != nil {
		return nil, fmt.Errorf("invalid extra json: %w", err)
	}
	netMode, err := parseDirectForwardNetwork(extraJSON)
	if err != nil {
		return nil, err
	}
	allowIPs, err := parseDirectForwardAllowIPs(extraJSON)
	if err != nil {
		return nil, err
	}
	if netMode == "" {
		delete(extra, "network")
	} else {
		extra["network"] = netMode
	}
	if len(allowIPs) == 0 {
		delete(extra, "allow_source_ips")
	} else {
		extra["allow_source_ips"] = allowIPs
	}
	b, err := json.Marshal(extra)
	if err != nil {
		return nil, err
	}
	s := string(b)
	return &s, nil
}
