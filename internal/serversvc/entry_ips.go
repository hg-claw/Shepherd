package serversvc

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode"
)

// EntryIP represents one subscription entry endpoint (IPv4, IPv6, or domain)
// configured for a server, optionally tagged with a line label such as
// "电信" / "联通" / "移动" / "BGP".
//
// When a server has one or more enabled EntryIPs, subscription generation
// (subgen) emits one node per enabled entry — fully overriding ssh_host.
// When empty (or no entries are enabled), subgen falls back to ssh_host.
type EntryIP struct {
	Host    string `json:"host"`
	Label   string `json:"label,omitempty"`
	Enabled bool   `json:"enabled"`
}

// ParseEntryIPs decodes the JSON array stored in servers.entry_ips.
// Returns an empty non-nil slice when raw is empty or malformed so API
// responses always serialize as `[]` rather than `null`.
func ParseEntryIPs(raw string) []EntryIP {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "[]" {
		return []EntryIP{}
	}
	var out []EntryIP
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return []EntryIP{}
	}
	return out
}

// NormalizeEntryIPs trims, validates, and deduplicates an operator-supplied
// EntryIP list before persisting to DB.
func NormalizeEntryIPs(in []EntryIP) ([]EntryIP, error) {
	if len(in) == 0 {
		return []EntryIP{}, nil
	}
	out := make([]EntryIP, 0, len(in))
	seen := make(map[string]struct{}, len(in))
	for i, e := range in {
		host := strings.TrimSpace(e.Host)
		// Strip optional brackets around IPv6 literals so callers always see a
		// canonical host string (renderers/URL builders add brackets as needed).
		if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
			host = strings.TrimSpace(host[1 : len(host)-1])
		}
		if host == "" {
			return nil, fmt.Errorf("entry_ips[%d]: host required", i)
		}
		if err := validateEntryHost(host); err != nil {
			return nil, fmt.Errorf("entry_ips[%d]: %w", i, err)
		}
		key := strings.ToLower(host)
		if _, dup := seen[key]; dup {
			return nil, fmt.Errorf("entry_ips[%d]: duplicate host %q", i, host)
		}
		seen[key] = struct{}{}

		label := strings.TrimSpace(e.Label)
		if err := validateEntryLabel(label); err != nil {
			return nil, fmt.Errorf("entry_ips[%d]: %w", i, err)
		}
		out = append(out, EntryIP{
			Host:    host,
			Label:   label,
			Enabled: e.Enabled,
		})
	}
	return out, nil
}

func validateEntryHost(host string) error {
	for _, r := range host {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return fmt.Errorf("host %q contains whitespace or control characters", host)
		}
		switch r {
		case ',', '/', '?', '#', '@', '"', '\'', '\\':
			return fmt.Errorf("host %q contains invalid character %q", host, r)
		}
	}
	return nil
}

func validateEntryLabel(label string) error {
	for _, r := range label {
		if unicode.IsControl(r) || r == ',' {
			return fmt.Errorf("label %q contains invalid character", label)
		}
	}
	return nil
}

// EffectiveEntries resolves the active subscription endpoints for a server.
// Full-override semantics: if entry_ips contains at least one enabled entry
// with a non-empty host, those entries are returned in order (replacing
// ssh_host). Otherwise it falls back to sshHost when non-empty.
func EffectiveEntries(sshHost, rawEntryIPs string) []EntryIP {
	parsed := ParseEntryIPs(rawEntryIPs)
	var active []EntryIP
	seen := make(map[string]struct{}, len(parsed))
	for _, e := range parsed {
		if !e.Enabled {
			continue
		}
		h := strings.TrimSpace(e.Host)
		if strings.HasPrefix(h, "[") && strings.HasSuffix(h, "]") {
			h = strings.TrimSpace(h[1 : len(h)-1])
		}
		if h == "" {
			continue
		}
		key := strings.ToLower(h)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		active = append(active, EntryIP{
			Host:    h,
			Label:   strings.TrimSpace(e.Label),
			Enabled: true,
		})
	}
	if len(active) > 0 {
		return active
	}
	h := strings.TrimSpace(sshHost)
	if h == "" {
		return nil
	}
	return []EntryIP{{Host: h, Enabled: true}}
}
