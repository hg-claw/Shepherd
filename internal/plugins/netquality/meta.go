package netquality

import "github.com/hg-claw/Shepherd/internal/plugins"

func meta() plugins.Meta {
	return plugins.Meta{
		ID:          "netquality",
		Name:        "Network Quality",
		Description: "Periodic TCPing/ICMP probes from each server to dynamically synced zstaticcdn.com three-network nodes and custom targets, with history and rollups.",
		Icon:        "activity",
		Category:    "network",
		HostAware:   true,
	}
}
