package netquality

import (
	"context"
	"time"

	"github.com/jmoiron/sqlx"
)

// builtinOverseasTargets is the curated set of overseas connectivity anchors
// kept alongside zstaticcdn.com's mainland-China ISP catalog. Dedicated-line
// (IEPL/IPLC/CN2) and overseas nodes rely on these to measure international
// reachability.
//
// Each entry uses a long-lived public IP (never a hostname) to eliminate DNS
// lookup jitter. The original six anchors (1.1.1.1, 9.9.9.9, 208.67.222.222,
// 203.80.96.10, 210.132.100.101, 165.21.83.88) keep their exact hosts so
// historical samples join seamlessly across upgrades.
var builtinOverseasTargets = []syncedTarget{
	{ISP: "overseas", Region: "Hong Kong", Label: "HK PCCW", Host: "203.80.96.10", DefaultEnabled: true},
	{ISP: "overseas", Region: "Taiwan", Label: "TW HiNet", Host: "168.95.1.1", DefaultEnabled: true},
	{ISP: "overseas", Region: "Japan", Label: "NTT Comms JP", Host: "210.132.100.101", DefaultEnabled: true},
	{ISP: "overseas", Region: "Singapore", Label: "Singapore Singtel", Host: "165.21.83.88", DefaultEnabled: true},
	{ISP: "overseas", Region: "Korea", Label: "KR KT", Host: "168.126.63.1", DefaultEnabled: true},
	{ISP: "overseas", Region: "US", Label: "OpenDNS US", Host: "208.67.222.222", DefaultEnabled: true},
	{ISP: "overseas", Region: "Global", Label: "Cloudflare 1.1.1.1", Host: "1.1.1.1", DefaultEnabled: true},
	{ISP: "overseas", Region: "Global", Label: "Quad9 9.9.9.9", Host: "9.9.9.9", DefaultEnabled: true},
}

// seedOverseasTargets inserts any missing built-in overseas anchors without
// modifying existing rows (so operator disable toggles and custom labels are
// preserved). Called on OnEnable and as a fallback when zstaticcdn.com is
// temporarily unreachable.
func seedOverseasTargets(ctx context.Context, db *sqlx.DB, now time.Time) error {
	if db == nil {
		return nil
	}
	for _, t := range builtinOverseasTargets {
		if _, err := db.ExecContext(ctx, `
			INSERT INTO netquality_targets
			  (source, isp, region, label, host, enabled, created_at)
			VALUES ('builtin', $1, $2, $3, $4, $5, $6)
			ON CONFLICT (source, host) DO NOTHING`,
			t.ISP, t.Region, t.Label, t.Host, t.DefaultEnabled, now); err != nil {
			return err
		}
	}
	return nil
}
