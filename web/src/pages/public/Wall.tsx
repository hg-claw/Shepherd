import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Server,
  ArrowDownUp,
  LayoutGrid,
  Rows3,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
} from 'lucide-react'
import { usePublicServers, type PublicCard, type NetqualityISPSummary } from '@/api/public'
import { useLiveNet, useWallLiveConnection, useWallLiveStore } from '@/api/wallLive'
import { LiveNetCell } from '@/components/LiveNetCell'
import { DottedGlobe } from '@/components/DottedGlobe'
import { PublicServerDetailView } from '@/components/PublicServerDetailView'
import { formatLossPct, lossTone } from '@/components/NetqualityChart'
import { bps, bytes } from '@/lib/bytes'
import { cn } from '@/lib/utils'
import { Seg } from '@/components/Seg'
import { OnlineDot } from '@/components/OnlineDot'
import { CountryFlag } from '@/components/CountryFlag'
import { MetricBar } from '@/components/MetricBar'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'

const WALL_VIEW_KEY = 'shep_wall_view'

type SortKey = 'default' | 'cpu' | 'mem' | 'disk' | 'rx' | 'tx' | 'traffic' | 'latency' | 'loss' | 'load'

const ISP_FALLBACK: Record<NetqualityISPSummary['isp'], string> = {
  telecom: 'Telecom',
  unicom: 'Unicom',
  mobile: 'Mobile',
  overseas: 'Overseas',
}

function maxDiskPct(disks?: number[]): number | null {
  if (!disks || disks.length === 0) return null
  return Math.max(...disks)
}

function avgLatency(s: PublicCard): number | null {
  if (!s.netquality || s.netquality.length === 0) return null
  const valid = s.netquality.filter((n) => n.rtt_avg_ms > 0)
  if (valid.length === 0) return null
  return valid.reduce((a, n) => a + n.rtt_avg_ms, 0) / valid.length
}

function avgLoss(s: PublicCard): number | null {
  if (!s.netquality || s.netquality.length === 0) return null
  return s.netquality.reduce((a, n) => a + n.loss_pct, 0) / s.netquality.length
}

// Derive a 24-segment health bar proportionally from real online state & packet loss.
function buildHeartbeatSegments(s: PublicCard): Array<'ok' | 'warn' | 'err'> {
  const total = 24
  const segs: Array<'ok' | 'warn' | 'err'> = []
  if (!s.online) {
    for (let i = 0; i < total; i++) segs.push('err')
    return segs
  }
  const loss = avgLoss(s)
  if (loss != null && loss >= 0.05) {
    const badCount = Math.min(total, Math.max(1, Math.round((loss / 100) * total)))
    const badTone: 'warn' | 'err' = loss >= 5 ? 'err' : 'warn'
    for (let i = 0; i < total - badCount; i++) segs.push('ok')
    for (let i = 0; i < badCount; i++) segs.push(badTone)
    return segs
  }
  const lat = avgLatency(s)
  const cpu = s.latest?.cpu_pct ?? 0
  if (cpu >= 92) {
    for (let i = 0; i < total; i++) segs.push('err')
    return segs
  }
  if (cpu >= 80 || (lat != null && lat > 200)) {
    for (let i = 0; i < total - 3; i++) segs.push('ok')
    for (let i = 0; i < 3; i++) segs.push('warn')
    return segs
  }
  for (let i = 0; i < total; i++) segs.push('ok')
  return segs
}

export default function Wall() {
  const { t } = useTranslation()
  const servers = usePublicServers()
  useWallLiveConnection()
  const live = useWallLiveStore((s) => s.live)
  const wsConnected = useWallLiveStore((s) => s.connected)
  const isLive = wsConnected !== false

  const [view, setView] = useState<'list' | 'grid'>(() => {
    try {
      return localStorage.getItem(WALL_VIEW_KEY) === 'grid' ? 'grid' : 'list'
    } catch {
      return 'list'
    }
  })
  const [countryFilter, setCountryFilter] = useState<string>('ALL')
  const [sortKey, setSortKey] = useState<SortKey>('default')
  const [sortOpen, setSortOpen] = useState<boolean>(true)
  const [selectedServerId, setSelectedServerId] = useState<number | null>(null)

  const setViewPersist = (v: 'list' | 'grid') => {
    setView(v)
    try {
      localStorage.setItem(WALL_VIEW_KEY, v)
    } catch {}
  }

  const list = servers.data ?? []

  // Country chip counts
  const countryStats = useMemo(() => {
    const map = new Map<string, { total: number; online: number }>()
    for (const s of list) {
      const cc = (s.country_code || '').toUpperCase()
      if (!cc) continue
      const cur = map.get(cc) ?? { total: 0, online: 0 }
      cur.total += 1
      if (s.online) cur.online += 1
      map.set(cc, cur)
    }
    return [...map.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
  }, [list])

  const filteredList = useMemo(() => {
    if (countryFilter === 'ALL') return list
    return list.filter((s) => (s.country_code || '').toUpperCase() === countryFilter)
  }, [list, countryFilter])

  const sortServers = (arr: PublicCard[]): PublicCard[] => {
    const copy = arr.slice()
    copy.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1
      switch (sortKey) {
        case 'cpu':
          return (live[b.id]?.cpu_pct ?? b.latest?.cpu_pct ?? -1) - (live[a.id]?.cpu_pct ?? a.latest?.cpu_pct ?? -1)
        case 'mem':
          return (live[b.id]?.mem_pct ?? b.latest?.mem_pct ?? -1) - (live[a.id]?.mem_pct ?? a.latest?.mem_pct ?? -1)
        case 'disk':
          return (maxDiskPct(live[b.id]?.disks_pct ?? b.latest?.disks_pct) ?? -1) - (maxDiskPct(live[a.id]?.disks_pct ?? a.latest?.disks_pct) ?? -1)
        case 'rx': {
          const arx = live[a.id]?.rx_bps ?? a.latest?.net_rx_bps ?? 0
          const brx = live[b.id]?.rx_bps ?? b.latest?.net_rx_bps ?? 0
          return brx - arx
        }
        case 'tx': {
          const atx = live[a.id]?.tx_bps ?? a.latest?.net_tx_bps ?? 0
          const btx = live[b.id]?.tx_bps ?? b.latest?.net_tx_bps ?? 0
          return btx - atx
        }
        case 'traffic':
          return (
            ((b.traffic_rx_bytes ?? 0) + (b.traffic_tx_bytes ?? 0)) -
            ((a.traffic_rx_bytes ?? 0) + (a.traffic_tx_bytes ?? 0))
          )
        case 'latency':
          return (avgLatency(a) ?? 99999) - (avgLatency(b) ?? 99999)
        case 'loss':
          return (avgLoss(b) ?? -1) - (avgLoss(a) ?? -1)
        case 'load':
          return (live[b.id]?.load_1 ?? b.latest?.load_1 ?? -1) - (live[a.id]?.load_1 ?? a.latest?.load_1 ?? -1)
        default:
          return a.alias.localeCompare(b.alias)
      }
    })
    return copy
  }

  if (servers.isLoading) return <div className="text-muted-foreground">{t('common.loading')}</div>
  if (servers.error) return <div className="text-err">{t('common.error')}</div>

  const total = list.length
  if (total === 0) {
    return <div className="text-muted-foreground">{t('wall.no_servers')}</div>
  }

  const onlineList = list.filter((s) => s.online)
  const onlineCount = onlineList.length
  const offlineCount = total - onlineCount
  const onlinePct = total > 0 ? Math.round((onlineCount / total) * 100) : 0

  const sumTrafficRx = list.reduce((a, s) => a + (s.traffic_rx_bytes ?? 0), 0)
  const sumTrafficTx = list.reduce((a, s) => a + (s.traffic_tx_bytes ?? 0), 0)

  const totalGroups = new Set(list.map((s) => s.group || '')).size

  // Group filtered servers by s.group
  const groups = new Map<string, PublicCard[]>()
  for (const s of filteredList) {
    const key = s.group || ''
    const arr = groups.get(key) ?? []
    arr.push(s)
    groups.set(key, arr)
  }
  const orderedGroups = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))

  const sortOptions: { key: SortKey; label: string }[] = [
    { key: 'default', label: t('wall.sort.default', 'Default') },
    { key: 'cpu', label: 'CPU ↓' },
    { key: 'mem', label: t('wall.sort.mem', 'Memory ↓') },
    { key: 'disk', label: t('wall.sort.disk', 'Disk ↓') },
    { key: 'rx', label: t('wall.sort.rx', 'Download ↓') },
    { key: 'tx', label: t('wall.sort.tx', 'Upload ↓') },
    { key: 'traffic', label: t('wall.sort.traffic', 'Traffic ↓') },
    { key: 'latency', label: t('wall.sort.latency', 'Latency ↑') },
    { key: 'loss', label: t('wall.sort.loss', 'Loss ↓') },
    { key: 'load', label: t('wall.sort.load', 'Load ↓') },
  ]
  const currentSortLabel = sortOptions.find((o) => o.key === sortKey)?.label ?? sortOptions[0].label

  const hasAnyNetquality = list.some((s) => (s.netquality?.length ?? 0) > 0)

  const selectedServer =
    selectedServerId != null ? list.find((s) => s.id === selectedServerId) ?? null : null

  return (
    <div className="flex flex-col gap-4">
      {/* Compact title row */}
      <div className="flex flex-wrap items-baseline gap-3">
        <div>
          <h1 className="font-mono font-semibold text-lg tracking-tight m-0">
            {t('wall.title', 'Server status')}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t('wall.subtitle', 'Public health overview — identifying data redacted.')}
          </p>
        </div>
      </div>

      {/* DStatus 3-panel Hero Telemetry Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.05fr_1.15fr_0.95fr] gap-3">
        {/* Panel 1: Node overview (3 crisp wells) */}
        <div className="shep-card rounded-lg p-3.5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 font-medium text-sm">
              <Server className="h-4 w-4 text-primary" />
              {t('wall.hero.nodes', 'Node status')}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-soft text-ok px-2 py-0.5 font-mono text-2xs">
              <span className="h-1.5 w-1.5 rounded-full bg-ok shep-pulse" />
              {onlinePct}%
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg bg-sunken border border-border/70 px-2.5 py-2.5 text-center">
              <div className="font-mono font-semibold text-title tabular-nums leading-tight">
                {total}
              </div>
              <div className="text-2xs text-muted-foreground mt-1">
                {t('wall.stat.nodes', 'Nodes')}
              </div>
            </div>
            <div className="rounded-lg bg-sunken border border-border/70 px-2.5 py-2.5 text-center">
              <div className="font-mono font-semibold text-title tabular-nums leading-tight text-ok">
                {onlineCount}
              </div>
              <div className="text-2xs text-ok mt-1">
                {t('wall.online', 'Online')}
              </div>
            </div>
            <div className="rounded-lg bg-sunken border border-border/70 px-2.5 py-2.5 text-center">
              <div
                className={cn(
                  'font-mono font-semibold text-title tabular-nums leading-tight',
                  offlineCount > 0 ? 'text-err' : 'text-muted-foreground',
                )}
              >
                {offlineCount}
              </div>
              <div className={cn('text-2xs mt-1', offlineCount > 0 ? 'text-err' : 'text-muted-foreground')}>
                {t('wall.offline', 'Offline')}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t text-2xs font-mono text-muted-foreground">
            <span>
              {countryStats.length} {t('wall.hero.regions', 'regions')} · {totalGroups}{' '}
              {t('wall.hero.groups', 'groups')}
            </span>
            <span className={isLive ? 'text-ok' : 'text-muted-foreground'}>
              {isLive ? 'LIVE' : '30s'}
            </span>
          </div>
        </div>

        {/* Panel 2: Network overview */}
        <NetworkHeroPanel
          online={onlineList}
          sumRx={sumTrafficRx}
          sumTx={sumTrafficTx}
        />

        {/* Panel 3: Dotted Globe Telemetry */}
        <DottedGlobe servers={list} />
      </div>

      {/* Country filter chips */}
      {countryStats.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCountryFilter('ALL')}
            className={cn(
              'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-xs transition-colors',
              countryFilter === 'ALL'
                ? 'bg-accent border-primary/50 text-accent-foreground font-medium'
                : 'bg-elev border-border text-muted-foreground hover:text-foreground hover:border-strong',
            )}
          >
            <span>{t('filter.all', 'All')}</span>
            <span className="font-mono text-2xs px-1 rounded bg-sunken text-muted-foreground">
              {total}
            </span>
          </button>
          {countryStats.map(([cc, st]) => {
            const partial = st.online < st.total
            const active = countryFilter === cc
            return (
              <button
                key={cc}
                type="button"
                onClick={() => setCountryFilter(active ? 'ALL' : cc)}
                className={cn(
                  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-xs transition-colors',
                  active
                    ? 'bg-accent border-primary/50 text-accent-foreground font-medium'
                    : 'bg-elev border-border text-foreground hover:border-strong',
                )}
              >
                <CountryFlag code={cc} />
                <span className="font-mono text-xs">{cc}</span>
                <span
                  className={cn(
                    'font-mono text-2xs px-1 rounded',
                    partial ? 'bg-warn-soft text-warn' : 'bg-sunken text-muted-foreground',
                  )}
                >
                  {partial ? `${st.online}/${st.total}` : st.total}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {/* Collapsible Sort & View Bar */}
      <div className="shep-card rounded-lg px-3 py-2 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-accent/70 text-accent-foreground text-xs font-medium">
            <SlidersHorizontal className="h-3 w-3" />
            {t('wall.sort.label', 'Sort')}: <span className="font-mono">{currentSortLabel}</span>
          </span>

          <div className="ml-auto flex items-center gap-2">
            <Seg
              value={view}
              onChange={setViewPersist}
              size="sm"
              options={[
                { value: 'list' as const, icon: Rows3, label: t('view.list', 'List') },
                { value: 'grid' as const, icon: LayoutGrid, label: t('view.grid', 'Grid') },
              ]}
            />
            <button
              type="button"
              onClick={() => setSortOpen((v) => !v)}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-md border bg-sunken text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              {sortOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">
                {sortOpen ? t('wall.sort.collapse', 'Hide') : t('wall.sort.expand', 'Sort')}
              </span>
            </button>
          </div>
        </div>

        {sortOpen && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-border/70">
            {sortOptions.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setSortKey(opt.key)}
                className={cn(
                  'h-6 px-2.5 rounded-md border text-2xs font-mono transition-colors',
                  sortKey === opt.key
                    ? 'bg-accent border-primary/50 text-accent-foreground font-medium'
                    : 'bg-sunken/80 border-border text-muted-foreground hover:text-foreground hover:border-strong',
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Groups */}
      {orderedGroups.map(([group, ss]) => {
        const groupOnline = ss.filter((s) => s.online).length
        const ordered = sortServers(ss)
        return (
          <section key={group} className="flex flex-col gap-2.5">
            {/* Group header */}
            <div className="flex items-baseline gap-3 border-b border-dashed px-0.5 pt-0.5 pb-2">
              <h2 className="font-mono text-sm font-medium tracking-tight m-0 whitespace-nowrap">
                {group || t('wall.ungrouped', 'Ungrouped')}
              </h2>
              <span className="font-mono text-2xs text-muted-foreground">
                {groupOnline}/{ss.length} {t('wall.online', 'online')}
              </span>
            </div>

            {view === 'list' ? (
              <ServerListTable
                servers={ordered}
                showNetquality={hasAnyNetquality}
                onSelect={(id) => setSelectedServerId(id)}
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {ordered.map((s) => (
                  <WallServerCard
                    key={s.id}
                    server={s}
                    onSelect={() => setSelectedServerId(s.id)}
                  />
                ))}
              </div>
            )}
          </section>
        )
      })}

      {/* Full DStatus-style detail modal on card/row click */}
      <Dialog open={selectedServer != null} onOpenChange={(open) => !open && setSelectedServerId(null)}>
        <DialogContent className="max-w-5xl w-[calc(100vw-2rem)] max-h-[88dvh] overflow-y-auto p-4 sm:p-5 bg-background border-strong">
          <DialogTitle className="sr-only">
            {selectedServer?.alias ?? t('wall.title', 'Server status')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('wall.detail_desc', 'Real-time and historical server telemetry')}
          </DialogDescription>
          {selectedServer && <PublicServerDetailView card={selectedServer} mode="modal" />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function NetworkHeroPanel({
  online,
  sumRx,
  sumTx,
}: {
  online: PublicCard[]
  sumRx: number
  sumTx: number
}) {
  const { t } = useTranslation()
  const live = useWallLiveStore((s) => s.live)
  const wsConnected = useWallLiveStore((s) => s.connected)
  const isLive = wsConnected !== false
  const rx = online.reduce((a, s) => a + (live[s.id]?.rx_bps ?? s.latest?.net_rx_bps ?? 0), 0)
  const tx = online.reduce((a, s) => a + (live[s.id]?.tx_bps ?? s.latest?.net_tx_bps ?? 0), 0)

  // Compute aggregate ISP latencies & packet loss when netquality samples exist
  const ispAvg = useMemo(() => {
    const sums: Record<string, { rttSum: number; rttN: number; lossSum: number; lossN: number }> = {}
    for (const s of online) {
      for (const nq of s.netquality ?? []) {
        const cur = sums[nq.isp] ?? { rttSum: 0, rttN: 0, lossSum: 0, lossN: 0 }
        if (nq.rtt_avg_ms > 0) {
          cur.rttSum += nq.rtt_avg_ms
          cur.rttN += 1
        }
        cur.lossSum += nq.loss_pct
        cur.lossN += 1
        sums[nq.isp] = cur
      }
    }
    return (['telecom', 'unicom', 'mobile', 'overseas'] as const)
      .filter((k) => (sums[k]?.lossN ?? 0) > 0)
      .map((k) => ({
        isp: k,
        ms: sums[k].rttN > 0 ? Math.round(sums[k].rttSum / sums[k].rttN) : null,
        loss: sums[k].lossSum / sums[k].lossN,
      }))
  }, [online])

  // Visual bar scale against a 1 Gbps reference
  const rxPct = Math.min(100, Math.max(rx > 0 ? 4 : 0, (rx / 125_000_000) * 100))
  const txPct = Math.min(100, Math.max(tx > 0 ? 4 : 0, (tx / 125_000_000) * 100))

  return (
    <div className="shep-card rounded-lg p-3.5 flex flex-col justify-between gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 font-medium text-sm">
          <ArrowDownUp className="h-4 w-4 text-metric-tx" />
          {t('wall.hero.network', 'Network overview')}
        </span>
        <div className="flex items-center gap-1.5 font-mono text-2xs">
          <span className="rounded-full bg-ok-soft text-ok px-2 py-0.5">
            ↓ {bytes(sumRx)}
          </span>
          <span className="rounded-full bg-accent text-accent-foreground px-2 py-0.5">
            ↑ {bytes(sumTx)}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <div className="rounded-lg bg-sunken border border-border/70 px-3 py-2.5">
          <div className="font-mono font-semibold text-lg tabular-nums text-metric-rx truncate">
            ↓ {bps(rx)}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <div className="flex-1 h-1.5 rounded-full bg-background overflow-hidden">
              <div
                className="h-full rounded-full bg-metric-rx transition-[width] duration-300"
                style={{ width: `${rxPct}%` }}
              />
            </div>
            <span className="font-mono text-2xs text-fg-dim">RX</span>
          </div>
        </div>

        <div className="rounded-lg bg-sunken border border-border/70 px-3 py-2.5">
          <div className="font-mono font-semibold text-lg tabular-nums text-metric-tx truncate">
            ↑ {bps(tx)}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <div className="flex-1 h-1.5 rounded-full bg-background overflow-hidden">
              <div
                className="h-full rounded-full bg-metric-tx transition-[width] duration-300"
                style={{ width: `${txPct}%` }}
              />
            </div>
            <span className="font-mono text-2xs text-fg-dim">TX</span>
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between pt-2 border-t text-2xs font-mono text-muted-foreground">
        {ispAvg.length > 0 ? (
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 truncate">
            {ispAvg.map((x) => {
              const lTone = lossTone(x.loss)
              const ispName = t(`netquality.isp.${x.isp}`, ISP_FALLBACK[x.isp])
              return (
                <span
                  key={x.isp}
                  title={`${ispName}: ${x.ms != null ? `${x.ms}ms` : '—'} · ${t('wall.loss', 'Loss')} ${formatLossPct(x.loss)}`}
                  className="inline-flex items-center gap-1"
                >
                  <span>{ispName}</span>
                  <b className={cn(x.ms == null ? 'text-err' : 'text-foreground')}>
                    {x.ms != null ? `${x.ms}ms` : t('public_detail.nq_timeout', 'Timeout')}
                  </b>
                  {x.loss >= 0.05 && (
                    <span
                      className={cn(
                        'font-semibold',
                        lTone === 'err' ? 'text-err' : 'text-warn',
                      )}
                    >
                      {formatLossPct(x.loss)}
                    </span>
                  )}
                </span>
              )
            })}
          </span>
        ) : (
          <span>{t('wall.stat.realtime', 'Realtime')} · {t('wall.stat.traffic', 'Traffic')}</span>
        )}
        <span className="text-fg-dim shrink-0">{isLive ? '2s' : '30s'}</span>
      </div>
    </div>
  )
}

// ── List view ─────────────────────────────────────────────────────────────────

function ServerListTable({
  servers,
  showNetquality,
  onSelect,
}: {
  servers: PublicCard[]
  showNetquality: boolean
  onSelect: (id: number) => void
}) {
  const { t } = useTranslation()
  return (
    <Table style={{ minWidth: showNetquality ? 1020 : 900 }}>
      <TableHeader className="[&_th]:bg-elev [&_th]:px-3.5 [&_th]:py-2.5">
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('wall.col.node', 'Node')}</TableHead>
          <TableHead>{t('wall.col.platform', 'Platform')}</TableHead>
          <TableHead style={{ minWidth: 120 }}>CPU</TableHead>
          <TableHead style={{ minWidth: 120 }}>{t('wall.col.memory', 'Memory')}</TableHead>
          <TableHead style={{ minWidth: 120 }}>{t('wall.col.disk', 'Disk')}</TableHead>
          <TableHead>{t('wall.col.network', 'Network ↓↑')}</TableHead>
          <TableHead>{t('wall.col.traffic', 'Traffic ↓↑')}</TableHead>
          {showNetquality && (
            <TableHead>{t('wall.col.quality', 'Latency / Loss')}</TableHead>
          )}
          <TableHead className="text-right">{t('wall.col.load', 'Load')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="[&_td]:px-3.5 [&_td]:py-2.5">
        {servers.map((s) => (
          <ServerListRow
            key={s.id}
            server={s}
            showNetquality={showNetquality}
            onSelect={() => onSelect(s.id)}
          />
        ))}
      </TableBody>
    </Table>
  )
}

function ServerListRow({
  server: s,
  showNetquality,
  onSelect,
}: {
  server: PublicCard
  showNetquality: boolean
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const live = useLiveNet(s.id)
  const cpuPct = live?.cpu_pct ?? s.latest?.cpu_pct
  const memPct = live?.mem_pct ?? s.latest?.mem_pct
  const diskPct = maxDiskPct(live?.disks_pct ?? s.latest?.disks_pct)
  const load1 = live?.load_1 ?? s.latest?.load_1
  const netIfaces = live?.net_ifaces ?? s.latest?.net_ifaces ?? []
  const lat = avgLatency(s)
  const loss = avgLoss(s)
  const hasNq = (s.netquality?.length ?? 0) > 0
  const lTone = lossTone(loss)
  const nqBreakdown = hasNq
    ? s.netquality!
        .map((n) => {
          const name = t(`netquality.isp.${n.isp}`, ISP_FALLBACK[n.isp])
          const rttStr = n.rtt_avg_ms > 0 ? `${Math.round(n.rtt_avg_ms)}ms` : t('public_detail.nq_timeout', 'Timeout')
          return `${name} ${rttStr} (${formatLossPct(n.loss_pct)})`
        })
        .join(' · ')
    : undefined

  return (
    <TableRow
      className="cursor-pointer"
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
    >
      {/* Node */}
      <TableCell>
        <span className="flex items-center gap-2 min-w-0">
          <OnlineDot online={s.online} />
          <CountryFlag code={s.country_code} />
          <span className="font-mono font-medium truncate">{s.alias}</span>
        </span>
      </TableCell>
      {/* Platform */}
      <TableCell>
        {s.online ? (
          <span className="font-mono text-xs text-muted-foreground">
            {s.platform ?? ''}
            {s.arch ? <span className="text-fg-dim"> · {s.arch}</span> : null}
          </span>
        ) : (
          <span className="text-fg-dim">—</span>
        )}
      </TableCell>
      {/* CPU */}
      <TableCell>
        {s.online && cpuPct != null ? (
          <MetricBar label="" value={cpuPct} channel="cpu" />
        ) : (
          <span className="text-fg-dim">—</span>
        )}
      </TableCell>
      {/* Memory */}
      <TableCell>
        {s.online && memPct != null ? (
          <MetricBar label="" value={memPct} channel="mem" />
        ) : (
          <span className="text-fg-dim">—</span>
        )}
      </TableCell>
      {/* Disk */}
      <TableCell>
        {s.online && diskPct != null ? (
          <MetricBar label="" value={diskPct} channel="disk" />
        ) : (
          <span className="text-fg-dim">—</span>
        )}
      </TableCell>
      {/* Network ↓↑ */}
      <TableCell>
        {s.online ? (
          netIfaces.length > 1 ? (
            <div className="flex flex-col gap-0.5 font-mono tabular-nums text-2xs whitespace-nowrap">
              {netIfaces.slice(0, 3).map((nic) => (
                <div key={nic.name} className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">{nic.name}</span>
                  <span className="text-metric-rx">↓ {bps(nic.rx_bps)}</span>
                  <span className="text-metric-tx">↑ {bps(nic.tx_bps)}</span>
                </div>
              ))}
              {netIfaces.length > 3 && (
                <span className="text-fg-dim">+{netIfaces.length - 3} NICs</span>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-[1px] font-mono tabular-nums text-2xs whitespace-nowrap">
              <LiveNetCell id={s.id} fallbackRx={s.latest?.net_rx_bps ?? 0} fallbackTx={s.latest?.net_tx_bps ?? 0}>
                {(rx, tx) => (
                  <>
                    <span className="text-metric-rx">↓ {bps(rx)}</span>
                    <span className="text-metric-tx">↑ {bps(tx)}</span>
                  </>
                )}
              </LiveNetCell>
            </div>
          )
        ) : (
          <span className="text-fg-dim">—</span>
        )}
      </TableCell>
      {/* Traffic ↓↑ */}
      <TableCell>
        <div className="flex flex-col gap-[1px] font-mono tabular-nums text-2xs text-muted-foreground whitespace-nowrap">
          <span>↓ {bytes(s.traffic_rx_bytes ?? 0)}</span>
          <span>↑ {bytes(s.traffic_tx_bytes ?? 0)}</span>
        </div>
      </TableCell>
      {/* Quality (Latency / Loss) */}
      {showNetquality && (
        <TableCell title={nqBreakdown}>
          {s.online && hasNq ? (
            <div className="flex items-center gap-1.5 font-mono tabular-nums text-2xs whitespace-nowrap">
              <span
                className={cn(
                  'font-semibold',
                  lat == null ? 'text-err' : lat > 160 ? 'text-warn' : 'text-foreground',
                )}
              >
                {lat != null ? `${Math.round(lat)}ms` : t('public_detail.nq_timeout', 'Timeout')}
              </span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 leading-none font-medium',
                  lTone === 'err' && 'bg-err-soft text-err',
                  lTone === 'warn' && 'bg-warn-soft text-warn',
                  lTone === 'ok' && 'bg-ok-soft text-ok',
                  lTone === 'neutral' && 'bg-sunken text-muted-foreground',
                )}
              >
                {formatLossPct(loss)}
              </span>
            </div>
          ) : (
            <span className="text-fg-dim">—</span>
          )}
        </TableCell>
      )}
      {/* Load */}
      <TableCell className="text-right font-mono tabular-nums text-sm">
        {s.online && load1 != null ? load1.toFixed(2) : <span className="text-fg-dim">—</span>}
      </TableCell>
    </TableRow>
  )
}

// ── DStatus-inspired Grid card ────────────────────────────────────────────────

function WallServerCard({
  server: s,
  onSelect,
}: {
  server: PublicCard
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const live = useLiveNet(s.id)
  const l = s.latest
  const hasMetrics = s.online && (l != null || live?.cpu_pct != null)
  const cpuPct = live?.cpu_pct ?? l?.cpu_pct ?? 0
  const memPct = live?.mem_pct ?? l?.mem_pct ?? 0
  const disksPct = live?.disks_pct ?? l?.disks_pct ?? []
  const diskPct = maxDiskPct(disksPct) ?? 0
  const load1 = live?.load_1 ?? l?.load_1 ?? 0
  const tcpConn = live?.tcp_conn ?? l?.tcp_conn ?? 0
  const netIfaces = live?.net_ifaces ?? l?.net_ifaces ?? []
  const top = !hasMetrics ? -1 : Math.max(cpuPct, memPct, ...disksPct)
  const st: 'ok' | 'warn' | 'err' | 'offline' = !s.online
    ? 'offline'
    : top >= 92
      ? 'err'
      : top >= 80
        ? 'warn'
        : 'ok'

  const lat = avgLatency(s)
  const loss = avgLoss(s)
  const totalTraffic = (s.traffic_rx_bytes ?? 0) + (s.traffic_tx_bytes ?? 0)
  const heartbeat = buildHeartbeatSegments(s)

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className={cn(
        'shep-card rounded-lg p-3.5 flex flex-col gap-2.5 cursor-pointer transition-all hover:border-primary/70 hover:-translate-y-[1px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        st === 'warn' && 'border-warn/50',
        st === 'err' && 'border-err/50',
        st === 'offline' && 'opacity-70',
      )}
    >
      {/* Top row: dot + flag + alias + platform badge */}
      <div className="flex items-center gap-2 min-w-0">
        <OnlineDot online={s.online} />
        <CountryFlag code={s.country_code} />
        <span className="font-mono font-semibold text-sm truncate flex-1">{s.alias}</span>
        {s.online && (s.platform || s.arch) && (
          <span className="font-mono text-2xs text-muted-foreground bg-sunken border border-border/60 rounded px-1.5 py-0.5 shrink-0">
            {s.platform ?? ''}
            {s.arch ? ` · ${s.arch}` : ''}
          </span>
        )}
      </div>

      {hasMetrics ? (
        <>
          {/* 2×2 Color-Coded Quad Metric Bars (DStatus signature) */}
          <div className="grid grid-cols-2 gap-x-3 gap-y-2">
            <QuadBar label="CPU" valueText={`${cpuPct.toFixed(1)}%`} pct={cpuPct} channel="cpu" />
            <QuadBar label={t('metric.mem', 'MEM')} valueText={`${memPct.toFixed(1)}%`} pct={memPct} channel="mem" />
            <QuadBar label={t('metric.disk', 'DSK')} valueText={`${diskPct.toFixed(0)}%`} pct={diskPct} channel="disk" />
            <QuadBar
              label={t('wall.stat.traffic', 'Traffic')}
              valueText={bytes(totalTraffic)}
              pct={Math.min(100, totalTraffic > 0 ? Math.max(8, Math.log10(totalTraffic / 1e8 + 1) * 32) : 0)}
              channel="traffic"
            />
          </div>

          {/* Dual-column realtime Rx/Tx + paired cumulative traffic */}
          <div className="py-2 border-y border-border/70 font-mono tabular-nums space-y-1.5">
            <div className="grid grid-cols-2 gap-2.5">
              <LiveNetCell id={s.id} fallbackRx={l?.net_rx_bps ?? 0} fallbackTx={l?.net_tx_bps ?? 0}>
                {(rx, tx) => (
                  <>
                    <div>
                      <div className="text-xs font-semibold text-metric-rx truncate">↓ {bps(rx)}</div>
                      <div className="text-2xs text-muted-foreground mt-0.5">↓ {bytes(s.traffic_rx_bytes ?? 0)}</div>
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-metric-tx truncate">↑ {bps(tx)}</div>
                      <div className="text-2xs text-muted-foreground mt-0.5">↑ {bytes(s.traffic_tx_bytes ?? 0)}</div>
                    </div>
                  </>
                )}
              </LiveNetCell>
            </div>
            {netIfaces.length > 1 && (
              <div className="pt-1.5 border-t border-border/50 space-y-1">
                {netIfaces.slice(0, 3).map((nic) => (
                  <div key={nic.name} className="flex items-center justify-between gap-2 text-2xs">
                    <span className="text-muted-foreground truncate">{nic.name}</span>
                    <span className="flex items-center gap-2 shrink-0">
                      <span className="text-metric-rx">↓ {bps(nic.rx_bps)}</span>
                      <span className="text-metric-tx">↑ {bps(nic.tx_bps)}</span>
                    </span>
                  </div>
                ))}
                {netIfaces.length > 3 && (
                  <div className="text-2xs text-fg-dim">+{netIfaces.length - 3} NICs</div>
                )}
              </div>
            )}
          </div>

          {/* Latency & Loss + 24-segment health bar */}
          <div>
            <div className="flex items-center justify-between font-mono text-2xs mb-1.5">
              {(s.netquality?.length ?? 0) > 0 ? (
                <>
                  <span className="text-muted-foreground">
                    {t('wall.latency', 'Latency')}{' '}
                    <b className={cn(lat == null ? 'text-err' : lat > 160 ? 'text-warn' : 'text-ok')}>
                      {lat != null ? `${Math.round(lat)} ms` : t('public_detail.nq_timeout', 'Timeout')}
                    </b>
                  </span>
                  <span className="text-muted-foreground">
                    {t('wall.loss', 'Loss')}{' '}
                    <b
                      className={cn(
                        lossTone(loss) === 'err' && 'text-err',
                        lossTone(loss) === 'warn' && 'text-warn',
                        lossTone(loss) === 'ok' && 'text-ok',
                      )}
                    >
                      {formatLossPct(loss)}
                    </b>
                  </span>
                </>
              ) : (
                <>
                  <span className="text-muted-foreground">
                    load <b className="text-foreground">{load1.toFixed(2)}</b>
                  </span>
                  <span className="text-muted-foreground">
                    TCP <b className="text-foreground">{tcpConn}</b>
                  </span>
                </>
              )}
            </div>
            <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[2px] h-2" aria-hidden>
              {heartbeat.map((seg, i) => (
                <span
                  key={i}
                  className={cn(
                    'rounded-[1.5px]',
                    seg === 'ok' && 'bg-ok',
                    seg === 'warn' && 'bg-warn',
                    seg === 'err' && 'bg-err',
                  )}
                />
              ))}
            </div>
          </div>

          {/* Footer: group pill + load/tcp */}
          <div className="flex items-center justify-between pt-1 border-t border-border/50 text-2xs font-mono">
            {s.group ? (
              <span className="rounded-full bg-accent/60 text-accent-foreground px-2 py-0.5 truncate max-w-[150px]">
                {s.group}
              </span>
            ) : (
              <span className="text-fg-dim">{t('wall.ungrouped', 'Ungrouped')}</span>
            )}
            {(s.netquality?.length ?? 0) > 0 && (
              <span className="text-muted-foreground">
                load {load1.toFixed(2)} · TCP {tcpConn}
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="py-5 text-center font-mono text-2xs text-fg-dim">
          {s.online
            ? t('public_detail.waiting_telemetry', 'Waiting for telemetry…')
            : t('wall.offline', 'offline')}
        </div>
      )}
    </div>
  )
}

function QuadBar({
  label,
  valueText,
  pct,
  channel,
}: {
  label: string
  valueText: string
  pct: number
  channel: 'cpu' | 'mem' | 'disk' | 'traffic'
}) {
  const alert = channel !== 'traffic' && pct >= 92
  const warn = channel !== 'traffic' && !alert && pct >= 80
  const fill = alert
    ? 'bg-err'
    : warn
      ? 'bg-warn'
      : channel === 'cpu'
        ? 'bg-metric-cpu'
        : channel === 'mem'
          ? 'bg-metric-mem'
          : channel === 'disk'
            ? 'bg-metric-disk'
            : 'bg-metric-traffic'
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between font-mono text-2xs mb-1 gap-1">
        <span className="text-muted-foreground truncate">{label}</span>
        <span className={cn('font-medium tabular-nums shrink-0', alert && 'text-err', warn && 'text-warn')}>
          {valueText}
        </span>
      </div>
      <div className="h-1 rounded-full bg-sunken overflow-hidden">
        <div
          className={cn('h-full rounded-full transition-[width] duration-300', fill)}
          style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
        />
      </div>
    </div>
  )
}
