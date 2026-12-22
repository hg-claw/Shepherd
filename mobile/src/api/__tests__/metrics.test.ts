import { memPct, firstDiskPct, maxDiskPct, isOnline } from '../metrics'

test('memPct', () => {
  expect(memPct({ ts: '', mem_used: 50, mem_total: 100 })).toBe(50)
  expect(memPct({ ts: '', mem_used: 50 })).toBeNull()
  expect(memPct(null)).toBeNull()
})

test('firstDiskPct and maxDiskPct parse defensively and pick peak usage', () => {
  expect(firstDiskPct(JSON.stringify([{ used: 30, total: 60 }]))).toBe(50)
  expect(maxDiskPct(JSON.stringify([{ used: 10, total: 100 }, { used: 90, total: 100 }]))).toBe(90)
  expect(firstDiskPct('not json')).toBeNull()
  expect(firstDiskPct(undefined)).toBeNull()
  expect(firstDiskPct('[]')).toBeNull()
})

test('isOnline treats explicit connected boolean as authoritative and falls back to last_seen', () => {
  expect(isOnline({ id: 1, name: 'a', connected: true, latest: null })).toBe(true)
  const recent = new Date().toISOString()
  // Explicit connected: false overrides a fresh agent_last_seen (e.g. post-restart disconnect).
  expect(isOnline({ id: 1, name: 'a', connected: false, latest: null, agent_last_seen: { Valid: true, Time: recent } })).toBe(false)
  // When connected is absent (older API responses), fall back to the 90s freshness window.
  expect(isOnline({ id: 1, name: 'a', connected: undefined as unknown as boolean, latest: null, agent_last_seen: { Valid: true, Time: recent } })).toBe(true)
  const stale = new Date(Date.now() - 5 * 60_000).toISOString()
  expect(isOnline({ id: 1, name: 'a', connected: undefined as unknown as boolean, latest: null, agent_last_seen: { Valid: true, Time: stale } })).toBe(false)
})
