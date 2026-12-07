import { describe, it, expect, beforeEach } from 'vitest'
import { useWallLiveStore } from './wallLive'

describe('wallLive store', () => {
  beforeEach(() => useWallLiveStore.setState({ live: {}, connected: false }))

  it('setFrame updates only that id; other ids keep reference', () => {
    const s = useWallLiveStore.getState()
    s.setFrame(1, 10, 20)
    s.setFrame(2, 30, 40)
    const before = useWallLiveStore.getState().live[1]
    useWallLiveStore.getState().setFrame(2, 31, 41)
    const after = useWallLiveStore.getState().live
    expect(after[1]).toBe(before)
    expect(after[2]).toEqual({ rx_bps: 31, tx_bps: 41 })
  })

  it('setFrame stores optional live CPU/MEM/Disk/Load/TCP telemetry', () => {
    const s = useWallLiveStore.getState()
    s.setFrame(5, 100, 200, {
      ts: '2026-04-17T00:00:01Z',
      cpu_pct: 42.5,
      mem_pct: 61.2,
      disks_pct: [33.1],
      load_1: 0.75,
      tcp_conn: 18,
    })
    expect(useWallLiveStore.getState().live[5]).toEqual({
      rx_bps: 100,
      tx_bps: 200,
      ts: '2026-04-17T00:00:01Z',
      cpu_pct: 42.5,
      mem_pct: 61.2,
      disks_pct: [33.1],
      load_1: 0.75,
      tcp_conn: 18,
    })
  })

  it('setConnected toggles', () => {
    useWallLiveStore.getState().setConnected(true)
    expect(useWallLiveStore.getState().connected).toBe(true)
  })
})
