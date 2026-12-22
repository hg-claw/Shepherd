import { useEffect } from 'react'
import { AppState } from 'react-native'
import { create } from 'zustand'
import { useAuth } from '@/store/auth'
import { wsURL } from '@/lib/wsurl'

export type NetIface = {
  name: string
  rx_bps: number
  tx_bps: number
  rx_bytes?: number
  tx_bytes?: number
}

export type LiveTelemetryExtra = {
  ts?: string
  net_ifaces?: NetIface[]
  cpu_pct?: number
  mem_pct?: number
  disks_pct?: number[]
  load_1?: number
  tcp_conn?: number
}

export type LiveVal = { rx_bps: number; tx_bps: number } & LiveTelemetryExtra

type WallLiveFrame = {
  server_id: number
  rx_bps: number
  tx_bps: number
  ts?: string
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
  setFrame: (id: number, rx: number, tx: number, extra?: LiveTelemetryExtra) => void
  setConnected: (b: boolean) => void
  reset: () => void
}

// One store keyed by server_id. setFrame replaces only the changed id's value so
// sibling references stay stable and per-id subscribers don't re-render.
export const useWallLiveStore = create<WallLiveState>((set) => ({
  live: {},
  connected: false,
  setFrame: (id, rx, tx, extra) =>
    set((s) => {
      const next: LiveVal = { rx_bps: rx, tx_bps: tx }
      if (extra?.ts !== undefined) next.ts = extra.ts
      if (extra?.net_ifaces !== undefined) next.net_ifaces = extra.net_ifaces
      if (extra?.cpu_pct !== undefined) next.cpu_pct = extra.cpu_pct
      if (extra?.mem_pct !== undefined) next.mem_pct = extra.mem_pct
      if (extra?.disks_pct !== undefined) next.disks_pct = extra.disks_pct
      if (extra?.load_1 !== undefined) next.load_1 = extra.load_1
      if (extra?.tcp_conn !== undefined) next.tcp_conn = extra.tcp_conn
      return { live: { ...s.live, [id]: next } }
    }),
  setConnected: (connected) => set({ connected }),
  reset: () => set({ live: {}, connected: false }),
}))

// Opens the single public multiplexed net-live WS and writes frames into the store.
// Call ONCE for the authed session (mounted in (app)/_layout.tsx). Public endpoint
// → no bearer. Re-keys on baseURL (so a new login reconnects to the new host), and
// auto-reconnects with backoff + on foreground — otherwise the socket dies on the
// first sleep/wake or network blip and the "live" numbers silently freeze.
export function useWallLiveConnection(): void {
  const baseURL = useAuth((s) => s.baseURL)
  useEffect(() => {
    const { setFrame, setConnected, reset } = useWallLiveStore.getState()
    if (!baseURL) {
      reset()
      return
    }
    let ws: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    let stopped = false
    let backoff = 1000

    const open = () => {
      if (stopped) return
      ws = new WebSocket(wsURL(baseURL, '/api/public/net-live/ws'))
      ws.onopen = () => { backoff = 1000; setConnected(true) }
      ws.onmessage = (ev: { data: string }) => {
        try {
          const f = JSON.parse(ev.data) as WallLiveFrame
          setFrame(f.server_id, f.rx_bps, f.tx_bps, {
            ts: f.ts,
            net_ifaces: f.net_ifaces,
            cpu_pct: f.cpu_pct,
            mem_pct: f.mem_pct,
            disks_pct: f.disks_pct,
            load_1: f.load_1,
            tcp_conn: f.tcp_conn,
          })
        } catch {
          /* ignore malformed frame */
        }
      }
      ws.onerror = () => { ws?.close() }
      ws.onclose = () => {
        reset()
        if (!stopped) { timer = setTimeout(open, backoff); backoff = Math.min(backoff * 2, 30_000) }
      }
    }

    // On resume, if the socket is gone, reopen immediately instead of waiting on backoff.
    const reconnectNow = () => {
      if (stopped) return
      if (!ws || ws.readyState === 2 || ws.readyState === 3) {
        if (timer) { clearTimeout(timer); timer = null }
        backoff = 1000
        open()
      }
    }
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') reconnectNow() })

    open()
    return () => {
      stopped = true
      sub.remove()
      if (timer) clearTimeout(timer)
      if (ws) { ws.onopen = null; ws.onerror = null; ws.onclose = null; ws.onmessage = null; ws.close() }
      reset()
    }
  }, [baseURL])
}

// Subscribes to one server's latest live metrics; re-renders only when THAT id changes.
export function useLiveNet(id: number): LiveVal | undefined {
  return useWallLiveStore((s) => s.live[id])
}
