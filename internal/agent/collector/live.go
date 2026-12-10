package collector

import (
	"math"
	"sync"
	"time"

	"github.com/hg-claw/Shepherd/internal/agentapi"
	"github.com/shirou/gopsutil/v3/cpu"
	"github.com/shirou/gopsutil/v3/load"
	"github.com/shirou/gopsutil/v3/mem"
)

// LiveSampler collects ~1s live system + network metrics for real-time fan-out
// and server-side time-bucketed recording.
//
// It keeps its own CPU counter delta (rather than calling gopsutil's
// package-global cpu.Percent(0, false)) so it never interferes with the 30s
// Collector, and caches slow-moving/heavier counters (TCP every 5s, Disks
// every 10s) to keep 1s reporting overhead negligible.
type LiveSampler struct {
	mu           sync.Mutex
	netMeter     NetMeter
	hasCPU       bool
	prevCPUTotal float64
	prevCPUIdle  float64

	lastTCPAt   time.Time
	cachedTCP   int
	lastDiskAt  time.Time
	cachedDisks []agentapi.Disk
	cachedDPct  []float64
}

func cpuTotalAndIdle(t cpu.TimesStat) (total, idle float64) {
	total = t.User + t.System + t.Idle + t.Nice + t.Iowait + t.Irq + t.Softirq + t.Steal + t.Guest + t.GuestNice
	idle = t.Idle + t.Iowait
	return total, idle
}

// computeCPUPct computes utilization percentage [0, 100] from consecutive CPU
// time counters. Returns ok=false on the priming call or non-advancing clock.
func computeCPUPct(prevTotal, prevIdle, curTotal, curIdle float64) (float64, bool) {
	dt := curTotal - prevTotal
	if dt <= 0 {
		return 0, false
	}
	busy := dt - (curIdle - prevIdle)
	pct := (busy / dt) * 100
	if math.IsNaN(pct) || pct < 0 {
		pct = 0
	} else if pct > 100 {
		pct = 100
	}
	return pct, true
}

// Sample captures one real-time frame. Returns ok=false on the priming call
// while netMeter establishes its first baseline.
func (l *LiveSampler) Sample() (agentapi.LiveNetSample, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now().UTC()
	rx, tx, _, _, ifaces, netOK := l.netMeter.SampleWithIfaces()

	var cpuPctPtr *float64
	if times, err := cpu.Times(false); err == nil && len(times) > 0 {
		curTotal, curIdle := cpuTotalAndIdle(times[0])
		if l.hasCPU {
			if p, ok := computeCPUPct(l.prevCPUTotal, l.prevCPUIdle, curTotal, curIdle); ok {
				cpuPctPtr = &p
			}
		}
		l.prevCPUTotal, l.prevCPUIdle, l.hasCPU = curTotal, curIdle, true
	}

	if !netOK {
		return agentapi.LiveNetSample{}, false
	}

	out := agentapi.LiveNetSample{
		TS:        now,
		RxBps:     rx,
		TxBps:     tx,
		NetIfaces: ifaces,
		CPUPct:    cpuPctPtr,
	}

	if v, err := mem.VirtualMemory(); err == nil && v != nil {
		used := int64(v.Used)
		total := int64(v.Total)
		out.MemUsed = &used
		out.MemTotal = &total
		if total > 0 {
			mp := float64(used) / float64(total) * 100
			out.MemPct = &mp
		}
	}

	if la, err := load.Avg(); err == nil && la != nil {
		l1, l5, l15 := la.Load1, la.Load5, la.Load15
		out.Load1 = &l1
		out.Load5 = &l5
		out.Load15 = &l15
	}

	if l.lastTCPAt.IsZero() || now.Sub(l.lastTCPAt) >= 5*time.Second {
		l.cachedTCP = countEstablished()
		l.lastTCPAt = now
	}
	tcp := l.cachedTCP
	out.TCPConn = &tcp

	if l.lastDiskAt.IsZero() || now.Sub(l.lastDiskAt) >= 10*time.Second {
		if disks, err := Disks(); err == nil {
			l.cachedDisks = disks
			l.cachedDPct = make([]float64, 0, len(disks))
			for _, d := range disks {
				if d.Total > 0 {
					l.cachedDPct = append(l.cachedDPct, float64(d.Used)/float64(d.Total)*100)
				}
			}
		}
		l.lastDiskAt = now
	}
	if len(l.cachedDisks) > 0 {
		out.Disks = append([]agentapi.Disk(nil), l.cachedDisks...)
		out.DisksPct = append([]float64(nil), l.cachedDPct...)
	}

	return out, true
}
