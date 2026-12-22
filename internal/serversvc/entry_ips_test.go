package serversvc

import "testing"

func TestNormalizeEntryIPs(t *testing.T) {
	got, err := NormalizeEntryIPs([]EntryIP{
		{Host: " 1.2.3.4 ", Label: " 电信 ", Enabled: true},
		{Host: "[2001:db8::1]", Label: "IPv6", Enabled: true},
		{Host: "cu.example.com", Label: "联通", Enabled: false},
	})
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if len(got) != 3 || got[0].Host != "1.2.3.4" || got[0].Label != "电信" || got[1].Host != "2001:db8::1" {
		t.Fatalf("unexpected normalized entries: %+v", got)
	}

	if _, err := NormalizeEntryIPs([]EntryIP{
		{Host: "1.2.3.4", Enabled: true},
		{Host: "1.2.3.4", Enabled: true},
	}); err == nil {
		t.Error("expected error on duplicate host")
	}
	if _, err := NormalizeEntryIPs([]EntryIP{
		{Host: "1.2.3.4,5.6.7.8", Enabled: true},
	}); err == nil {
		t.Error("expected error on comma in host")
	}
	if _, err := NormalizeEntryIPs([]EntryIP{
		{Host: "1.2.3.4\n", Enabled: true},
	}); err != nil {
		// trailing newline is trimmed by TrimSpace; embedded newline must fail
		t.Errorf("unexpected error on trailing newline: %v", err)
	}
	if _, err := NormalizeEntryIPs([]EntryIP{
		{Host: "1.2.3.4\n5.6.7.8", Enabled: true},
	}); err == nil {
		t.Error("expected error on embedded newline in host")
	}
}

func TestEffectiveEntries(t *testing.T) {
	// Empty entry_ips falls back to ssh_host.
	got := EffectiveEntries("9.9.9.9", "[]")
	if len(got) != 1 || got[0].Host != "9.9.9.9" || got[0].Label != "" {
		t.Fatalf("fallback failed: %+v", got)
	}

	// Enabled entry_ips fully override ssh_host.
	raw := `[{"host":"1.1.1.1","label":"电信","enabled":true},{"host":"2.2.2.2","label":"联通","enabled":true},{"host":"3.3.3.3","label":"停用","enabled":false}]`
	got = EffectiveEntries("9.9.9.9", raw)
	if len(got) != 2 || got[0].Host != "1.1.1.1" || got[0].Label != "电信" || got[1].Host != "2.2.2.2" || got[1].Label != "联通" {
		t.Fatalf("override failed: %+v", got)
	}

	// All disabled falls back to ssh_host.
	got = EffectiveEntries("9.9.9.9", `[{"host":"1.1.1.1","enabled":false}]`)
	if len(got) != 1 || got[0].Host != "9.9.9.9" {
		t.Fatalf("all-disabled fallback failed: %+v", got)
	}

	// Neither configured → nil.
	if got := EffectiveEntries("", "[]"); len(got) != 0 {
		t.Fatalf("expected empty, got %+v", got)
	}
}
