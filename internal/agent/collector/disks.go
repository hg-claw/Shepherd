package collector

import (
	"strings"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	"github.com/shirou/gopsutil/v3/disk"
)

var skipFS = map[string]struct{}{
	"tmpfs": {}, "devtmpfs": {}, "squashfs": {}, "overlay": {}, "proc": {}, "sysfs": {},
	"cgroup": {}, "cgroup2": {}, "autofs": {}, "ramfs": {}, "devpts": {}, "mqueue": {},
	"fusectl": {}, "nsfs": {}, "fuse.lxcfs": {}, "tracefs": {}, "debugfs": {},
	"securityfs": {}, "bpf": {}, "pstore": {}, "efivarfs": {}, "configfs": {},
}

func Disks() ([]agentapi.Disk, error) {
	parts, err := disk.Partitions(false)
	if err != nil {
		return nil, err
	}
	// Deduplicate by underlying device (bind mounts & btrfs subvolumes share a
	// device), preferring "/" or the shortest mountpoint per block device.
	byDev := make(map[string]agentapi.Disk, len(parts))
	order := make([]string, 0, len(parts))
	for _, p := range parts {
		if _, skip := skipFS[strings.ToLower(p.Fstype)]; skip {
			continue
		}
		u, err := disk.Usage(p.Mountpoint)
		if err != nil || u.Total == 0 {
			continue
		}
		d := agentapi.Disk{Mount: p.Mountpoint, Used: int64(u.Used), Total: int64(u.Total)}
		key := p.Device
		if key == "" {
			key = p.Mountpoint
		}
		if cur, exists := byDev[key]; exists {
			if cur.Mount != "/" && (d.Mount == "/" || len(d.Mount) < len(cur.Mount)) {
				byDev[key] = d
			}
			continue
		}
		byDev[key] = d
		order = append(order, key)
	}
	out := make([]agentapi.Disk, 0, len(order))
	for _, k := range order {
		out = append(out, byDev[k])
	}
	return out, nil
}
