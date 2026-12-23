package singbox

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/bits"
	mrand "math/rand/v2"
	"net/http"
	"strings"
	"time"

	"golang.org/x/crypto/blake2b"
)

const (
	SnellV6PSKProfileASCII    = "ascii"
	SnellV6PSKProfilePopcount = "popcount"

	defaultSnellV6PSKLength      = 48
	defaultSnellV6PSKMaxAttempts = 500_000
	snellV6MaxPad                = 730
	snellV6ProbePacketLimit      = 1440
	snellV6ProbeRounds           = 20

	snellV6Gamma  uint64 = 0x9E3779B97F4A7C15
	snellV6Domain uint64 = 0xD6E8FEB86659FD93
)

var (
	snellV6Seed = [24]byte{
		0x8d, 0x41, 0xa7, 0x13, 0x5c, 0xe2, 0x09, 0xbb,
		0x70, 0x2f, 0xd6, 0x94, 0x33, 0x18, 0xc0, 0x6e,
		0x4a, 0x91, 0x25, 0xfd, 0xb8, 0x03, 0x77, 0xac,
	}
	snellV6Alphabet  = []byte("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
	snellV6Rotations = [128]byte{
		0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80,
		0x03, 0x05, 0x09, 0x11, 0x21, 0x41, 0x81, 0x06, 0x0a, 0x12, 0x22, 0x42, 0x82, 0x0c, 0x18, 0x24,
		0x07, 0x0b, 0x13, 0x23, 0x43, 0x83, 0x0d, 0x19, 0x31, 0x61, 0xc1, 0x0e, 0x1c, 0x38, 0x70, 0xe0,
		0x0f, 0x17, 0x27, 0x47, 0x87, 0x1b, 0x33, 0x63, 0xc3, 0x1d, 0x39, 0x71, 0xe1, 0x3c, 0x78, 0xf0,
		0xf8, 0xf4, 0xec, 0xdc, 0xbc, 0x7c, 0xf2, 0xe6, 0xce, 0x9e, 0x3e, 0xf1, 0xe3, 0xc7, 0x8f, 0x1f,
		0xfc, 0xfa, 0xf6, 0xee, 0xde, 0xbe, 0x7e, 0xf9, 0xf5, 0xed, 0xdd, 0xbd, 0x7d, 0xf3, 0xe7, 0xdb,
		0xfe, 0xfd, 0xfb, 0xf7, 0xef, 0xdf, 0xbf, 0x7f, 0xfe, 0xfd, 0xfb, 0xf7, 0xef, 0xdf, 0xbf, 0x7f,
	}
)

// SnellV6LuckyPSKResult describes a generated Snell v6 Lucky PSK.
type SnellV6LuckyPSKResult struct {
	PSK        string `json:"psk"`
	Profile    string `json:"profile"`
	Length     int    `json:"length"`
	Attempts   int    `json:"attempts"`
	DurationMs int64  `json:"duration_ms"`
}

func snellMix64(x uint64) uint64 {
	x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9
	x = (x ^ (x >> 27)) * 0x94D049BB133111EB
	return x ^ (x >> 31)
}

func snellPRF(ns, label, seq, domain uint64) uint32 {
	x := ns ^
		(label * snellV6Gamma) ^
		(seq*0xE7037ED1A0B428DB + 0x8F3907F7B2B80C35) ^
		(domain*0x589965CC75374CC3 + 0x33A213EC50FFE2E9)
	y := snellMix64(x)
	return uint32(y ^ (y >> 32))
}

func snellPick(ns, label uint64, low, high int, domain, seq uint64) int {
	span := uint32(high - low + 1)
	return low + int(snellPRF(ns, label, seq, domain)%span)
}

type snellV6SaltSlot struct {
	slot int
	mask byte
}

type snellV6Record struct {
	prefix    []byte
	padding   []byte
	cipherLen int
}

type snellV6Profile struct {
	root      uint64
	profile   uint64
	prefix    uint64
	mix       uint64
	write     uint64
	generator uint32

	g1, g2, total  int
	bitMin, bitMax int
	padMin, padMax int

	firstCap   int
	prefixMin  int
	prefixMax  int
	mixMode    int
	mixRounds  int
	mixStride  int
	mixBase    int
	mixBlock   int
	saltBlock  []byte
	saltSlots  [16]snellV6SaltSlot
}

func newSnellV6Profile(key []byte) snellV6Profile {
	var buf [24 + 64]byte
	var input []byte
	if len(key) <= 64 {
		copy(buf[:24], snellV6Seed[:])
		copy(buf[24:], key)
		input = buf[:24+len(key)]
	} else {
		input = make([]byte, 24+len(key))
		copy(input[:24], snellV6Seed[:])
		copy(input[24:], key)
	}
	words := blake2b.Sum256(input)
	a := binary.LittleEndian.Uint64(words[0:8])
	b := binary.LittleEndian.Uint64(words[8:16])
	c := binary.LittleEndian.Uint64(words[16:24])
	d := binary.LittleEndian.Uint64(words[24:32])

	p := snellV6Profile{
		root: a ^ (b + snellV6Gamma) ^ bits.RotateLeft64(c, 17) ^ bits.RotateLeft64(d, -11),
	}
	p.profile = p.namespace(5, 0xB46C2E7D9A1538F1)
	p.generator = snellPRF(p.profile, 6, 0, 0) & 3
	return p
}

func (p *snellV6Profile) namespace(label, seed uint64) uint64 {
	return snellMix64(p.root ^ (label * snellV6Domain) ^ (seed + 0xA0761D6478BD642F))
}

func (p *snellV6Profile) rotation(seq uint64) int {
	percent := snellPick(p.prefix, 1, p.bitMin, p.bitMax, 0, seq)
	return (percent*8 + 50) / 100
}

func (p *snellV6Profile) prefilter(kind string) bool {
	wantGen := uint32(0)
	if kind == SnellV6PSKProfileASCII {
		wantGen = 1
	}
	if p.generator != wantGen {
		return false
	}
	ns := p.profile
	p.prefix = p.namespace(0, 0x5D9217C083E64AB9)
	if kind == SnellV6PSKProfileASCII {
		p.g1 = snellPick(ns, 6, 24, 128, 1, 0)
		p.g2 = snellPick(ns, 6, 16, 96, 2, 0)
		p.total = p.g1 + p.g2 + snellPick(ns, 6, 16, 96, 3, 0)
		full := 256 / p.total
		tail := 256 % p.total
		if full*p.g1+min(tail, p.g1) < 200 {
			return false
		}
	} else {
		p.bitMin = snellPick(ns, 12, 24, 41, 0, 0)
		p.bitMax = snellPick(ns, 13, 58, 76, 0, 0)
		salt := p.rotation(0xFFFFFFFF)
		first := p.rotation(0)
		if max(salt, first) > 2 && min(salt, first) < 6 {
			return false
		}
	}
	p.padMin = snellPick(ns, 7, 24, 160, 0, 0)
	p.padMax = min(p.padMin+snellPick(ns, 8, 160, 960, 0, 0), snellV6MaxPad)
	if p.padMax < 350 {
		return false
	}
	p.mix = p.namespace(16, 0xC9F4260B7D1E835A)
	p.prepareSalt()
	if kind != SnellV6PSKProfileASCII {
		return true
	}
	if len(p.saltBlock) < 6 {
		return false
	}
	for _, s := range p.saltSlots {
		if s.slot < 6 {
			return false
		}
	}
	for i := 0; i < 6; i++ {
		if p.saltBlock[i] < 32 || p.saltBlock[i] > 126 {
			return false
		}
	}
	return true
}

func (p *snellV6Profile) prepare() {
	p.write = p.namespace(28, 0x917B3C48E6A205D4)
	chunk := p.namespace(21, 0x62D0B5E19C4A783F)
	initial := snellPick(chunk, 22, 512, 1460, 0, 0)
	p.firstCap = min(initial, snellPick(chunk, 22, 256, 768, 0xF17C, 0))
	if snellPRF(chunk, 21, 0, 0)%3 == 2 {
		jitter := min(snellPick(chunk, 25, 16, 192, 0, 0), 182)
		p.firstCap = min(p.firstCap, initial+snellPick(chunk, 39, -jitter, jitter, uint64(initial), 0))
	}
	p.prefixMin = snellPick(p.prefix, 14, 8, 80, 0, 0)
	p.prefixMax = min(p.prefixMin+snellPick(p.prefix, 15, 16, 160, 0, 0), 128)
	p.mixMode = int(snellPRF(p.mix, 16, 0, 0) % 3)
	p.mixRounds = snellPick(p.mix, 17, 1, 3, 0, 0)
	p.mixStride = snellPick(p.mix, 18, 2, 13, 0, 0)
	p.mixBase = snellPick(p.mix, 19, 0, 15, 0, 0)
	p.mixBlock = snellPick(p.mix, 20, 8, 64, 0, 0)
}

func (p *snellV6Profile) prepareSalt() {
	ns := p.namespace(3, 0x3E8A91B52740F6CD)
	lo := snellPick(p.prefix, 14, 16, 96, 0x7053, 0)
	hi := min(lo+snellPick(p.prefix, 15, 16, 160, 0x7053, 0), 128)
	length := 16 + snellPick(p.prefix, 33, lo, hi, 0x7053, 0)
	perm := make([]int, length)
	for i := range perm {
		perm[i] = i
	}
	rounds := snellPick(p.mix, 17, 1, 4, 0x51A7, 0)
	stride := snellPick(p.mix, 18, 17, 251, 0x51A7, 0)
	permNS := ns ^ 0xDAA66D2C7DDF743F
	for r := 0; r < rounds; r++ {
		for i := 0; i < length; i++ {
			j := i + int(snellPRF(permNS, 0, uint64(0x51A7+r), uint64(i))%uint32(length-i))
			perm[i], perm[j] = perm[j], perm[i]
		}
	}
	p.saltBlock = p.padding(0xFFFFFFFF, length)
	for i := 0; i < 16; i++ {
		mask := byte((uint64(i)*uint64(stride) ^ uint64(snellPRF(ns, 2, 0x51A7, uint64(i)))) & 0xFF)
		p.saltSlots[i] = snellV6SaltSlot{slot: perm[i], mask: mask}
	}
}

func (p *snellV6Profile) padding(seq uint64, size int) []byte {
	seed := p.prefix ^
		(seq*snellV6Domain + 0xB57DE1F3F82CB33F) ^
		(uint64(size)*0x165667B19E3779F9 + 0x0D4CD3E7B14A36D7)
	data := make([]byte, size)
	for off := 0; off < size; off += 8 {
		seed += snellV6Gamma
		w := snellMix64(seed)
		if off+8 <= size {
			binary.LittleEndian.PutUint64(data[off:off+8], w)
		} else {
			var tail [8]byte
			binary.LittleEndian.PutUint64(tail[:], w)
			copy(data[off:], tail[:size-off])
		}
	}
	if p.generator == 1 {
		for i, val := range data {
			bucket := int(val) % p.total
			switch {
			case bucket < p.g1:
				data[i] = 32 + byte(int(byte(int(val)+i))%95)
			case bucket < p.g1+p.g2:
				data[i] = 128 + ((val ^ byte(i)) & 63)
			default:
				data[i] = 192 + (byte(int(val)+i*7) & 63)
			}
		}
	} else {
		row := 16 * p.rotation(seq)
		for i, val := range data {
			raw := byte(int(val) + i)
			tv := snellV6Rotations[row+int((raw^val)&15)]
			rot := int((raw ^ (val >> 4)) & 7)
			data[i] = bits.RotateLeft8(tv, rot)
		}
	}
	return data
}

func (p *snellV6Profile) writeTarget(seq uint64, frame int) int {
	if frame >= 1460 {
		return frame
	}
	ns := p.write
	target := snellPick(ns, 31, 360, 1460, seq, 0)
	if snellPRF(ns, 28, 0, 0)%3 == 2 {
		jitter := snellPick(ns, 32, 8, 96, 0, 0)
		target += snellPick(ns, 36, -jitter, jitter, 0, seq)
	}
	spread := min(snellV6MaxPad, (frame*snellPick(ns, 28, 8, 48, 0x504C, 0))/100)
	if snellPRF(ns, 35, seq, uint64(spread))&1 != 0 {
		if target > spread/2 {
			target -= spread / 2
		}
	} else {
		target += spread
	}
	for target < frame {
		bucket := uint64(snellPRF(ns, 37, seq, uint64(target)) % 8)
		nextLen := snellPick(ns, 30, 320, 1460, bucket, 0)
		if nextLen > target {
			target = nextLen
		} else {
			target += p.padMax
		}
	}
	return target
}

func (p *snellV6Profile) record(seq uint64, size int) snellV6Record {
	saltLen := 0
	if seq == 0 {
		saltLen = len(p.saltBlock)
	}
	prefixLen := snellPick(p.prefix, 33, p.prefixMin, p.prefixMax, 0, seq)
	padLen := snellPick(p.prefix, 34, p.padMin, p.padMax, uint64(size), seq)
	frame := saltLen + prefixLen + 23 + padLen + size + 16
	padLen += min(p.writeTarget(seq, frame)-frame, snellV6MaxPad)
	if seq == 0 {
		threshold := max(((size+55)*25+74)/75, 192)
		padLen = max(padLen, threshold-(saltLen-16)-prefixLen)
	}
	return snellV6Record{
		prefix:    p.padding(seq, prefixLen),
		padding:   p.padding(seq, padLen),
		cipherLen: size + 16,
	}
}

func (p *snellV6Profile) mixPayload(seq uint64, pad, cipher []byte) {
	n := min(len(pad), len(cipher))
	for r := 0; r < p.mixRounds; r++ {
		if p.mixMode == 1 {
			block := p.mixBlock
			for start := (r & 1) * block; start <= n-block; start += 2 * block {
				for k := 0; k < block; k++ {
					pad[start+k], cipher[start+k] = cipher[start+k], pad[start+k]
				}
			}
		} else {
			stride := p.mixStride + r
			offset := p.mixBase
			if p.mixMode == 2 {
				offset += int(snellPRF(p.mix, 3, seq, uint64(r)))
			}
			for idx := offset % stride; idx < n; idx += stride {
				pad[idx], cipher[idx] = cipher[idx], pad[idx]
			}
		}
	}
}

func (p *snellV6Profile) records(size int) []snellV6Record {
	first := min(size, p.firstCap)
	recs := make([]snellV6Record, 0, 2)
	recs = append(recs, p.record(0, first))
	if size > first {
		recs = append(recs, p.record(1, size-first))
	}
	return recs
}

func fillChaChaBytes(rng *mrand.ChaCha8, dst []byte) {
	off := 0
	for off+8 <= len(dst) {
		binary.LittleEndian.PutUint64(dst[off:off+8], rng.Uint64())
		off += 8
	}
	if off < len(dst) {
		var tail [8]byte
		binary.LittleEndian.PutUint64(tail[:], rng.Uint64())
		copy(dst[off:], tail[:len(dst)-off])
	}
}

func (p *snellV6Profile) simulate(recs []snellV6Record, rng *mrand.ChaCha8, packetBuf, padBuf, cipherBuf []byte) []byte {
	packet := append(packetBuf[:0], p.saltBlock...)
	var saltRand [16]byte
	fillChaChaBytes(rng, saltRand[:])
	for i, s := range p.saltSlots {
		packet[s.slot] = s.mask ^ saltRand[i]
	}
	var hdr [23]byte
	for seq, rec := range recs {
		packet = append(packet, rec.prefix...)
		fillChaChaBytes(rng, hdr[:])
		packet = append(packet, hdr[:]...)
		if cap(padBuf) < len(rec.padding) {
			padBuf = make([]byte, len(rec.padding))
		}
		pad := padBuf[:len(rec.padding)]
		copy(pad, rec.padding)
		if cap(cipherBuf) < rec.cipherLen {
			cipherBuf = make([]byte, rec.cipherLen)
		}
		cipher := cipherBuf[:rec.cipherLen]
		fillChaChaBytes(rng, cipher)
		p.mixPayload(uint64(seq), pad, cipher)
		packet = append(packet, pad...)
		packet = append(packet, cipher...)
		if len(packet) >= snellV6ProbePacketLimit {
			break
		}
	}
	if len(packet) > snellV6ProbePacketLimit {
		return packet[:snellV6ProbePacketLimit]
	}
	return packet
}

func snellStrictCheck(packet []byte, kind string, payloadSize int) bool {
	if kind == SnellV6PSKProfilePopcount {
		ones := 0
		for _, b := range packet {
			ones += bits.OnesCount8(b)
		}
		return ones*100 <= 295*len(packet) || ones*100 >= 505*len(packet)
	}
	if len(packet) < 6 {
		return false
	}
	for i := 0; i < 6; i++ {
		if packet[i] < 32 || packet[i] > 126 {
			return false
		}
	}
	minPercent, minRun := 65, 24
	if payloadSize == 1200 {
		minPercent, minRun = 58, 22
	}
	printable, run, longest := 0, 0, 0
	for _, b := range packet {
		if b >= 32 && b <= 126 {
			printable++
			run++
			if run > longest {
				longest = run
			}
		} else {
			run = 0
		}
	}
	return printable*100 >= minPercent*len(packet) && longest >= minRun
}

func newSnellChaCha8() (*mrand.ChaCha8, error) {
	var seed [32]byte
	if _, err := io.ReadFull(rand.Reader, seed[:]); err != nil {
		return nil, fmt.Errorf("seed rng: %w", err)
	}
	return mrand.NewChaCha8(seed), nil
}

func fillSnellCandidate(rng *mrand.ChaCha8, dst []byte) {
	i := 0
	for i < len(dst) {
		v := rng.Uint64()
		for k := 0; k < 8 && i < len(dst); k++ {
			b := byte(v >> (8 * k))
			if b < 248 {
				dst[i] = snellV6Alphabet[b%62]
				i++
			}
		}
	}
}

// GenerateSnellV6LuckyPSK searches for an alphanumeric PSK whose derived
// Snell v6 default-mode wire profile satisfies the requested screening
// strategy ("ascii" or "popcount") across 20 simulated first-flight rounds.
func GenerateSnellV6LuckyPSK(ctx context.Context, profile string, length, maxAttempts int) (SnellV6LuckyPSKResult, error) {
	profile = strings.ToLower(strings.TrimSpace(profile))
	if profile == "" {
		profile = SnellV6PSKProfileASCII
	}
	if profile != SnellV6PSKProfileASCII && profile != SnellV6PSKProfilePopcount {
		return SnellV6LuckyPSKResult{}, fmt.Errorf("unsupported snell v6 psk profile %q (want ascii or popcount)", profile)
	}
	if length == 0 {
		length = defaultSnellV6PSKLength
	}
	if length != 32 && length != 48 {
		return SnellV6LuckyPSKResult{}, fmt.Errorf("unsupported snell v6 psk length %d (want 32 or 48)", length)
	}
	if maxAttempts <= 0 {
		maxAttempts = defaultSnellV6PSKMaxAttempts
	}

	rng, err := newSnellChaCha8()
	if err != nil {
		return SnellV6LuckyPSKResult{}, err
	}

	sizes := []int{21, 538}
	if profile == SnellV6PSKProfileASCII {
		sizes = []int{21, 538, 1200}
	}

	start := time.Now()
	candidate := make([]byte, length)
	packetBuf := make([]byte, 0, 2048)
	padBuf := make([]byte, 0, 1500)
	cipherBuf := make([]byte, 0, 1500)

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if attempt&1023 == 0 {
			if err := ctx.Err(); err != nil {
				return SnellV6LuckyPSKResult{}, err
			}
		}
		fillSnellCandidate(rng, candidate)
		prof := newSnellV6Profile(candidate)
		if !prof.prefilter(profile) {
			continue
		}
		prof.prepare()
		probes := make([][]snellV6Record, len(sizes))
		for i, sz := range sizes {
			probes[i] = prof.records(sz)
		}
		ok := true
		for round := 0; round < snellV6ProbeRounds && ok; round++ {
			for i, sz := range sizes {
				pkt := prof.simulate(probes[i], rng, packetBuf, padBuf, cipherBuf)
				if !snellStrictCheck(pkt, profile, sz) {
					ok = false
					break
				}
			}
		}
		if ok {
			return SnellV6LuckyPSKResult{
				PSK:        string(candidate),
				Profile:    profile,
				Length:     length,
				Attempts:   attempt,
				DurationMs: time.Since(start).Milliseconds(),
			}, nil
		}
	}
	return SnellV6LuckyPSKResult{}, errors.New("failed to find a Snell v6 Lucky PSK within max attempts")
}

// VerifySnellV6LuckyPSK deterministically checks whether an existing PSK
// satisfies the given Lucky PSK profile ("ascii" or "popcount").
func VerifySnellV6LuckyPSK(psk, profile string) bool {
	if len(psk) < 12 || len(psk) > 255 {
		return false
	}
	if profile != SnellV6PSKProfileASCII && profile != SnellV6PSKProfilePopcount {
		return false
	}
	seed := blake2b.Sum256([]byte("shepherd-snell-v6-verify:" + psk))
	rng := mrand.NewChaCha8(seed)
	prof := newSnellV6Profile([]byte(psk))
	if !prof.prefilter(profile) {
		return false
	}
	prof.prepare()
	sizes := []int{21, 538}
	if profile == SnellV6PSKProfileASCII {
		sizes = []int{21, 538, 1200}
	}
	packetBuf := make([]byte, 0, 2048)
	padBuf := make([]byte, 0, 1500)
	cipherBuf := make([]byte, 0, 1500)
	for _, sz := range sizes {
		recs := prof.records(sz)
		for round := 0; round < snellV6ProbeRounds; round++ {
			pkt := prof.simulate(recs, rng, packetBuf, padBuf, cipherBuf)
			if !snellStrictCheck(pkt, profile, sz) {
				return false
			}
		}
	}
	return true
}

// ── HTTP Handler ─────────────────────────────────────────────────────────────

type postSnellV6LuckyPSKBody struct {
	Profile string `json:"profile"`
	Length  int    `json:"length"`
}

func postSnellV6LuckyPSKHandler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body postSnellV6LuckyPSKBody
		if r.Body != nil {
			err := json.NewDecoder(r.Body).Decode(&body)
			if err != nil && !errors.Is(err, io.EOF) {
				writeErr(w, 400, "bad json")
				return
			}
		}
		if body.Profile == "" {
			body.Profile = SnellV6PSKProfileASCII
		}
		if body.Length == 0 {
			body.Length = defaultSnellV6PSKLength
		}
		if body.Profile != SnellV6PSKProfileASCII && body.Profile != SnellV6PSKProfilePopcount {
			writeErr(w, 400, "profile must be ascii or popcount")
			return
		}
		if body.Length != 32 && body.Length != 48 {
			writeErr(w, 400, "length must be 32 or 48")
			return
		}
		res, err := GenerateSnellV6LuckyPSK(r.Context(), body.Profile, body.Length, defaultSnellV6PSKMaxAttempts)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, res)
	}
}
