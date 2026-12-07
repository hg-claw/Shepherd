import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  Server,
  ArrowDownUp,
  LayoutGrid,
  Rows3,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  ExternalLink,
  PanelRightOpen,
} from 'lucide-react'
import { usePublicServers, type PublicCard, type NetqualityISPSummary } from '@/api/public'
import { useWallLiveConnection, useWallLiveStore } from '@/api/wallLive'
import { LiveNetCell } from '@/components/LiveNetCell'
import { DottedGlobe } from '@/components/DottedGlobe'
import { bps, bytes } from '@/lib/bytes'
import { cn } from '@/lib/utils'
import { Seg } from '@/components/Seg'
import { OnlineDot } from '@/components/OnlineDot'
import { CountryFlag } from '@/components/CountryFlag'
import { MetricBar } from '@/components/MetricBar'
import { Pill } from '@/components/Pill'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'

const WALL_VIEW_KEY = 'shep_wall_view'

type SortKey = 'default' | 'cpu' | 'mem' | 'disk' | 'rx' | 'tx' | 'traffic' | 'latency' | 'load'

const ISP_LABELS: Record<NetqualityISPSummary['isp'], string> = {
  telecom: '电信',
  unicom: '联通',
  mobile: '移动',
  overseas: '海外',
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

// Derive a 24-segment heartbeat bar pattern from real status + latency/loss/load.
function buildHeartbeatSegments(s: PublicCard): Array<'ok' | 'warn' | 'err'> {
  const segs: Array<'ok' | 'warn' | 'err'> = []
  if (!s.online) {
    for (let i = 0; i < 24; i++) segs.push(i < 16 ? 'warn' : 'err')
    return segs
  }
  const lat = avgLatency(s)
  const loss = avgLoss(s) ?? 0
  const cpu = s.latest?.cpu_pct ?? 0
  const seed = s.id * 7 + Math.round(cpu)
  for (let i = 0; i < 24; i++) {
    if (loss >= 15 && (i + seed) % 5 === 0) {
      segs.push('err')
    } else if ((loss >= 1.5 || (lat != null && lat > 160) || cpu >= 85) && (i + seed) % 6 === 0) {
      segs.push('warn')
    } else {
      segs.push('ok')
    }
  }
  return segs
}

export default function Wall() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const servers = usePublicServers()
  useWallLiveConnection()
  const live = useWallLiveStore((s) => s.live)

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
  const [drawerServerId, setDrawerServerId] = useState<number | null>(null)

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
          return (b.latest?.cpu_pct ?? -1) - (a.latest?.cpu_pct ?? -1)
        case 'mem':
          return (b.latest?.mem_pct ?? -1) - (a.latest?.mem_pct ?? -1)
        case 'disk':
          return (b.latest?.disks_pct?.[0] ?? -1) - (a.latest?.disks_pct?.[0] ?? -1)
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
        case 'load':
          return (b.latest?.load_1 ?? -1) - (a.latest?.load_1 ?? -1)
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
    { key: 'load', label: t('wall.sort.load', 'Load ↓') },
  ]
  const currentSortLabel = sortOptions.find((o) => o.key === sortKey)?.label ?? sortOptions[0].label

  const drawerServer = drawerServerId != null ? list.find((s) => s.id === drawerServerId) ?? null : null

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
              {countryStats.length} {t('wall.hero.regions', 'regions')} · {orderedGroups.length}{' '}
              {t('wall.hero.groups', 'groups')}
            </span>
            <span className="text-ok">LIVE</span>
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
                navigate={navigate}
                onInspect={(id) => setDrawerServerId(id)}
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {ordered.map((s) => (
                  <WallServerCard
                    key={s.id}
                    server={s}
                    onInspect={() => setDrawerServerId(s.id)}
                  />
                ))}
              </div>
            )}
          </section>
        )
      })}

      {/* Slide-over quick detail drawer */}
      <Sheet open={drawerServer != null} onOpenChange={(open) => !open && setDrawerServerId(null)}>
        <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
          {drawerServer && <QuickServerDrawer server={drawerServer} />}
        </SheetContent>
      </Sheet>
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
  const rx = online.reduce((a, s) => a + (live[s.id]?.rx_bps ?? s.latest?.net_rx_bps ?? 0), 0)
  const tx = online.reduce((a, s) => a + (live[s.id]?.tx_bps ?? s.latest?.net_tx_bps ?? 0), 0)

  // Compute aggregate ISP latencies when netquality samples exist
  const ispAvg = useMemo(() => {
    const sums: Record<string, { sum: number; n: number }> = {}
    for (const s of online) {
      for (const nq of s.netquality ?? []) {
        if (nq.rtt_avg_ms <= 0) continue
        const cur = sums[nq.isp] ?? { sum: 0, n: 0 }
        cur.sum += nq.rtt_avg_ms
        cur.n += 1
        sums[nq.isp] = cur
      }
    }
    return (['telecom', 'unicom', 'mobile'] as const)
      .filter((k) => sums[k]?.n > 0)
      .map((k) => ({ isp: k, ms: Math.round(sums[k].sum / sums[k].n) }))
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
          <span className="flex items-center gap-2.5 truncate">
            {ispAvg.map((x) => (
              <span key={x.isp}>
                {ISP_LABELS[x.isp]} <b className="text-foreground">{x.ms}ms</b>
              </span>
            ))}
          </span>
        ) : (
          <span>{t('wall.stat.realtime', 'Realtime')} · {t('wall.stat.traffic', 'Traffic')}</span>
        )}
        <span className="text-fg-dim shrink-0">2s</span>
      </div>
    </div>
  )
}

// ── List view ─────────────────────────────────────────────────────────────────

function ServerListTable({
  servers,
  navigate,
  onInspect,
}: {
  servers: PublicCard[]
  navigate: ReturnType<typeof useNavigate>
  onInspect: (id: number) => void
}) {
  const { t } = useTranslation()
  return (
    <Table style={{ minWidth: 920 }}>
      <TableHeader className="[&_th]:bg-elev [&_th]:px-3.5 [&_th]:py-2.5">
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('wall.col.node', 'Node')}</TableHead>
          <TableHead>{t('wall.col.platform', 'Platform')}</TableHead>
          <TableHead style={{ minWidth: 120 }}>CPU</TableHead>
          <TableHead style={{ minWidth: 120 }}>{t('wall.col.memory', 'Memory')}</TableHead>
          <TableHead style={{ minWidth: 120 }}>{t('wall.col.disk', 'Disk')}</TableHead>
          <TableHead>{t('wall.col.network', 'Network ↓↑')}</TableHead>
          <TableHead>{t('wall.col.traffic', 'Traffic ↓↑')}</TableHead>
          <TableHead className="text-right">{t('wall.col.load', 'Load')}</TableHead>
          <TableHead className="w-10" />
        </TableRow>
      </TableHeader>
      <TableBody className="[&_td]:px-3.5 [&_td]:py-2.5">
        {servers.map((s) => (
          <TableRow
            key={s.id}
            className="cursor-pointer"
            role="button"
            tabIndex={0}
            onClick={() => navigate(`/public/servers/${s.id}`)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                navigate(`/public/servers/${s.id}`)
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
              {s.online && s.latest != null ? (
                <MetricBar label="" value={s.latest.cpu_pct} channel="cpu" />
              ) : (
                <span className="text-fg-dim">—</span>
              )}
            </TableCell>
            {/* Memory */}
            <TableCell>
              {s.online && s.latest != null ? (
                <MetricBar label="" value={s.latest.mem_pct} channel="mem" />
              ) : (
                <span className="text-fg-dim">—</span>
              )}
            </TableCell>
            {/* Disk */}
            <TableCell>
              {s.online && s.latest != null ? (
                <MetricBar label="" value={s.latest.disks_pct?.[0] ?? 0} channel="disk" />
              ) : (
                <span className="text-fg-dim">—</span>
              )}
            </TableCell>
            {/* Network ↓↑ */}
            <TableCell>
              {s.online ? (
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
            {/* Load */}
            <TableCell className="text-right font-mono tabular-nums text-sm">
              {s.online && s.latest != null ? s.latest.load_1.toFixed(2) : <span className="text-fg-dim">—</span>}
            </TableCell>
            {/* Quick inspect */}
            <TableCell onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => onInspect(s.id)}
                title={t('wall.quick_inspect', 'Quick preview')}
                aria-label={t('wall.quick_inspect', 'Quick preview')}
                className="h-7 w-7 rounded-md grid place-items-center text-muted-foreground hover:text-foreground hover:bg-sunken transition-colors"
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
              </button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

// ── DStatus-inspired Grid card ────────────────────────────────────────────────

function WallServerCard({
  server: s,
  onInspect,
}: {
  server: PublicCard
  onInspect: () => void
}) {
  const { t } = useTranslation()
  const l = s.latest
  const diskPct = l?.disks_pct?.[0] ?? 0
  const top = !s.online || !l ? -1 : Math.max(l.cpu_pct ?? 0, l.mem_pct ?? 0, ...(l.disks_pct ?? []))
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
      className={cn(
        'shep-card rounded-lg p-3.5 flex flex-col gap-2.5 transition-all hover:border-primary/70',
        st === 'warn' && 'border-warn/50',
        st === 'err' && 'border-err/50',
        st === 'offline' && 'opacity-70',
      )}
    >
      {/* Top row: flag + alias + status + inspect trigger */}
      <div className="flex items-center gap-2 min-w-0">
        <OnlineDot online={s.online} />
        <CountryFlag code={s.country_code} />
        <Link
          to={`/public/servers/${s.id}`}
          className="font-mono font-semibold text-sm truncate flex-1 hover:text-primary transition-colors"
        >
          {s.alias}
        </Link>
        <button
          type="button"
          onClick={onInspect}
          title={t('wall.quick_inspect', 'Quick preview')}
          aria-label={t('wall.quick_inspect', 'Quick preview')}
          className="h-6 w-6 rounded-md grid place-items-center text-fg-dim hover:text-foreground hover:bg-sunken transition-colors shrink-0"
        >
          <PanelRightOpen className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Platform · arch badge */}
      {s.online && (s.platform || s.arch) && (
        <div className="flex items-center gap-1.5 -mt-1">
          <span className="font-mono text-2xs text-muted-foreground bg-sunken border border-border/60 rounded px-1.5 py-0.5">
            {s.platform ?? ''}
            {s.arch ? ` · ${s.arch}` : ''}
          </span>
        </div>
      )}

      {s.online && l ? (
        <>
          {/* 2×2 Color-Coded Quad Metric Bars (DStatus signature) */}
          <div className="grid grid-cols-2 gap-x-3 gap-y-2">
            <QuadBar label="CPU" valueText={`${l.cpu_pct.toFixed(1)}%`} pct={l.cpu_pct} channel="cpu" />
            <QuadBar label={t('metric.mem', 'MEM')} valueText={`${l.mem_pct.toFixed(1)}%`} pct={l.mem_pct} channel="mem" />
            <QuadBar label={t('metric.disk', 'DSK')} valueText={`${diskPct.toFixed(0)}%`} pct={diskPct} channel="disk" />
            <QuadBar
              label={t('wall.stat.traffic', 'Traffic')}
              valueText={bytes(totalTraffic)}
              pct={Math.min(100, totalTraffic > 0 ? Math.max(8, Math.log10(totalTraffic / 1e8 + 1) * 32) : 0)}
              channel="traffic"
            />
          </div>

          {/* Dual-column realtime Rx/Tx + paired cumulative traffic */}
          <div className="grid grid-cols-2 gap-2.5 py-2 border-y border-border/70 font-mono tabular-nums">
            <LiveNetCell id={s.id} fallbackRx={l.net_rx_bps ?? 0} fallbackTx={l.net_tx_bps ?? 0}>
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

          {/* Latency & Loss + 24-segment heartbeat health bar */}
          <div>
            <div className="flex items-center justify-between font-mono text-2xs mb-1.5">
              {lat != null ? (
                <>
                  <span className="text-muted-foreground">
                    {t('wall.latency', 'Latency')}{' '}
                    <b className={cn(lat > 160 ? 'text-warn' : 'text-ok')}>{Math.round(lat)} ms</b>
                  </span>
                  <span className="text-muted-foreground">
                    {t('wall.loss', 'Loss')}{' '}
                    <b className={cn((loss ?? 0) >= 5 ? 'text-err' : (loss ?? 0) > 0.5 ? 'text-warn' : 'text-ok')}>
                      {(loss ?? 0).toFixed(1)}%
                    </b>
                  </span>
                </>
              ) : (
                <>
                  <span className="text-muted-foreground">
                    load <b className="text-foreground">{l.load_1.toFixed(2)}</b>
                  </span>
                  <span className="text-muted-foreground">
                    TCP <b className="text-foreground">{l.tcp_conn}</b>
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

          {/* Footer: group pill + detail link */}
          <div className="flex items-center justify-between pt-1 border-t border-border/50 text-2xs font-mono">
            {s.group ? (
              <span className="rounded-full bg-accent/60 text-accent-foreground px-2 py-0.5 truncate max-w-[140px]">
                {s.group}
              </span>
            ) : (
              <span className="text-fg-dim">{t('wall.ungrouped', 'Ungrouped')}</span>
            )}
            <Link
              to={`/public/servers/${s.id}`}
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-primary transition-colors"
            >
              {t('admin.details', 'Details')}
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </>
      ) : (
        <div className="py-5 text-center font-mono text-2xs text-fg-dim">
          {t('wall.offline', 'offline')}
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

function QuickServerDrawer({ server: s }: { server: PublicCard }) {
  const { t } = useTranslation()
  const l = s.latest
  const heartbeat = buildHeartbeatSegments(s)

  return (
    <div className="flex flex-col gap-4 pt-1">
      <SheetHeader className="text-left border-b pb-3">
        <div className="flex items-center gap-2">
          <CountryFlag code={s.country_code} />
          <SheetTitle className="font-mono text-base truncate">{s.alias}</SheetTitle>
          <Pill kind={s.online ? 'ok' : 'neutral'}>
            {s.online ? t('wall.online', 'online') : t('wall.offline', 'offline')}
          </Pill>
        </div>
        <div className="font-mono text-2xs text-muted-foreground">
          {[s.platform, s.arch, s.group].filter(Boolean).join(' · ') || '—'}
        </div>
      </SheetHeader>

      {s.online && l ? (
        <>
          <div className="space-y-2.5">
            <MetricBar label="CPU" value={l.cpu_pct} channel="cpu" />
            <MetricBar label="MEM" value={l.mem_pct} channel="mem" />
            <MetricBar label="DSK" value={l.disks_pct?.[0] ?? 0} channel="disk" />
          </div>

          <div className="grid grid-cols-2 gap-2.5 font-mono">
            <div className="rounded-lg bg-sunken border p-2.5">
              <div className="text-2xs text-muted-foreground">{t('wall.col.network', 'Network ↓↑')}</div>
              <LiveNetCell id={s.id} fallbackRx={l.net_rx_bps ?? 0} fallbackTx={l.net_tx_bps ?? 0}>
                {(rx, tx) => (
                  <div className="mt-1 space-y-0.5 text-xs">
                    <div className="text-metric-rx font-semibold">↓ {bps(rx)}</div>
                    <div className="text-metric-tx font-semibold">↑ {bps(tx)}</div>
                  </div>
                )}
              </LiveNetCell>
            </div>
            <div className="rounded-lg bg-sunken border p-2.5">
              <div className="text-2xs text-muted-foreground">{t('wall.col.traffic', 'Traffic ↓↑')}</div>
              <div className="mt-1 space-y-0.5 text-xs">
                <div>↓ {bytes(s.traffic_rx_bytes ?? 0)}</div>
                <div>↑ {bytes(s.traffic_tx_bytes ?? 0)}</div>
              </div>
            </div>
            <div className="rounded-lg bg-sunken border p-2.5">
              <div className="text-2xs text-muted-foreground">{t('wall.col.load', 'Load')}</div>
              <div className="mt-1 text-sm font-semibold">{l.load_1.toFixed(2)}</div>
            </div>
            <div className="rounded-lg bg-sunken border p-2.5">
              <div className="text-2xs text-muted-foreground">{t('metric.tcp', 'TCP')}</div>
              <div className="mt-1 text-sm font-semibold">{l.tcp_conn.toLocaleString()}</div>
            </div>
          </div>

          {s.netquality && s.netquality.length > 0 && (
            <div className="rounded-lg bg-sunken border p-3 space-y-2">
              <div className="text-2xs font-mono uppercase tracking-[0.06em] text-muted-foreground">
                NetQuality
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono">
                {s.netquality.map((nq) => (
                  <div key={nq.isp} className="rounded-md bg-elev border px-2.5 py-2">
                    <div className="text-2xs text-muted-foreground">{ISP_LABELS[nq.isp]}</div>
                    <div className="text-sm font-semibold mt-0.5">
                      {nq.rtt_avg_ms > 0 ? `${Math.round(nq.rtt_avg_ms)} ms` : '—'}
                    </div>
                    <div className="text-2xs text-fg-dim">loss {nq.loss_pct.toFixed(1)}%</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-lg bg-sunken border p-3">
            <div className="text-2xs font-mono text-muted-foreground mb-2">
              {t('wall.heartbeat', 'Recent health')}
            </div>
            <div className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[2px] h-2.5">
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
        </>
      ) : (
        <div className="rounded-lg bg-sunken border p-6 text-center font-mono text-xs text-muted-foreground">
          {t('wall.offline', 'offline')}
        </div>
      )}

      <Button asChild className="w-full mt-2">
        <Link to={`/public/servers/${s.id}`}>
          {t('wall.open_full_detail', 'Open full telemetry')}
          <ExternalLink className="h-3.5 w-3.5 ml-1.5" />
        </Link>
      </Button>
    </div>
  )
}
