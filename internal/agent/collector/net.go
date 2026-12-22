package collector

import (
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	psnet "github.com/shirou/gopsutil/v3/net"
)

// isPhysicalIface reports whether name is a real uplink interface (not loopback
// or a virtual/container/VPN device). Cumulative traffic and the live rate both
// use this so container/VPN bytes aren't double-counted (counted on both the
// virtual device and the physical NIC).
func isPhysicalIface(name string) bool {
	if name == "lo" || name == "lo0" {
		return false
	}
	for _, p := range []string{
		"docker", "veth", "br-", "wg", "tun", "tap",
		"tailscale", "podman", "cni", "flannel", "cilium", "cali",
		"virbr", "utun", "zt", "lxc", "lxdbr", "incusbr", "kube-ipvs",
		"dummy", "sit", "gre", "ip6tnl", "vxlan", "geneve",
		"awdl", "llw", "anpi", "gif", "stf", "bridge",
	} {
		if strings.HasPrefix(name, p) {
			return false
		}
	}
	return true
}

// sumPhysical sums recv/sent bytes across physical interfaces only.
func sumPhysical(stats []psnet.IOCountersStat) (rx, tx uint64) {
	for _, s := range stats {
		if !isPhysicalIface(s.Name) {
			continue
		}
		rx += s.BytesRecv
		tx += s.BytesSent
	}
	return rx, tx
}

// activeUpIfaces returns the set of non-loopback interfaces currently flagged
// UP. Returns nil if the OS query fails (caller falls back to name filtering).
func activeUpIfaces() map[string]struct{} {
	ifaces, err := net.Interfaces()
	if err != nil || len(ifaces) == 0 {
		return nil
	}
	up := make(map[string]struct{}, len(ifaces))
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagLoopback != 0 {
			continue
		}
		if ifc.Flags&net.FlagUp == 0 {
			continue
		}
		up[ifc.Name] = struct{}{}
	}
	return up
}

type ifacePrev struct {
	rx uint64
	tx uint64
}

type NetMeter struct {
	mu          sync.Mutex
	prevByIface map[string]ifacePrev
	prevTS      time.Time
	primed      bool
}

// Sample returns the rx/tx bytes-per-second AND the exact per-interval byte
// delta since the last call, summed across physical interfaces. The first call
// primes counters and returns ok=false.
func (m *NetMeter) Sample() (rxBps, txBps, rxBytes, txBytes int64, ok bool) {
	rxBps, txBps, rxBytes, txBytes, _, ok = m.SampleWithIfaces()
	return rxBps, txBps, rxBytes, txBytes, ok
}

// SampleWithIfaces behaves like Sample and additionally returns per-NIC live
// rates and cumulative byte counters for every active physical interface,
// sorted by interface name.
func (m *NetMeter) SampleWithIfaces() (rxBps, txBps, rxBytes, txBytes int64, ifaces []agentapi.NetIface, ok bool) {
	stats, err := psnet.IOCounters(true)
	if err != nil {
		return 0, 0, 0, 0, nil, false
	}
	if up := activeUpIfaces(); up != nil {
		filtered := make([]psnet.IOCountersStat, 0, len(stats))
		for _, s := range stats {
			if _, ok := up[s.Name]; ok {
				filtered = append(filtered, s)
			}
		}
		stats = filtered
	}
	return m.sampleStats(stats, time.Now())
}

// sampleStats is the pure, clock-injected core of SampleWithIfaces.
// Aggregate deltas are computed by summing per-interface deltas (never by
// subtracting aggregate totals) so NIC hotplug, removal, or counter reset on
// one interface cannot inject spurious spikes or corrupt cumulative traffic.
func (m *NetMeter) sampleStats(stats []psnet.IOCountersStat, now time.Time) (rxBps, txBps, rxBytes, txBytes int64, ifaces []agentapi.NetIface, ok bool) {
	m.mu.Lock()
	defer m.mu.Unlock()

	curByIface := make(map[string]ifacePrev, len(stats))
	for _, s := range stats {
		if !isPhysicalIface(s.Name) {
			continue
		}
		curByIface[s.Name] = ifacePrev{rx: s.BytesRecv, tx: s.BytesSent}
	}

	if !m.primed {
		m.prevByIface, m.prevTS, m.primed = curByIface, now, true
		return 0, 0, 0, 0, nil, false
	}
	dt := now.Sub(m.prevTS).Seconds()
	if dt <= 0 {
		return 0, 0, 0, 0, nil, false
	}

	var totalDRx, totalDTx uint64
	ifaces = make([]agentapi.NetIface, 0, len(curByIface))
	for name, cur := range curByIface {
		var dRx, dTx uint64
		if prev, had := m.prevByIface[name]; had {
			if cur.rx >= prev.rx {
				dRx = cur.rx - prev.rx
			}
			if cur.tx >= prev.tx {
				dTx = cur.tx - prev.tx
			}
		}
		totalDRx += dRx
		totalDTx += dTx
		ifaces = append(ifaces, agentapi.NetIface{
			Name:    name,
			RxBps:   int64(float64(dRx) / dt),
			TxBps:   int64(float64(dTx) / dt),
			RxBytes: cur.rx,
			TxBytes: cur.tx,
		})
	}
	sort.Slice(ifaces, func(i, j int) bool { return ifaces[i].Name < ifaces[j].Name })

	m.prevByIface, m.prevTS = curByIface, now
	return int64(float64(totalDRx) / dt), int64(float64(totalDTx) / dt), int64(totalDRx), int64(totalDTx), ifaces, true
}
