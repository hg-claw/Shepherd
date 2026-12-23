package subgen

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/hg-claw/Shepherd/internal/plugins/subgen/templates"
	"gopkg.in/yaml.v3"
)

type ClashRenderer struct{}

func (*ClashRenderer) Target() string { return "clash" }

func (*ClashRenderer) Supports(p string) bool {
	switch p {
	case "shadowsocks", "vmess", "trojan", "vless", "hysteria2", "tuic", "anytls", "wireguard", "snell", "mieru":
		return true
	}
	return false
}

// Render fills the embedded fixed oixCloud Clash template (templates.Clash) by
// text substitution, then structurally merges ClashGeneral. With no overrides,
// the template's exact formatting and comments are preserved. subURL and
// rulesetBase are unused — the template hard-codes the dler.io rule-providers.
func (r *ClashRenderer) Render(im Intermediate, _ string, _ string) string {
	if err := validateRenderValues(im); err != nil {
		return fmt.Sprintf("# Clash render error: %q\n!shepherd-render-error [\n", err.Error())
	}
	// {{PROXIES}}: each node as a 4-space-indented YAML block-style list item.
	var proxies strings.Builder
	var names []string
	for _, n := range im.Nodes {
		px := clashProxy(n)
		if px == nil {
			continue
		}
		names = append(names, n.Name)
		b, err := yaml.Marshal([]map[string]any{px})
		if err != nil {
			continue
		}
		for _, line := range strings.Split(strings.TrimRight(string(b), "\n"), "\n") {
			proxies.WriteString("    " + line + "\n")
		}
	}

	// {{NODES}}: node names as a YAML inline-seq fragment (single-quoted).
	quoted := make([]string, 0, len(names))
	for _, nm := range names {
		quoted = append(quoted, "'"+strings.ReplaceAll(nm, "'", "''")+"'")
	}
	nodeList := strings.Join(quoted, ", ")

	out := filterClashGroups(templates.Clash, disabledServiceSet(im.DisabledGroups))

	// {{CUSTOM_RULES}} + {{CUSTOM_PROVIDERS}}: custom rules; DOMAIN-SET and
	// URL-based RULE-SET → rule-providers, and Surge-only trailing rule options
	// (such as extended-matching) are stripped for Clash/Mihomo compatibility.
	// im.Rules carries only the user's custom rules (Match/Target); the fixed
	// template owns the dler.io rule-sets and the catch-all, so Ruleset/Native/
	// Final on a Rule are not reachable here. Providers are emitted in first-seen
	// rule order (maps only de-dupe) so the output is deterministic.
	builtinProviders := clashBuiltinProviderNames(out)
	seen := map[string]bool{}
	domainSetProviders := map[string]string{} // url → provider name
	ruleSetProviders := map[string]string{}   // url → provider name
	var crules, cproviders strings.Builder
	for _, rl := range im.Rules {
		if rl.Final {
			if strings.HasPrefix(strings.TrimSpace(rl.Target), "DEVICE:") {
				continue
			}
			crules.WriteString("    - 'MATCH," + rl.Target + "'\n")
			continue
		}
		ruleLine, prov, keep := clashCustomRule(rl, builtinProviders, seen, domainSetProviders, ruleSetProviders)
		if !keep {
			continue
		}
		if prov != "" {
			cproviders.WriteString(prov)
		}
		crules.WriteString("    - '" + ruleLine + "'\n")
	}

	// {{CUSTOM_GROUPS}}: custom groups as proxy-group list items.
	var cgroups strings.Builder
	for _, g := range im.Groups {
		members := expandGroupNodes(dropDevicePolicies(g.Members), names)
		if len(members) == 0 {
			continue
		}
		q := make([]string, 0, len(members))
		for _, m := range members {
			q = append(q, "'"+strings.ReplaceAll(m, "'", "''")+"'")
		}
		extra := ""
		if g.Type == "url-test" {
			extra = ", url: 'http://www.gstatic.com/generate_204', interval: 300"
		}
		fmt.Fprintf(&cgroups, "    - { name: '%s', type: %s, proxies: [%s]%s }\n",
			strings.ReplaceAll(g.Name, "'", "''"), g.Type, strings.Join(q, ", "), extra)
	}

	domesticRules, err := domesticDNSRules(im, "clash")
	if err != nil {
		return fmt.Sprintf("# Clash render error: %q\n!shepherd-render-error [\n", err.Error())
	}
	out = strings.ReplaceAll(out, "{{DOMESTIC_DNS_POLICY}}", domesticDNSClashPolicy(domesticRules))
	out = strings.ReplaceAll(out, "{{PROXIES}}", strings.TrimRight(proxies.String(), "\n"))
	if nodeList == "" {
		// Keep the auto group referenced by Proxy valid when no compatible
		// nodes are selected. Never synthesize a direct DNS fallback.
		out = strings.ReplaceAll(out, "proxies: [{{NODES}}]", "proxies: [REJECT]")
		out = strings.ReplaceAll(out, ", {{NODES}}", "")
		out = strings.ReplaceAll(out, "{{NODES}}", "")
	} else {
		out = strings.ReplaceAll(out, "{{NODES}}", nodeList)
	}
	out = strings.ReplaceAll(out, "{{CUSTOM_RULES}}", strings.TrimRight(crules.String(), "\n"))
	out = strings.ReplaceAll(out, "{{CUSTOM_GROUPS}}", strings.TrimRight(cgroups.String(), "\n"))
	out = strings.ReplaceAll(out, "{{CUSTOM_PROVIDERS}}", strings.TrimRight(cproviders.String(), "\n"))
	out = strings.ReplaceAll(out, "{{CLASH_EXTRA}}", "")
	if ruleAwareDNS(im) {
		out, err = mergeClashGeneral(out, ruleAwareClashGeneral())
		if err != nil {
			return fmt.Sprintf("# Clash render error: %q\n!shepherd-render-error [\n", err.Error())
		}
	}
	merged, err := mergeClashGeneral(out, im.ClashGeneral)
	if err == nil {
		err = validateClashDNSPolicy(merged, "Proxy")
	}
	if err == nil {
		merged, err = guardClashUDP(merged)
	}
	if err != nil {
		// ParseTemplate rejects invalid overrides on the normal request path.
		// Render cannot return an error, so direct callers or broken generated
		// YAML get a deliberately invalid document, not an unsafe fallback that
		// silently drops the user's overrides. Quote the error onto one line to
		// prevent YAML injection; do not echo the rendered configuration.
		return fmt.Sprintf("# Clash render error: %q\n!shepherd-render-error [\n", err.Error())
	}
	return merged
}

// filterClashGroups removes the proxy-group, rule, and rule-provider entries of
// any disabled service group from the fixed Clash template while keeping it valid
// YAML. A rule-provider is dropped only if it was referenced before filtering AND
// is no longer referenced after — so an empty disabled set returns the template
// byte-for-byte unchanged, and providers never referenced by a rule are left
// alone. proxy-groups precede rules precede rule-providers in the template, so a
// single forward pass has the full surviving-reference set ready by the time the
// rule-providers block is reached.
func filterClashGroups(tmpl string, disabled map[string]bool) string {
	if len(disabled) == 0 {
		return tmpl
	}
	lines := strings.Split(tmpl, "\n")

	// References that exist before any filtering (RULE-SET,<provider>,<group>).
	refBefore := map[string]bool{}
	for _, line := range lines {
		if p, _, ok := clashRuleRef(line); ok {
			refBefore[p] = true
		}
	}

	out := make([]string, 0, len(lines))
	refAfter := map[string]bool{}
	section := ""
	for _, line := range lines {
		if h, ok := clashTopKey(line); ok {
			section = h
			out = append(out, line)
			continue
		}
		switch section {
		case "proxy-groups":
			if name, ok := clashGroupName(line); ok && disabled[name] {
				continue
			}
		case "rules":
			if p, g, ok := clashRuleRef(line); ok {
				if disabled[g] {
					continue
				}
				refAfter[p] = true
			} else if g, ok := clashRuleTarget(line); ok && disabled[g] {
				continue
			}
		case "rule-providers":
			if key, ok := clashProviderKey(line); ok && refBefore[key] && !refAfter[key] {
				continue
			}
		}
		out = append(out, line)
	}
	return strings.Join(out, "\n")
}

// clashTopKey reports whether line is a top-level (column-0) YAML key, and
// returns the key name (without trailing ":") so the caller can track sections.
// Marker lines like {{CUSTOM_RULES}} are NOT treated as section headers (they
// live inside a section and must not reset it). Any other column-0 non-comment
// line does reset the section.
func clashTopKey(line string) (string, bool) {
	if line == "" || line[0] == ' ' || line[0] == '\t' || line[0] == '#' {
		return "", false
	}
	// {{...}} markers are inside sections; don't treat them as section resets.
	if strings.HasPrefix(line, "{{") {
		return "", false
	}
	if i := strings.Index(line, ":"); i > 0 {
		return line[:i], true
	}
	return "_", true // unexpected column-0 line — still resets section
}

// clashGroupName extracts the name of a "- { name: <G>, ... }" proxy-group item.
func clashGroupName(line string) (string, bool) {
	t := strings.TrimSpace(line)
	if !strings.HasPrefix(t, "- {") {
		return "", false
	}
	i := strings.Index(t, "name:")
	if i < 0 {
		return "", false
	}
	rest := t[i+len("name:"):]
	if j := strings.Index(rest, ","); j >= 0 {
		rest = rest[:j]
	}
	return strings.Trim(strings.TrimSpace(rest), "'"), true
}

// clashRuleBody returns the unquoted payload of a "    - '<payload>'" rule item,
// or ("", false) for non-rule lines (blank, marker, section header).
func clashRuleBody(line string) (string, bool) {
	t := strings.TrimSpace(line)
	if !strings.HasPrefix(t, "- ") {
		return "", false
	}
	t = strings.Trim(strings.TrimSpace(strings.TrimPrefix(t, "- ")), "'")
	if t == "" || strings.HasPrefix(t, "{{") {
		return "", false
	}
	return t, true
}

// clashRuleRef returns (provider, group, true) for a "RULE-SET,<provider>,<group>"
// rule, else ("", "", false).
func clashRuleRef(line string) (provider, group string, ok bool) {
	body, ok := clashRuleBody(line)
	if !ok {
		return "", "", false
	}
	fields := strings.Split(body, ",")
	if len(fields) >= 3 && strings.EqualFold(strings.TrimSpace(fields[0]), "RULE-SET") {
		return strings.TrimSpace(fields[1]), strings.TrimSpace(fields[len(fields)-1]), true
	}
	return "", "", false
}

// clashRuleTarget returns the policy a non-RULE-SET rule routes to (last field).
func clashRuleTarget(line string) (string, bool) {
	body, ok := clashRuleBody(line)
	if !ok {
		return "", false
	}
	fields := strings.Split(body, ",")
	if len(fields) < 2 {
		return "", false
	}
	return strings.TrimSpace(fields[len(fields)-1]), true
}

// clashProviderKey returns the YAML key of a "    <Key>: { ... }" rule-provider
// line, unquoting it; ("", false) for markers/comments/blank lines.
func clashProviderKey(line string) (string, bool) {
	t := strings.TrimSpace(line)
	if t == "" || strings.HasPrefix(t, "{{") || strings.HasPrefix(t, "#") {
		return "", false
	}
	i := strings.Index(t, ":")
	if i <= 0 {
		return "", false
	}
	return strings.Trim(strings.TrimSpace(t[:i]), "'"), true
}

// clashBuiltinProviderNames extracts the rule-provider keys present in the
// (already filtered) Clash template so custom RULE-SET URLs can avoid colliding
// with built-in provider names.
func clashBuiltinProviderNames(tmpl string) map[string]bool {
	names := map[string]bool{}
	section := ""
	for _, line := range strings.Split(tmpl, "\n") {
		if h, ok := clashTopKey(line); ok {
			section = h
			continue
		}
		if section == "rule-providers" {
			if key, ok := clashProviderKey(line); ok {
				names[key] = true
			}
		}
	}
	return names
}

// isSurgeOnlyRuleParam reports whether param is a Surge-specific trailing rule
// option that has no Clash/Mihomo equivalent. Stripping these lets shared
// cross-format custom_rules (e.g. with ",extended-matching") render cleanly for
// Clash while keeping unknown/malformed parameters rejected by guardClashUDP.
func isSurgeOnlyRuleParam(param string) bool {
	p := strings.ToLower(strings.TrimSpace(param))
	switch p {
	case "extended-matching", "pre-matching", "force-remote-dns":
		return true
	}
	if k, _, ok := strings.Cut(p, "="); ok {
		switch strings.TrimSpace(k) {
		case "update-interval", "notification-text", "notification-interval":
			return true
		}
	}
	return false
}

func isHTTPURL(s string) bool {
	l := strings.ToLower(s)
	return strings.HasPrefix(l, "http://") || strings.HasPrefix(l, "https://")
}

// clashRuleSetURL rewrites known Surge/Shadowrocket RULE-SET URLs (blackmatrix7
// and dler-io) to their Clash YAML equivalents. Arbitrary third-party URLs are
// left unchanged so Mihomo can load them as text classical providers.
func clashRuleSetURL(u string) string {
	rewritten := false
	switch {
	case strings.Contains(u, "/rule/Surge/"):
		u = strings.Replace(u, "/rule/Surge/", "/rule/Clash/", 1)
		rewritten = true
	case strings.Contains(u, "/rule/Shadowrocket/"):
		u = strings.Replace(u, "/rule/Shadowrocket/", "/rule/Clash/", 1)
		rewritten = true
	case strings.Contains(u, "/Surge/Surge%203/"):
		u = strings.Replace(u, "/Surge/Surge%203/", "/Clash/", 1)
		rewritten = true
	case strings.Contains(u, "/Surge/Surge 3/"):
		u = strings.Replace(u, "/Surge/Surge 3/", "/Clash/", 1)
		rewritten = true
	}
	if rewritten && strings.HasSuffix(u, ".list") {
		u = strings.TrimSuffix(u, ".list") + ".yaml"
	}
	return u
}

func uniqueCustomProviderName(base string, builtin, used map[string]bool) string {
	if !builtin[base] && !used[base] {
		return base
	}
	candidate := "custom_" + base
	if !builtin[candidate] && !used[candidate] {
		return candidate
	}
	for i := 2; ; i++ {
		candidate = fmt.Sprintf("custom_%s_%d", base, i)
		if !builtin[candidate] && !used[candidate] {
			return candidate
		}
	}
}

// clashCustomRule converts one cross-format custom rule into its Clash rule
// line and optional rule-provider definition. Returns keep=false for Surge-only
// DEVICE: rules.
func clashCustomRule(rl Rule, builtinProviders, seen map[string]bool, domainSetProviders, ruleSetProviders map[string]string) (ruleLine, providerLine string, keep bool) {
	raw := rl.Match + "," + rl.Target
	kind, _, _ := strings.Cut(raw, ",")
	kindUpper := strings.ToUpper(strings.TrimSpace(kind))

	switch kindUpper {
	case "MATCH":
		if strings.HasPrefix(strings.TrimSpace(rl.Target), "DEVICE:") {
			return "", "", false
		}
		return raw, "", true
	case "AND", "OR", "NOT":
		// Logical expressions can contain commas; strip any Surge-only trailing
		// options that appear after the policy (which follows the closing ')').
		trimmed := strings.TrimSpace(raw)
		for {
			last := strings.LastIndexByte(trimmed, ',')
			if last < 0 {
				break
			}
			before := strings.TrimSpace(trimmed[:last])
			after := strings.TrimSpace(trimmed[last+1:])
			if strings.HasSuffix(before, ")") || !isSurgeOnlyRuleParam(after) {
				break
			}
			trimmed = before
		}
		if last := strings.LastIndexByte(trimmed, ','); last >= 0 {
			if strings.HasPrefix(strings.TrimSpace(trimmed[last+1:]), "DEVICE:") {
				return "", "", false
			}
		}
		return trimmed, "", true
	case "DOMAIN-REGEX", "PROCESS-NAME-REGEX", "PROCESS-PATH-REGEX":
		// Regex payloads can contain commas (e.g. {1,3}); the policy is after
		// the final comma.
		if last := strings.LastIndexByte(raw, ','); last >= 0 {
			if strings.HasPrefix(strings.TrimSpace(raw[last+1:]), "DEVICE:") {
				return "", "", false
			}
		}
		return raw, "", true
	}

	fields := strings.Split(raw, ",")
	if len(fields) < 3 {
		if strings.HasPrefix(strings.TrimSpace(rl.Target), "DEVICE:") {
			return "", "", false
		}
		return raw, "", true
	}

	matcher := strings.TrimSpace(fields[0])
	payload := strings.TrimSpace(fields[1])
	policy := strings.TrimSpace(fields[2])
	if strings.HasPrefix(policy, "DEVICE:") {
		return "", "", false
	}

	var clashParams []string
	for _, param := range fields[3:] {
		p := strings.TrimSpace(param)
		if isSurgeOnlyRuleParam(p) {
			continue
		}
		clashParams = append(clashParams, p)
	}

	appendParams := func(base string) string {
		for _, p := range clashParams {
			base += "," + p
		}
		return base
	}

	if kindUpper == "DOMAIN-SET" && payload != "" {
		url := clashDomainSetURL(payload)
		name, ok := domainSetProviders[url]
		if !ok {
			name = domainSetName(url)
			if seen[name] {
				name = uniqueCustomProviderName(name, builtinProviders, seen)
			}
			seen[name] = true
			domainSetProviders[url] = name
			format := "yaml"
			lowerURL := strings.ToLower(url)
			if !strings.HasSuffix(lowerURL, ".yaml") && !strings.HasSuffix(lowerURL, ".yml") {
				format = "text"
			}
			providerLine = fmt.Sprintf("    %s: { type: http, behavior: domain, format: %s, url: '%s', path: ./ruleset/%s, interval: 86400 }\n",
				name, format, url, name)
		}
		return appendParams("RULE-SET," + name + "," + policy), providerLine, true
	}

	if kindUpper == "RULE-SET" && isHTTPURL(payload) {
		url := clashRuleSetURL(payload)
		name, ok := ruleSetProviders[url]
		if !ok {
			name = uniqueCustomProviderName(domainSetName(url), builtinProviders, seen)
			seen[name] = true
			ruleSetProviders[url] = name
			format := "yaml"
			lowerURL := strings.ToLower(url)
			if !strings.HasSuffix(lowerURL, ".yaml") && !strings.HasSuffix(lowerURL, ".yml") {
				format = "text"
			}
			providerLine = fmt.Sprintf("    %s: { type: http, behavior: classical, format: %s, url: '%s', path: ./ruleset/%s, interval: 86400 }\n",
				name, format, url, name)
		}
		return appendParams("RULE-SET," + name + "," + policy), providerLine, true
	}

	return appendParams(matcher + "," + payload + "," + policy), "", true
}

// clashDomainSetURL rewrites a Surge/ShadowRocket DOMAIN-SET list URL to its
// Clash equivalent (best-effort): blackmatrix7 ships the Clash variant under
// rule/Clash/<...>_Domain.yaml. A URL without the /rule/Shadowrocket/ or
// /rule/Surge/ segment is left unchanged (the operator owns non-blackmatrix7 URLs).
func clashDomainSetURL(u string) string {
	u = strings.Replace(u, "/rule/Shadowrocket/", "/rule/Clash/", 1)
	u = strings.Replace(u, "/rule/Surge/", "/rule/Clash/", 1)
	if strings.HasSuffix(u, ".list") {
		u = strings.TrimSuffix(u, ".list") + ".yaml"
	}
	return u
}

// domainSetName derives a rule-provider name from a list URL: the last path
// segment without extension, sanitized to [A-Za-z0-9_-].
func domainSetName(u string) string {
	seg := u
	if i := strings.LastIndex(seg, "/"); i >= 0 {
		seg = seg[i+1:]
	}
	if i := strings.LastIndex(seg, "."); i >= 0 {
		seg = seg[:i]
	}
	var b strings.Builder
	for _, r := range seg {
		if (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteRune('_')
		}
	}
	name := b.String()
	if name == "" {
		name = "domainset"
	}
	return name
}

// clashProxy maps a Node to a mihomo proxy map, or nil if unsupported.
func clashProxy(n Node) map[string]any {
	p := map[string]any{"name": n.Name, "server": n.Server, "port": n.Port, "udp": true}
	switch n.Protocol {
	case "shadowsocks":
		p["type"] = "ss"
		p["cipher"] = n.SSMethod
		p["password"] = n.Password
	case "vmess":
		p["type"] = "vmess"
		p["uuid"] = n.UUID
		p["alterId"] = 0
		p["cipher"] = "auto"
		if n.SNI != "" {
			p["tls"] = true
			p["servername"] = n.SNI
			if n.Insecure {
				p["skip-cert-verify"] = true
			}
		}
		if n.Transport == "ws" {
			p["network"] = "ws"
			p["ws-opts"] = clashWSOpts(n)
		}
	case "trojan":
		p["type"] = "trojan"
		p["password"] = n.Password
		if n.SNI != "" {
			p["sni"] = n.SNI
		}
		if n.Insecure {
			p["skip-cert-verify"] = true
		}
		if n.Transport == "ws" {
			p["network"] = "ws"
			p["ws-opts"] = clashWSOpts(n)
		}
	case "vless":
		p["type"] = "vless"
		p["uuid"] = n.UUID
		p["tls"] = true
		if n.SNI != "" {
			p["servername"] = n.SNI
		}
		if n.Flow != "" {
			p["flow"] = n.Flow
		}
		if n.RealityPublicKey != "" {
			p["reality-opts"] = map[string]any{"public-key": n.RealityPublicKey, "short-id": n.RealityShortID}
			p["client-fingerprint"] = "chrome"
		}
		if n.Insecure {
			p["skip-cert-verify"] = true
		}
		if n.Transport == "ws" {
			p["network"] = "ws"
			p["ws-opts"] = clashWSOpts(n)
		}
	case "hysteria2":
		p["type"] = "hysteria2"
		p["password"] = n.Password
		if n.SNI != "" {
			p["sni"] = n.SNI
		}
		if n.Insecure {
			p["skip-cert-verify"] = true
		}
	case "tuic":
		p["type"] = "tuic"
		p["uuid"] = n.UUID
		p["password"] = n.Password
		if n.SNI != "" {
			p["sni"] = n.SNI
		}
		if n.Insecure {
			p["skip-cert-verify"] = true
		}
		if cc, ok := n.Extra["congestion_control"].(string); ok && cc != "" {
			p["congestion-controller"] = cc
		}
	case "anytls":
		p["type"] = "anytls"
		p["password"] = n.Password
		if n.SNI != "" {
			p["sni"] = n.SNI
		}
		if n.Insecure {
			p["skip-cert-verify"] = true
		}
	case "snell":
		ver := snellVersionFor(n, "clash")
		if ver == 0 {
			return nil
		}
		p["type"] = "snell"
		p["psk"] = n.Password
		p["version"] = ver
		if ver == 6 {
			// Snell v6 is supported by Mihomo v1.19.34+ and FlClash (concord).
			// v6 takes mode (default / unshaped / unsafe-raw) and rejects
			// simple-obfs (http/tls), so never emit obfs-opts on v6.
			if mode, _ := n.Extra["mode"].(string); mode != "" {
				p["mode"] = mode
			}
		} else if m, _ := n.Extra["obfs_mode"].(string); m == "http" {
			opts := map[string]any{"mode": "http"}
			if h, _ := n.Extra["obfs_host"].(string); h != "" {
				opts["host"] = h
			}
			p["obfs-opts"] = opts
		}
	case "mieru":
		p["type"] = "mieru"
		if u, _ := n.Extra["username"].(string); u != "" {
			p["username"] = u
		}
		p["password"] = n.Password
		if tr, _ := n.Extra["transport"].(string); tr != "" {
			p["transport"] = tr
		} else {
			p["transport"] = "TCP"
		}
		p["udp"] = true
		if m, _ := n.Extra["multiplexing"].(string); m != "" {
			p["multiplexing"] = m
		}
		if h, _ := n.Extra["handshake_mode"].(string); h != "" {
			p["handshake-mode"] = h
		}
	case "wireguard":
		p["type"] = "wireguard"
		p["private-key"] = wgField(n, "private_key")
		p["public-key"] = wgField(n, "public_key")
		if psk := wgField(n, "preshared_key"); psk != "" {
			p["pre-shared-key"] = psk
		}
		if ip := wgField(n, "ip"); ip != "" {
			p["ip"] = wgIPCIDR(ip)
		}
		if ipv6 := wgField(n, "ipv6"); ipv6 != "" {
			if strings.Contains(ipv6, "/") {
				p["ipv6"] = ipv6
			} else {
				p["ipv6"] = ipv6 + "/128"
			}
		}
		p["allowed-ips"] = []string{"0.0.0.0/0", "::/0"}
		if res := wgReserved(wgField(n, "reserved")); res != nil {
			p["reserved"] = res
		}
		if mtu, ok := n.Extra["mtu"].(int); ok && mtu > 0 {
			p["mtu"] = mtu
		}
		p["udp"] = true
	default:
		return nil
	}
	return p
}

func clashWSOpts(n Node) map[string]any {
	o := map[string]any{"path": n.Path}
	if n.Host != "" {
		o["headers"] = map[string]any{"Host": n.Host}
	}
	return o
}

// wgField reads a WireGuard string field from Node.Extra.
func wgField(n Node, key string) string {
	s, _ := n.Extra[key].(string)
	return s
}

// wgIPCIDR ensures the WireGuard self-ip has a CIDR mask (mihomo expects one).
func wgIPCIDR(ip string) string {
	if strings.Contains(ip, "/") {
		return ip
	}
	return ip + "/32"
}

// wgReserved parses a "a,b,c" reserved string into a 3-element []int, or nil.
func wgReserved(s string) []int {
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
		if err != nil {
			return nil
		}
		out = append(out, v)
	}
	return out
}
