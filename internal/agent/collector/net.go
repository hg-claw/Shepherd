package collector

import (
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	"github.com/shirou/gopsutil/v3/net"
)

// isPhysicalIface reports whether name is a real uplink interface (not loopback
// or a virtual/container/VPN device). Cumulative traffic and the live rate both
// use this so container/VPN bytes aren't double-counted (counted on both the
// virtual device and the physical NIC).
func isPhysicalIface(name string) bool {
	if name == "lo" {
		return false
	}
	for _, p := range []string{"docker", "veth", "br-", "wg", "tun", "tap"} {
		if strings.HasPrefix(name, p) {
			return false
		}
	}
	return true
}

// sumPhysical sums recv/sent bytes across physical interfaces only.
func sumPhysical(stats []net.IOCountersStat) (rx, tx uint64) {
	for _, s := range stats {
		if !isPhysicalIface(s.Name) {
			continue
		}
		rx += s.BytesRecv
		tx += s.BytesSent
	}
	return rx, tx
}

type ifacePrev struct {
	rx uint64
	tx uint64
}

type NetMeter struct {
	mu          sync.Mutex
	prevRx      uint64
	prevTx      uint64
	prevByIface map[string]ifacePrev
	prevTS      time.Time
	primed      bool
}

// Sample returns the rx/tx bytes-per-second AND the exact per-interval byte
// delta since the last call, summed across physical interfaces. The first call
// primes counters and returns ok=false. On counter reset/wrap it re-primes and
// returns ok=false (caller drops the tick — no spurious accumulation).
func (m *NetMeter) Sample() (rxBps, txBps, rxBytes, txBytes int64, ok bool) {
	rxBps, txBps, rxBytes, txBytes, _, ok = m.SampleWithIfaces()
	return rxBps, txBps, rxBytes, txBytes, ok
}

// SampleWithIfaces behaves like Sample and additionally returns per-NIC live
// rates and cumulative byte counters for every physical interface, sorted by
// interface name.
func (m *NetMeter) SampleWithIfaces() (rxBps, txBps, rxBytes, txBytes int64, ifaces []agentapi.NetIface, ok bool) {
	stats, err := net.IOCounters(true)
	if err != nil {
		return 0, 0, 0, 0, nil, false
	}
	return m.sampleStats(stats, time.Now())
}

// sampleStats is the pure, clock-injected core of SampleWithIfaces.
func (m *NetMeter) sampleStats(stats []net.IOCountersStat, now time.Time) (rxBps, txBps, rxBytes, txBytes int64, ifaces []agentapi.NetIface, ok bool) {
	m.mu.Lock()
	defer m.mu.Unlock()

	rx, tx := sumPhysical(stats)
	curByIface := make(map[string]ifacePrev, len(stats))
	for _, s := range stats {
		if !isPhysicalIface(s.Name) {
			continue
		}
		curByIface[s.Name] = ifacePrev{rx: s.BytesRecv, tx: s.BytesSent}
	}

	if !m.primed {
		m.prevRx, m.prevTx, m.prevByIface, m.prevTS, m.primed = rx, tx, curByIface, now, true
		return 0, 0, 0, 0, nil, false
	}
	dt := now.Sub(m.prevTS).Seconds()
	if dt <= 0 {
		return 0, 0, 0, 0, nil, false
	}
	if rx < m.prevRx || tx < m.prevTx {
		m.prevRx, m.prevTx, m.prevByIface, m.prevTS = rx, tx, curByIface, now
		return 0, 0, 0, 0, nil, false
	}

	dRx := rx - m.prevRx
	dTx := tx - m.prevTx

	ifaces = make([]agentapi.NetIface, 0, len(curByIface))
	for name, cur := range curByIface {
		var iRxBps, iTxBps int64
		if prev, had := m.prevByIface[name]; had && cur.rx >= prev.rx && cur.tx >= prev.tx {
			iRxBps = int64(float64(cur.rx-prev.rx) / dt)
			iTxBps = int64(float64(cur.tx-prev.tx) / dt)
		}
		ifaces = append(ifaces, agentapi.NetIface{
			Name:    name,
			RxBps:   iRxBps,
			TxBps:   iTxBps,
			RxBytes: cur.rx,
			TxBytes: cur.tx,
		})
	}
	sort.Slice(ifaces, func(i, j int) bool { return ifaces[i].Name < ifaces[j].Name })

	m.prevRx, m.prevTx, m.prevByIface, m.prevTS = rx, tx, curByIface, now
	return int64(float64(dRx) / dt), int64(float64(dTx) / dt), int64(dRx), int64(dTx), ifaces, true
}
