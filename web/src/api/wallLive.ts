import { create } from 'zustand'
import { useEffect } from 'react'
import type { NetIface } from './public'

export type LiveVal = {
  ts?: string
  rx_bps: number
  tx_bps: number
  net_ifaces?: NetIface[]
  cpu_pct?: number
  mem_pct?: number
  disks_pct?: number[]
  load_1?: number
  tcp_conn?: number
}

type WallLiveState = {
  live: Record<number, LiveVal>
  connected: boolean
  setFrame: (id: number, rx: number, tx: number, extra?: Omit<LiveVal, 'rx_bps' | 'tx_bps'>) => void
  setConnected: (b: boolean) => void
}

// One store keyed by server_id. setFrame replaces only the changed id's value,
// leaving sibling references stable so per-id subscribers don't re-render.
export const useWallLiveStore = create<WallLiveState>((set) => ({
  live: {},
  connected: false,
  setFrame: (id, rx, tx, extra) =>
    set((s) => ({
      live: {
        ...s.live,
        [id]: extra ? { ...extra, rx_bps: rx, tx_bps: tx } : { rx_bps: rx, tx_bps: tx },
      },
    })),
  setConnected: (connected) => set({ connected }),
}))

type RawWallLiveFrame = {
  server_id: number
  ts?: string
  rx_bps: number
  tx_bps: number
  net_ifaces?: NetIface[]
  cpu_pct?: number
  mem_pct?: number
  disks_pct?: number[]
  load_1?: number
  tcp_conn?: number
}

// useWallLiveConnection opens the single multiplexed public live telemetry WS
// and writes frames into the store, reconnecting with backoff if dropped.
// Call ONCE near the top of the wall or public detail page.
export function useWallLiveConnection(): void {
  useEffect(() => {
    let closed = false
    let ws: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let backoffMs = 1500
    const { setFrame, setConnected } = useWallLiveStore.getState()

    const connect = () => {
      if (closed) return
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(`${proto}://${window.location.host}/api/public/net-live/ws`)
      ws.onopen = () => {
        backoffMs = 1500
        setConnected(true)
      }
      ws.onclose = () => {
        setConnected(false)
        useWallLiveStore.setState({ live: {} })
        if (!closed) {
          timer = setTimeout(connect, backoffMs)
          backoffMs = Math.min(backoffMs * 2, 15_000)
        }
      }
      ws.onmessage = (ev) => {
        try {
          const f = JSON.parse(ev.data as string) as RawWallLiveFrame
          const extra: Omit<LiveVal, 'rx_bps' | 'tx_bps'> = {}
          if (f.ts !== undefined) extra.ts = f.ts
          if (f.net_ifaces !== undefined) extra.net_ifaces = f.net_ifaces
          if (f.cpu_pct !== undefined) extra.cpu_pct = f.cpu_pct
          if (f.mem_pct !== undefined) extra.mem_pct = f.mem_pct
          if (f.disks_pct !== undefined) extra.disks_pct = f.disks_pct
          if (f.load_1 !== undefined) extra.load_1 = f.load_1
          if (f.tcp_conn !== undefined) extra.tcp_conn = f.tcp_conn
          setFrame(f.server_id, f.rx_bps, f.tx_bps, Object.keys(extra).length > 0 ? extra : undefined)
        } catch {
          /* ignore malformed frame */
        }
      }
    }

    connect()
    return () => {
      closed = true
      if (timer != null) clearTimeout(timer)
      if (ws) {
        ws.onopen = null
        ws.onclose = null
        ws.onmessage = null
        ws.close()
      }
    }
  }, [])
}

// useLiveNet subscribes to one server's latest live metrics; re-renders the
// caller only when THAT id's value changes.
export function useLiveNet(id: number): LiveVal | undefined {
  return useWallLiveStore((s) => s.live[id])
}
