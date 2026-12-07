package collector

import (
	"math"
	"testing"
)

func TestComputeCPUPct(t *testing.T) {
	pct, ok := computeCPUPct(100, 80, 200, 155)
	if !ok {
		t.Fatal("expected ok=true")
	}
	// dt=100, idle delta=75 -> busy=25 -> 25%
	if math.Abs(pct-25.0) > 0.001 {
		t.Fatalf("got %.3f, want 25.0", pct)
	}
	if _, ok := computeCPUPct(100, 80, 100, 80); ok {
		t.Fatal("expected ok=false when total does not advance")
	}
}
