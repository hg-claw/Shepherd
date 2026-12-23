package singbox

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/hg-claw/Shepherd/internal/plugins"
)

func TestGenerateSnellV6LuckyPSK_ASCIIAndPopcount(t *testing.T) {
	for _, tc := range []struct {
		profile string
		length  int
	}{
		{SnellV6PSKProfileASCII, 48},
		{SnellV6PSKProfileASCII, 32},
		{SnellV6PSKProfilePopcount, 48},
		{SnellV6PSKProfilePopcount, 32},
	} {
		res, err := GenerateSnellV6LuckyPSK(context.Background(), tc.profile, tc.length, defaultSnellV6PSKMaxAttempts)
		if err != nil {
			t.Fatalf("GenerateSnellV6LuckyPSK(%s, %d): %v", tc.profile, tc.length, err)
		}
		if len(res.PSK) != tc.length {
			t.Fatalf("got len=%d want %d", len(res.PSK), tc.length)
		}
		for i := 0; i < len(res.PSK); i++ {
			c := res.PSK[i]
			isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
			if !isAlphaNum {
				t.Fatalf("non-alphanumeric char %q in psk %q", c, res.PSK)
			}
		}
		prof := newSnellV6Profile([]byte(res.PSK))
		if !prof.prefilter(tc.profile) {
			t.Fatalf("generated PSK %q failed prefilter(%s)", res.PSK, tc.profile)
		}
		t.Logf("profile=%s length=%d attempts=%d duration=%dms", res.Profile, res.Length, res.Attempts, res.DurationMs)
	}
}

func TestVerifySnellV6LuckyPSK_KnownVectors(t *testing.T) {
	if !VerifySnellV6LuckyPSK("nwO8hxaENVegWib07ItkQAyVrEYV9W5tcZUG3CBUJ2omcFhm", SnellV6PSKProfileASCII) {
		t.Fatal("expected known ascii lucky PSK to pass verification")
	}
	if !VerifySnellV6LuckyPSK("JCryGPOVawv7bbYeGhyo4POp1wSRnPfmCKHLvWOgDsZE0NdQ", SnellV6PSKProfilePopcount) {
		t.Fatal("expected known popcount lucky PSK to pass verification")
	}
	if VerifySnellV6LuckyPSK("plain-non-lucky-psk-value-1234", SnellV6PSKProfileASCII) {
		t.Fatal("expected arbitrary PSK to fail ascii verification")
	}
	if VerifySnellV6LuckyPSK("short", SnellV6PSKProfileASCII) {
		t.Fatal("expected <12-byte PSK to fail verification")
	}
}

func TestPostSnellV6LuckyPSKRoute(t *testing.T) {
	mux := http.NewServeMux()
	registerRoutes(mux, plugins.Deps{})

	// Default body (empty) -> ascii 48.
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/snell-v6/lucky-psk", nil))
	if w.Code != 200 {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var res SnellV6LuckyPSKResult
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if res.Profile != SnellV6PSKProfileASCII || res.Length != 48 || len(res.PSK) != 48 {
		t.Fatalf("unexpected result: %+v", res)
	}

	// Explicit popcount 32.
	var buf bytes.Buffer
	_ = json.NewEncoder(&buf).Encode(map[string]any{"profile": "popcount", "length": 32})
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/snell-v6/lucky-psk", &buf))
	if w.Code != 200 {
		t.Fatalf("expected 200 for popcount 32, got %d: %s", w.Code, w.Body.String())
	}
	res = SnellV6LuckyPSKResult{}
	_ = json.Unmarshal(w.Body.Bytes(), &res)
	if res.Profile != SnellV6PSKProfilePopcount || res.Length != 32 || len(res.PSK) != 32 {
		t.Fatalf("unexpected popcount result: %+v", res)
	}

	// Invalid profile -> 400.
	buf.Reset()
	_ = json.NewEncoder(&buf).Encode(map[string]any{"profile": "bogus"})
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("POST", "/snell-v6/lucky-psk", &buf))
	if w.Code != 400 {
		t.Fatalf("expected 400 for invalid profile, got %d", w.Code)
	}
}
