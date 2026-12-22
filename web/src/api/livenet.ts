import { useEffect, useRef, useState } from 'react'
import type { NetIface } from './public'

export type LiveNetSample = {
  ts: string
  rx_bps: number
  tx_bps: number
  net_ifaces?: NetIface[]
  cpu_pct?: number
  mem_used?: number
  mem_total?: number
  mem_pct?: number
  disks_pct?: number[]
  load_1?: number
  tcp_conn?: number
}
export type LivePoint = { ts: string; v: number }
export type IfaceSeriesMap = Record<string, { rx: LivePoint[]; tx: LivePoint[] }>

export function liveNetWSURL(id: number): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${proto}://${window.location.host}/api/servers/${id}/net-live/ws`
}

const WINDOW = 60

export function useLiveNet(id: number) {
  const [rx, setRx] = useState<number | null>(null)
  const [tx, setTx] = useState<number | null>(null)
  const [ifaces, setIfaces] = useState<NetIface[]>([])
  const [ifaceSeries, setIfaceSeries] = useState<IfaceSeriesMap>({})
  const [cpu, setCpu] = useState<number | null>(null)
  const [memPct, setMemPct] = useState<number | null>(null)
  const [load1, setLoad1] = useState<number | null>(null)
  const [tcpConn, setTcpConn] = useState<number | null>(null)
  const [rxSeries, setRxSeries] = useState<LivePoint[]>([])
  const [txSeries, setTxSeries] = useState<LivePoint[]>([])
  const [connected, setConnected] = useState(false)
  const wsRef = useRef<WebSocket | null>(null)

  useEffect(() => {
    setRx(null)
    setTx(null)
    setIfaces([])
    setIfaceSeries({})
    setCpu(null)
    setMemPct(null)
    setLoad1(null)
    setTcpConn(null)
    setRxSeries([])
    setTxSeries([])
    setConnected(false)

    if (!id) return
    let disposed = false
    let retryMs = 1500
    let timer: ReturnType<typeof setTimeout> | null = null

    const connect = () => {
      if (disposed) return
      const ws = new WebSocket(liveNetWSURL(id))
      wsRef.current = ws
      ws.onopen = () => {
        if (disposed) return
        retryMs = 1500
        setConnected(true)
      }
      ws.onclose = () => {
        if (disposed) return
        setConnected(false)
        timer = setTimeout(() => {
          retryMs = Math.min(retryMs * 2, 15_000)
          connect()
        }, retryMs)
      }
      ws.onerror = () => {
        ws.close()
      }
      ws.onmessage = (ev) => {
        if (disposed) return
        let s: LiveNetSample
        try {
          s = JSON.parse(ev.data as string)
        } catch {
          return
        }
        setRx(s.rx_bps)
        setTx(s.tx_bps)
        if (s.net_ifaces && s.net_ifaces.length > 0) {
          setIfaces(s.net_ifaces)
          setIfaceSeries((prev) => {
            const next: IfaceSeriesMap = { ...prev }
            for (const nic of s.net_ifaces!) {
              const cur = next[nic.name] ?? { rx: [], tx: [] }
              next[nic.name] = {
                rx: [...cur.rx, { ts: s.ts, v: nic.rx_bps }].slice(-WINDOW),
                tx: [...cur.tx, { ts: s.ts, v: nic.tx_bps }].slice(-WINDOW),
              }
            }
            return next
          })
        }
        if (s.cpu_pct !== undefined) setCpu(s.cpu_pct)
        if (s.mem_pct !== undefined) setMemPct(s.mem_pct)
        else if (s.mem_used !== undefined && s.mem_total) setMemPct((s.mem_used / s.mem_total) * 100)
        if (s.load_1 !== undefined) setLoad1(s.load_1)
        if (s.tcp_conn !== undefined) setTcpConn(s.tcp_conn)
        setRxSeries((prev) => [...prev, { ts: s.ts, v: s.rx_bps }].slice(-WINDOW))
        setTxSeries((prev) => [...prev, { ts: s.ts, v: s.tx_bps }].slice(-WINDOW))
      }
    }

    connect()

    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      const ws = wsRef.current
      if (ws) {
        ws.onopen = null
        ws.onclose = null
        ws.onerror = null
        ws.onmessage = null
        ws.close()
      }
      wsRef.current = null
    }
  }, [id])

  return { rx, tx, ifaces, ifaceSeries, cpu, memPct, load1, tcpConn, rxSeries, txSeries, connected }
}
