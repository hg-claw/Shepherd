package collector

import (
	"testing"
	"time"

	"github.com/shirou/gopsutil/v3/net"
)

func TestIsPhysicalIface(t *testing.T) {
	phys := []string{"eth0", "ens3", "enp0s3", "eno1"}
	virt := []string{"lo", "docker0", "veth1234", "br-abcdef", "wg0", "tun0", "tap0"}
	for _, n := range phys {
		if !isPhysicalIface(n) {
			t.Errorf("%q should be physical", n)
		}
	}
	for _, n := range virt {
		if isPhysicalIface(n) {
			t.Errorf("%q should be excluded", n)
		}
	}
}

func TestSumPhysical(t *testing.T) {
	stats := []net.IOCountersStat{
		{Name: "lo", BytesRecv: 1000, BytesSent: 1000},
		{Name: "eth0", BytesRecv: 100, BytesSent: 200},
		{Name: "docker0", BytesRecv: 50, BytesSent: 60},
		{Name: "veth9", BytesRecv: 7, BytesSent: 8},
		{Name: "ens3", BytesRecv: 300, BytesSent: 400},
	}
	rx, tx := sumPhysical(stats)
	if rx != 400 || tx != 600 {
		t.Fatalf("got rx=%d tx=%d, want 400/600", rx, tx)
	}
}

func TestNetMeter_SampleStats_PerIfaceBreakdown(t *testing.T) {
	var m NetMeter
	t0 := time.Unix(1000, 0)
	s0 := []net.IOCountersStat{
		{Name: "lo", BytesRecv: 1000, BytesSent: 1000},
		{Name: "eth1", BytesRecv: 500, BytesSent: 200},
		{Name: "eth0", BytesRecv: 1000, BytesSent: 400},
		{Name: "docker0", BytesRecv: 9999, BytesSent: 9999},
	}
	if _, _, _, _, _, ok := m.sampleStats(s0, t0); ok {
		t.Fatal("priming call must return ok=false")
	}

	s1 := []net.IOCountersStat{
		{Name: "lo", BytesRecv: 5000, BytesSent: 5000},
		{Name: "eth1", BytesRecv: 900, BytesSent: 400},
		{Name: "eth0", BytesRecv: 2000, BytesSent: 1000},
		{Name: "docker0", BytesRecv: 19999, BytesSent: 19999},
	}
	rxBps, txBps, rxB, txB, ifaces, ok := m.sampleStats(s1, t0.Add(2*time.Second))
	if !ok {
		t.Fatal("expected ok=true on second sample")
	}
	if rxB != 1400 || txB != 800 || rxBps != 700 || txBps != 400 {
		t.Fatalf("totals: rxBps=%d txBps=%d rxB=%d txB=%d", rxBps, txBps, rxB, txB)
	}
	if len(ifaces) != 2 {
		t.Fatalf("expected 2 physical ifaces, got %+v", ifaces)
	}
	// Sorted by Name: eth0 then eth1.
	if ifaces[0].Name != "eth0" || ifaces[0].RxBps != 500 || ifaces[0].TxBps != 300 || ifaces[0].RxBytes != 2000 || ifaces[0].TxBytes != 1000 {
		t.Fatalf("eth0 mismatch: %+v", ifaces[0])
	}
	if ifaces[1].Name != "eth1" || ifaces[1].RxBps != 200 || ifaces[1].TxBps != 100 || ifaces[1].RxBytes != 900 || ifaces[1].TxBytes != 400 {
		t.Fatalf("eth1 mismatch: %+v", ifaces[1])
	}
}
