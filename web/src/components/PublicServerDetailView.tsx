import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  Cpu,
  MemoryStick,
  HardDrive,
  ArrowDownUp,
  Activity,
  ExternalLink,
  Clock,
  Network,
  X,
} from 'lucide-react'
import { Pill, type PillKind } from '@/components/Pill'
import { OnlineDot } from '@/components/OnlineDot'
import { CountryFlag } from '@/components/CountryFlag'
import { TimeSeriesChart } from '@/components/TimeSeriesChart'
import {
  NetqualityChart,
  buildHistoryHeartbeat,
  formatLossPct,
  lossTone,
} from '@/components/NetqualityChart'
import { LiveNetCell } from '@/components/LiveNetCell'
import { Seg } from '@/components/Seg'
import {
  usePublicTelemetry,
  usePublicNetquality,
  type PublicCard,
  type NetqualityISPSummary,
  type NetqualityHistoryPoint,
} from '@/api/public'
import { useLiveNet } from '@/api/wallLive'
import type { Range } from '@/api/servers'
import { bps, bytes, pct } from '@/lib/bytes'
import { relativeTime } from '@/lib/time'
import { cn } from '@/lib/utils'

function statusKind(
  card: {
    online: boolean
    latest?: { cpu_pct: number; mem_pct: number; disks_pct: number[] }
  },
  t: (k: string, def: string) => string,
): { kind: PillKind; label: string } {
  if (!card.online) return { kind: 'neutral', label: t('public_detail.status_offline', 'Offline') }
  const l = card.latest
  if (!l) return { kind: 'ok', label: t('public_detail.status_ok', 'Operational') }
  const top = Math.max(l.cpu_pct ?? 0, l.mem_pct ?? 0, ...(l.disks_pct ?? []))
  if (top >= 92) return { kind: 'err', label: t('public_detail.status_degraded', 'Degraded') }
  if (top >= 80) return { kind: 'warn', label: t('public_detail.status_warn', 'Warning') }
  return { kind: 'ok', label: t('public_detail.status_ok', 'Operational') }
}

const ISP_META: Record<
  NetqualityISPSummary['isp'],
  { fallback: string; color: string; textClass: string }
> = {
  telecom: { fallback: 'Telecom', color: 'hsl(var(--chart-1))', textClass: 'text-metric-cpu' },
  unicom: { fallback: 'Unicom', color: 'hsl(var(--chart-2))', textClass: 'text-ok' },
  mobile: { fallback: 'Mobile', color: 'hsl(var(--chart-3))', textClass: 'text-warn' },
  overseas: { fallback: 'Overseas', color: 'hsl(var(--chart-4))', textClass: 'text-metric-mem' },
}

function formatBucketRange(startMs: number, endMs: number, range: Range): string {
  const s = new Date(startMs)
  const e = new Date(endMs)
  if (range === '7d') {
    const fmt = (d: Date) =>
      `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`
    return `${fmt(s)}–${fmt(e)}`
  }
  const fmt = (d: Date) =>
    d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `${fmt(s)}–${fmt(e)}`
}

export function PublicServerDetailView({
  card,
  mode = 'page',
}: {
  card: PublicCard
  mode?: 'page' | 'modal'
}) {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const initialRange = (() => {
    const r = searchParams.get('range')
    return r === '1h' || r === '24h' || r === '7d' ? r : '1h'
  })()
  const [range, setRangeState] = useState<Range>(initialRange)
  const setRange = (r: Range) => {
    setRangeState(r)
    if (mode === 'page') {
      const next = new URLSearchParams(searchParams)
      next.set('range', r)
      setSearchParams(next, { replace: true })
    }
  }
  const rangeOptions: { value: Range; label: string }[] = [
    { value: '1h', label: t('range.1h', '1h') },
    { value: '24h', label: t('range.24h', '24h') },
    { value: '7d', label: t('range.7d', '7d') },
  ]

  const tele = usePublicTelemetry(card.id, range)
  const netq = usePublicNetquality(card.id, range)
  const live = useLiveNet(card.id)
  const [focusedISP, setFocusedISP] = useState<NetqualityISPSummary['isp'] | null>(null)

  useEffect(() => {
    setFocusedISP(null)
  }, [card.id])

  const netqByISP = useMemo(() => {
    const map = new Map<NetqualityISPSummary['isp'], NetqualityHistoryPoint[]>()
    for (const row of netq.data ?? []) {
      map.set(row.isp, row.points)
    }
    return map
  }, [netq.data])

  const activeFocusedISP =
    focusedISP != null && (netqByISP.has(focusedISP) || (card.netquality ?? []).some((n) => n.isp === focusedISP))
      ? focusedISP
      : null

  const points = tele.data ?? []
  const cpuSeries = points.map((p) => ({ ts: p.ts, v: p.cpu_pct ?? 0 }))
  const memSeries = points.map((p) => ({ ts: p.ts, v: pct(p.mem_used, p.mem_total) ?? 0 }))
  const netRxSeries = points.map((p) => ({ ts: p.ts, v: p.net_rx_bps ?? 0 }))
  const netTxSeries = points.map((p) => ({ ts: p.ts, v: p.net_tx_bps ?? 0 }))
  const loadSeries = points.map((p) => ({ ts: p.ts, v: p.load_1 ?? 0 }))

  const peakCpu = cpuSeries.length ? Math.max(...cpuSeries.map((p) => p.v)) : null
  const peakMem = memSeries.length ? Math.max(...memSeries.map((p) => p.v)) : null
  const peakLoad = loadSeries.length ? Math.max(...loadSeries.map((p) => p.v)) : null

  const latest = card.latest
  const hasMetrics = card.online && (latest != null || live?.cpu_pct != null)
  const cpuVal = live?.cpu_pct ?? latest?.cpu_pct ?? 0
  const memVal = live?.mem_pct ?? latest?.mem_pct ?? 0
  const disksPct = live?.disks_pct ?? latest?.disks_pct ?? []
  const diskVal = disksPct.length > 0 ? Math.max(...disksPct) : 0
  const load1Val = live?.load_1 ?? latest?.load_1 ?? 0
  const tcpVal = live?.tcp_conn ?? latest?.tcp_conn ?? 0
  const netIfaces = live?.net_ifaces ?? latest?.net_ifaces ?? []
  const { kind, label } = statusKind(
    {
      online: card.online,
      latest: hasMetrics
        ? { cpu_pct: cpuVal, mem_pct: memVal, disks_pct: disksPct }
        : undefined,
    },
    t,
  )
  const lastSeenLabel = lastSeenStr(
    { online: card.online, latest: live?.ts ? { ts: live.ts } : latest },
    t,
  )
  const rangeStr = rangeLabel(range, t)

  const hasNetqSummary = (card.netquality?.length ?? 0) > 0
  const hasNetqHistory = (netq.data?.length ?? 0) > 0

  return (
    <div className="flex flex-col gap-3.5 min-w-0">
      {/* Header panel */}
      <div className={cn('shep-card rounded-lg px-4 py-3 flex flex-wrap items-center gap-3', mode === 'modal' && 'pr-10')}>
        {mode === 'page' && (
          <>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t('common.back', 'Back')}
            </Link>
            <span className="h-4 w-px bg-border" aria-hidden />
          </>
        )}

        <div className="flex items-center gap-2 min-w-0">
          <OnlineDot online={card.online} />
          <CountryFlag code={card.country_code} />
          <span className="font-mono font-semibold text-base truncate">{card.alias}</span>
        </div>

        {(card.platform || card.arch) && (
          <span className="font-mono text-2xs text-muted-foreground bg-sunken border border-border/70 rounded px-1.5 py-0.5">
            {[card.platform, card.arch].filter(Boolean).join(' · ')}
          </span>
        )}
        {card.group && (
          <span className="rounded-full bg-accent/70 text-accent-foreground px-2 py-0.5 font-mono text-2xs">
            {card.group}
          </span>
        )}
        <Pill kind={kind}>{label}</Pill>

        <div className="ml-auto flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1 font-mono text-2xs text-muted-foreground">
            <Clock className="h-3 w-3 text-fg-dim" />
            {lastSeenLabel}
          </span>
          <Seg<Range> value={range} onChange={setRange} size="sm" options={rangeOptions} />
          {mode === 'modal' && (
            <Link
              to={`/public/servers/${card.id}?range=${range}`}
              title={t('wall.open_full_detail', 'Open full telemetry')}
              aria-label={t('wall.open_full_detail', 'Open full telemetry')}
              className="inline-flex items-center justify-center h-7 w-7 rounded-md border bg-sunken text-muted-foreground hover:text-foreground hover:border-strong transition-colors"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      </div>

      {/* 4-Channel DStatus Resource Gauge Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <GaugeCard
          icon={Cpu}
          iconClass="text-metric-cpu"
          label="CPU"
          value={hasMetrics ? `${cpuVal.toFixed(1)}%` : '—'}
          pct={hasMetrics ? cpuVal : 0}
          barClass={cpuVal >= 92 ? 'bg-err' : cpuVal >= 80 ? 'bg-warn' : 'bg-metric-cpu'}
          sub={
            hasMetrics
              ? `load ${load1Val.toFixed(2)}`
              : card.online
                ? t('public_detail.waiting_telemetry', 'Waiting for telemetry…')
                : t('wall.offline', 'offline')
          }
        />
        <GaugeCard
          icon={MemoryStick}
          iconClass="text-metric-mem"
          label={t('wall.col.memory', 'Memory')}
          value={hasMetrics ? `${memVal.toFixed(1)}%` : '—'}
          pct={hasMetrics ? memVal : 0}
          barClass={memVal >= 92 ? 'bg-err' : memVal >= 80 ? 'bg-warn' : 'bg-metric-mem'}
          sub={hasMetrics ? `TCP ${tcpVal.toLocaleString()}` : '—'}
        />
        <GaugeCard
          icon={HardDrive}
          iconClass="text-metric-disk"
          label={t('wall.col.disk', 'Disk')}
          value={hasMetrics ? `${diskVal.toFixed(1)}%` : '—'}
          pct={hasMetrics ? diskVal : 0}
          barClass={diskVal >= 92 ? 'bg-err' : diskVal >= 80 ? 'bg-warn' : 'bg-metric-disk'}
          sub={
            disksPct.length > 1
              ? `${disksPct.length} mounts`
              : t('metric.disk', 'Disk')
          }
        />
        <div className="shep-card rounded-lg p-3.5 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-2xs uppercase tracking-[0.06em] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              {t('wall.col.network', 'Network ↓↑')}
              {hasMetrics && netIfaces.length > 1 && (
                <span className="rounded bg-sunken border border-border/70 px-1 py-0.5 font-mono text-2xs normal-case tracking-normal text-muted-foreground">
                  {netIfaces.length} NICs
                </span>
              )}
            </span>
            <ArrowDownUp className="h-3.5 w-3.5 text-metric-tx" />
          </div>
          {hasMetrics ? (
            <LiveNetCell
              id={card.id}
              fallbackRx={latest?.net_rx_bps ?? 0}
              fallbackTx={latest?.net_tx_bps ?? 0}
            >
              {(rx, tx) => (
                <div className="font-mono tabular-nums space-y-0.5">
                  <div className="text-sm font-semibold text-metric-rx truncate">↓ {bps(rx)}</div>
                  <div className="text-sm font-semibold text-metric-tx truncate">↑ {bps(tx)}</div>
                </div>
              )}
            </LiveNetCell>
          ) : (
            <div className="font-mono text-title text-fg-dim">—</div>
          )}
          <div className="font-mono text-2xs text-muted-foreground flex items-center justify-between gap-2 pt-1.5 border-t border-border/60">
            <span>↓ {bytes(card.traffic_rx_bytes ?? 0)}</span>
            <span>↑ {bytes(card.traffic_tx_bytes ?? 0)}</span>
          </div>
        </div>
      </div>

      {/* Per-NIC Network Interfaces (rendered when host reports multiple physical NICs) */}
      {hasMetrics && netIfaces.length > 1 && (
        <div className="shep-card rounded-lg p-3.5 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-medium text-sm">
              <Network className="h-4 w-4 text-metric-tx" />
              {t('public_detail.interfaces', 'Network interfaces')}
            </span>
            <span className="font-mono text-2xs text-muted-foreground">
              {netIfaces.length} NICs
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {netIfaces.map((nic) => {
              const active = nic.rx_bps > 0 || nic.tx_bps > 0
              return (
                <div
                  key={nic.name}
                  className="rounded-lg bg-sunken border border-border/70 px-3 py-2.5 flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground truncate">
                      <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', active ? 'bg-ok' : 'bg-fg-dim')} />
                      {nic.name}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 font-mono tabular-nums text-xs">
                    <span className="font-semibold text-metric-rx truncate">↓ {bps(nic.rx_bps)}</span>
                    <span className="font-semibold text-metric-tx truncate">↑ {bps(nic.tx_bps)}</span>
                  </div>
                  {(nic.rx_bytes != null || nic.tx_bytes != null) && (
                    <div className="grid grid-cols-2 gap-2 font-mono tabular-nums text-2xs text-muted-foreground pt-1 border-t border-border/60">
                      <span className="truncate">↓ {bytes(nic.rx_bytes ?? 0)}</span>
                      <span className="truncate">↑ {bytes(nic.tx_bytes ?? 0)}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* NetQuality ISP Latency & Packet Loss Section (Option B: pulse overlay + click-to-focus dual-axis) */}
      {(hasNetqSummary || hasNetqHistory) && (
        <div className="shep-card rounded-lg p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-medium text-sm">
              <Activity className="h-4 w-4 text-primary" />
              {t('public_detail.netquality', 'Network quality')} · {rangeStr}
            </span>
            <div className="flex flex-wrap items-center gap-2.5 font-mono text-2xs">
              {activeFocusedISP != null ? (
                <>
                  <span className="hidden sm:inline-flex items-center gap-2 text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="h-0.5 w-2.5 rounded-full"
                        style={{ backgroundColor: ISP_META[activeFocusedISP]?.color ?? 'hsl(var(--primary))' }}
                      />
                      {t('public_detail.nq_left_axis', 'RTT (ms)')}
                    </span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 text-err">
                      <span className="h-2 w-1.5 rounded-[1px] bg-err/80" />
                      {t('public_detail.nq_right_axis', 'Loss (%)')}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setFocusedISP(null)}
                    className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-accent/80 px-2 py-0.5 text-accent-foreground hover:bg-accent transition-colors"
                  >
                    <span>
                      {t('public_detail.nq_only_isp', 'Focus: {{isp}}', {
                        isp: t(
                          `netquality.isp.${activeFocusedISP}`,
                          ISP_META[activeFocusedISP]?.fallback ?? activeFocusedISP,
                        ),
                      })}
                    </span>
                    <X className="h-3 w-3" />
                  </button>
                </>
              ) : (
                <>
                  {(netq.data ?? []).map((row) => {
                    const m = ISP_META[row.isp] ?? { fallback: row.isp, color: 'hsl(var(--primary))', textClass: 'text-foreground' }
                    const ispName = t(`netquality.isp.${row.isp}`, m.fallback)
                    return (
                      <button
                        key={row.isp}
                        type="button"
                        onClick={() => setFocusedISP(row.isp)}
                        className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: m.color }} />
                        {ispName}
                      </button>
                    )
                  })}
                  {hasNetqHistory && (
                    <span className="hidden md:inline text-fg-dim">
                      · {t('public_detail.nq_focus_hint', 'Click an ISP card for dual-axis loss view')}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          {hasNetqSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {card.netquality!.map((nq) => {
                const m = ISP_META[nq.isp] ?? { fallback: nq.isp, color: 'hsl(var(--primary))', textClass: 'text-foreground' }
                const ispName = t(`netquality.isp.${nq.isp}`, m.fallback)
                const lTone = lossTone(nq.loss_pct)
                const isSelected = activeFocusedISP === nq.isp
                const isDimmed = activeFocusedISP != null && !isSelected
                const histPoints = netqByISP.get(nq.isp) ?? []
                const hb = buildHistoryHeartbeat(histPoints, range)
                const isTimeout = nq.rtt_avg_ms <= 0 && nq.loss_pct >= 99.9
                return (
                  <button
                    key={nq.isp}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setFocusedISP((cur) => (cur === nq.isp ? null : nq.isp))}
                    className={cn(
                      'text-left rounded-lg bg-sunken border px-3 py-2.5 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      isSelected
                        ? 'border-primary bg-accent/20 ring-1 ring-primary/30'
                        : 'border-border/70 hover:border-strong',
                      isDimmed && 'opacity-45 hover:opacity-80',
                    )}
                  >
                    <div className="flex items-center justify-between gap-1.5 text-2xs">
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground font-medium truncate">
                        <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: m.color }} />
                        {ispName}
                      </span>
                      <span
                        className={cn(
                          'font-mono font-medium rounded-full px-1.5 py-0.5 leading-none shrink-0',
                          lTone === 'err' && 'bg-err-soft text-err',
                          lTone === 'warn' && 'bg-warn-soft text-warn',
                          lTone === 'ok' && 'bg-ok-soft text-ok',
                          lTone === 'neutral' && 'bg-background text-muted-foreground',
                        )}
                      >
                        {t('wall.loss', 'Loss')} {formatLossPct(nq.loss_pct)}
                      </span>
                    </div>
                    <div
                      className={cn(
                        'font-mono font-semibold text-lg tabular-nums mt-1 leading-tight',
                        isTimeout ? 'text-err' : m.textClass,
                      )}
                    >
                      {nq.rtt_avg_ms > 0
                        ? `${Math.round(nq.rtt_avg_ms)} ms`
                        : isTimeout
                          ? t('public_detail.nq_timeout', 'Timeout')
                          : '—'}
                    </div>
                    <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[2px] h-1.5 mt-2">
                      {hb.map((seg, i) => (
                        <span
                          key={i}
                          title={
                            seg.avgLoss != null
                              ? `${formatBucketRange(seg.startMs, seg.endMs, range)} · ${t('wall.loss', 'Loss')} ${formatLossPct(seg.avgLoss)}`
                              : `${formatBucketRange(seg.startMs, seg.endMs, range)} · ${t('public_detail.nq_no_sample', 'No data')}`
                          }
                          className={cn(
                            'rounded-[1px]',
                            seg.status === 'ok' && 'bg-ok',
                            seg.status === 'warn' && 'bg-warn',
                            seg.status === 'err' && 'bg-err',
                            seg.status === 'empty' && 'bg-border/70',
                          )}
                        />
                      ))}
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          {hasNetqHistory && (
            <NetqualityChart
              height={172}
              focusedISP={activeFocusedISP}
              series={netq.data!.map((row) => ({
                isp: row.isp,
                name: t(`netquality.isp.${row.isp}`, ISP_META[row.isp]?.fallback ?? row.isp),
                color: ISP_META[row.isp]?.color ?? 'hsl(var(--primary))',
                points: row.points,
              }))}
              latencyLabel={t('wall.latency', 'Latency')}
              lossLabel={t('wall.loss', 'Loss')}
              timeoutLabel={t('public_detail.nq_timeout', 'Timeout')}
              pulseHintLabel={t('public_detail.nq_pulse_hint', 'Loss bars')}
            />
          )}
        </div>
      )}

      {/* 2×2 Telemetry Charts Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
        <ChartPanel
          title={`CPU · ${rangeStr}`}
          stat={peakCpu != null ? `peak ${peakCpu.toFixed(0)}%` : undefined}
          dotColor="hsl(var(--metric-cpu))"
          loading={tele.isLoading}
        >
          <TimeSeriesChart
            height={145}
            series={[{ name: 'CPU%', color: 'hsl(var(--metric-cpu))', values: cpuSeries }]}
            yMin={0}
            yMax={100}
            yFormat={(v) => `${v.toFixed(0)}%`}
            tooltipFormat={(v) => `${v.toFixed(1)}%`}
          />
        </ChartPanel>

        <ChartPanel
          title={`${t('wall.col.memory', 'Memory')} · ${rangeStr}`}
          stat={peakMem != null ? `peak ${peakMem.toFixed(0)}%` : undefined}
          dotColor="hsl(var(--metric-mem))"
          loading={tele.isLoading}
        >
          <TimeSeriesChart
            height={145}
            series={[{ name: 'MEM%', color: 'hsl(var(--metric-mem))', values: memSeries }]}
            yMin={0}
            yMax={100}
            yFormat={(v) => `${v.toFixed(0)}%`}
            tooltipFormat={(v) => `${v.toFixed(1)}%`}
          />
        </ChartPanel>

        <ChartPanel
          title={`${t('metric.net', 'Network')} · ${rangeStr}`}
          legend={[
            { label: '↓ rx', color: 'hsl(var(--metric-rx))' },
            { label: '↑ tx', color: 'hsl(var(--metric-tx))' },
          ]}
          loading={tele.isLoading}
        >
          <TimeSeriesChart
            height={145}
            series={[
              { name: 'rx', color: 'hsl(var(--metric-rx))', values: netRxSeries },
              { name: 'tx', color: 'hsl(var(--metric-tx))', values: netTxSeries },
            ]}
            yFormat={(v) => bps(v)}
            tooltipFormat={(v) => bps(v)}
          />
        </ChartPanel>

        <ChartPanel
          title={`${t('wall.col.load', 'Load')} · ${rangeStr}`}
          stat={peakLoad != null ? `peak ${peakLoad.toFixed(2)}` : undefined}
          dotColor="hsl(var(--warn))"
          loading={tele.isLoading}
        >
          <TimeSeriesChart
            height={145}
            series={[{ name: 'load1', color: 'hsl(var(--warn))', values: loadSeries }]}
            yFormat={(v) => v.toFixed(1)}
            tooltipFormat={(v) => v.toFixed(2)}
          />
        </ChartPanel>
      </div>

      {/* Redaction disclaimer */}
      <div className="text-center text-2xs font-mono text-fg-dim py-1">
        {t(
          'public_detail.redaction',
          'Identifying details (hostname, IP, datacenter) are intentionally redacted on the public status page.',
        )}
      </div>
    </div>
  )
}

function GaugeCard({
  icon: Icon,
  iconClass,
  label,
  value,
  pct,
  barClass,
  sub,
}: {
  icon: React.ComponentType<{ className?: string }>
  iconClass: string
  label: string
  value: string
  pct: number
  barClass: string
  sub: string
}) {
  return (
    <div className="shep-card rounded-lg p-3.5 flex flex-col justify-between gap-2">
      <div className="flex items-center justify-between text-2xs uppercase tracking-[0.06em] text-muted-foreground">
        <span>{label}</span>
        <Icon className={cn('h-3.5 w-3.5', iconClass)} />
      </div>
      <div className="font-mono font-semibold text-title tabular-nums leading-none">{value}</div>
      <div className="space-y-1.5">
        <div className="h-1.5 rounded-full bg-sunken overflow-hidden">
          <div
            className={cn('h-full rounded-full transition-[width] duration-300', barClass)}
            style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
          />
        </div>
        <div className="font-mono text-2xs text-muted-foreground truncate">{sub}</div>
      </div>
    </div>
  )
}

function ChartPanel({
  title,
  stat,
  dotColor,
  legend,
  loading,
  children,
}: {
  title: string
  stat?: string
  dotColor?: string
  legend?: { label: string; color: string }[]
  loading?: boolean
  children: React.ReactNode
}) {
  return (
    <div className="shep-card rounded-lg p-3.5 flex flex-col gap-2 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
          {dotColor && (
            <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
          )}
          {title}
        </span>
        {stat && <span className="font-mono text-2xs text-muted-foreground">{stat}</span>}
        {legend && (
          <span className="flex items-center gap-2.5 font-mono text-2xs text-muted-foreground">
            {legend.map((l) => (
              <span key={l.label} className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: l.color }} />
                {l.label}
              </span>
            ))}
          </span>
        )}
      </div>
      <div className={cn('min-w-0', loading && 'opacity-60')}>{children}</div>
    </div>
  )
}

function rangeLabel(r: Range, t: (k: string) => string): string {
  if (r === '1h') return t('range.1h')
  if (r === '24h') return t('range.24h')
  return t('range.7d')
}

function lastSeenStr(
  card: { online: boolean; latest?: { ts: string } },
  t: (k: string, opts?: Record<string, unknown>) => string,
): string {
  if (!card.latest?.ts) return '—'
  const rel = relativeTime(card.latest.ts)
  if (!rel) return '—'
  return t(rel.key, { n: rel.n })
}
