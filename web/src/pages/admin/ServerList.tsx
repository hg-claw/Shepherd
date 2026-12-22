import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router-dom'
import {
  Plus,
  Trash2,
  LayoutGrid,
  Rows3,
  ArrowUpCircle,
  Search,
  Terminal,
  FolderTree,
  PanelRightOpen,
  Server,
  Cpu,
  MemoryStick,
  AlertTriangle,
} from 'lucide-react'
import { useServers, useDeleteServer, useBatchUpdateAgent, useReinstall, type ServerWithLatest } from '@/api/servers'
import { openConsole } from '@/api/console'
import { useConsoleTabs } from '@/store/consoleTabs'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { MetricBar } from '@/components/MetricBar'
import { useTableSort } from '@/lib/useTableSort'
import { SortableTh } from '@/components/SortableTh'
import { useUI } from '@/store/ui'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Pill, type PillKind } from '@/components/Pill'
import { StatCard } from '@/components/StatCard'
import { OnlineDot } from '@/components/OnlineDot'
import { CountryFlag } from '@/components/CountryFlag'
import { Seg } from '@/components/Seg'
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { pct } from '@/lib/bytes'
import { relativeTime } from '@/lib/time'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'
import { LoadingState } from '@/components/LoadingState'
import { EmptyState } from '@/components/EmptyState'

type HostStatus = 'ok' | 'warn' | 'err' | 'offline'

function isOnline(s: ServerWithLatest): boolean {
  // Prefer the real-time `connected` field (Hub.IsOnline); fall back to the
  // time-based heuristic for backwards-compat with older API responses.
  if (s.connected !== undefined) return s.connected
  if (!s.agent_last_seen?.Valid) return false
  return Date.now() - new Date(s.agent_last_seen.Time).getTime() <= 90 * 1000
}

function topPct(s: ServerWithLatest): number {
  if (!s.latest) return 0
  const m = pct(s.latest.mem_used, s.latest.mem_total) ?? 0
  let diskMax = 0
  if (s.latest.disks_json) {
    try {
      const ds = JSON.parse(s.latest.disks_json) as Array<{ used: number; total: number }>
      for (const d of ds) if (d.total > 0) diskMax = Math.max(diskMax, (d.used / d.total) * 100)
    } catch {}
  }
  return Math.max(s.latest.cpu_pct ?? 0, m, diskMax)
}

function hostStatus(s: ServerWithLatest): HostStatus {
  if (!isOnline(s)) return 'offline'
  const top = topPct(s)
  if (top >= 92) return 'err'
  if (top >= 80) return 'warn'
  return 'ok'
}

// HostStage is the derived "where is this host in its lifecycle right now"
// surfaced in the table's Stage column. install_stage alone freezes at
// "done" once installed, so a host whose agent has died silently still
// looked green. This folds in agent_last_seen so the column reflects
// current reachability.
type HostStage = 'installing' | 'install-failed' | 'online' | 'offline' | 'not-installed'

function hostStage(s: ServerWithLatest): HostStage {
  if (s.install_stage === 'pending' || s.install_stage === 'installing') {
    return 'installing'
  }
  if (s.install_stage === 'failed') {
    return 'install-failed'
  }
  // install_stage === 'done' from here on.
  if (!s.agent_last_seen?.Valid) {
    // Install reported success but the agent never connected back.
    // Most common cause: install script wrote the binary and exited 0
    // but the systemd unit never came up (env file missing, port
    // collision, signature mismatch, …). Distinct from "we used to see
    // it and now we don't" — that's plain "offline".
    return 'not-installed'
  }
  return isOnline(s) ? 'online' : 'offline'
}

function hostStageKind(st: HostStage): PillKind {
  switch (st) {
    case 'installing':     return 'warn'
    case 'install-failed': return 'err'
    case 'online':         return 'ok'
    case 'offline':        return 'err'
    case 'not-installed':  return 'neutral'
  }
}

function pctKind(v: number | null | undefined): 'ok' | 'warn' | 'err' {
  if (v == null) return 'ok'
  if (v >= 92) return 'err'
  if (v >= 80) return 'warn'
  return 'ok'
}

function Bar({ value, channel }: { value: number | null | undefined; channel?: 'cpu' | 'mem' }) {
  if (value == null) return <span className="text-fg-dim">—</span>
  const k = pctKind(value)
  return (
    <div className="flex items-center gap-2">
      <div className="inline-block w-[78px] h-1.5 rounded-full bg-sunken relative overflow-hidden align-middle">
        <i
          className={cn(
            'absolute left-0 top-0 bottom-0 rounded-full transition-[width] duration-300',
            k === 'ok' && (channel === 'mem' ? 'bg-metric-mem' : channel === 'cpu' ? 'bg-metric-cpu' : 'bg-primary'),
            k === 'warn' && 'bg-warn',
            k === 'err' && 'bg-err',
          )}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
      <span className={cn('font-mono tabular-nums text-sm', k === 'warn' && 'text-warn', k === 'err' && 'text-err')}>
        {value.toFixed(0)}%
      </span>
    </div>
  )
}

const VIEW_KEY = 'shep_hosts_view'

const serverSortAccessors = {
  name: (s: ServerWithLatest) => s.name,
  cpu: (s: ServerWithLatest) => s.latest?.cpu_pct ?? null,
  mem: (s: ServerWithLatest) => pct(s.latest?.mem_used, s.latest?.mem_total) ?? null,
}

export default function ServerList() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const [filter, setFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | HostStatus>('all')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  // CN mirror toggle for the batch update path. Declared here (above
  // the `if (isLoading) return` early-out) because moving it lower
  // would change the hook-call count across renders — React #310.
  const [batchCN, setBatchCN] = useState(false)
  const [inspectId, setInspectId] = useState<number | null>(null)
  const openTab = useConsoleTabs((s) => s.open)
  const [view, setView] = useState<'grid' | 'table'>(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY)
      return v === 'grid' ? 'grid' : 'table'
    } catch {
      return 'table'
    }
  })

  // refetchInterval is dynamic: poll fast (1.5s) when ANY server is in a
  // transient stage (pending/installing) so the UI tracks state changes
  // promptly during a script install. Drops back to 30s once everything
  // settles.
  const { data, isLoading } = useServers({
    withLatest: true,
    refetchInterval: (q: any) => {
      const rows = (q?.state?.data ?? []) as Array<{ install_stage?: string }>
      const transient = rows.some(
        (r) => r.install_stage === 'pending' || r.install_stage === 'installing',
      )
      return transient ? 1500 : 30_000
    },
  })
  const del = useDeleteServer()
  const batchUpdate = useBatchUpdateAgent()
  const toast = useUI((s) => s.toast)

  const all = data ?? []

  const counts = useMemo(() => {
    const c = { all: all.length, ok: 0, warn: 0, err: 0, offline: 0 }
    for (const s of all) c[hostStatus(s)] += 1
    return c
  }, [all])

  const avgCpu = useMemo(() => {
    const online = all.filter(isOnline)
    if (online.length === 0) return 0
    return online.reduce((sum, s) => sum + (s.latest?.cpu_pct ?? 0), 0) / online.length
  }, [all])

  const avgMem = useMemo(() => {
    const online = all.filter(isOnline)
    if (online.length === 0) return 0
    const sum = online.reduce(
      (acc, s) => acc + (pct(s.latest?.mem_used, s.latest?.mem_total) ?? 0),
      0,
    )
    return sum / online.length
  }, [all])

  const filtered = useMemo(
    () =>
      all.filter((s) => {
        if (statusFilter !== 'all' && hostStatus(s) !== statusFilter) return false
        if (!filter) return true
        const f = filter.toLowerCase()
        return s.name.toLowerCase().includes(f) || (s.ssh_host?.String ?? '').toLowerCase().includes(f)
      }),
    [all, filter, statusFilter],
  )
  const { sorted: servers, sort: serverSort, toggle: serverToggle } = useTableSort(filtered, serverSortAccessors)

  if (isLoading) return <LoadingState />

  const setViewPersist = (v: 'grid' | 'table') => {
    setView(v)
    try {
      localStorage.setItem(VIEW_KEY, v)
    } catch {}
  }

  const onlineCount = all.length - counts.offline

  const chipDefs: { key: 'all' | HostStatus; label: string; count: number }[] = [
    { key: 'all', label: t('filter.all', 'All'), count: counts.all },
    { key: 'ok', label: t('filter.ok', 'Healthy'), count: counts.ok },
    { key: 'warn', label: t('filter.warn', 'Warn'), count: counts.warn },
    { key: 'err', label: t('filter.err', 'Critical'), count: counts.err },
    { key: 'offline', label: t('filter.offline', 'Offline'), count: counts.offline },
  ]

  const handleOpenSSH = async (s: ServerWithLatest) => {
    try {
      const { sid, session_id } = await openConsole(s.id, {
        rows: 24,
        cols: 80,
        term: 'xterm-256color',
      })
      openTab({ id: sid, sid, sessionId: session_id, title: s.name, kind: 'console' })
    } catch (err: any) {
      toast('error', err?.message ?? t('common.error'))
    }
  }

  const handleDelete = async (s: ServerWithLatest) => {
    try {
      await del.mutateAsync(s.id)
      toast('success', t('common.ok'))
    } catch (err: any) {
      toast('error', err?.message ?? t('common.error'))
    }
  }

  const visibleSelectedIds = servers.filter((s) => selected.has(s.id)).map((s) => s.id)
  const allVisibleSelected = servers.length > 0 && visibleSelectedIds.length === servers.length

  const handleBatchUpdate = async () => {
    const ids = visibleSelectedIds
    if (ids.length === 0) return
    try {
      const res = await batchUpdate.mutateAsync({ server_ids: ids, cn: batchCN })
      const failed = res.results.filter((r) => !r.ok)
      if (failed.length === 0) {
        toast('success', t('server.batch_update_started', 'Started update for {{n}} agents', { n: ids.length }))
      } else {
        toast('error', t('server.batch_update_partial', 'Started {{ok}} updates; {{fail}} failed', {
          ok: ids.length - failed.length,
          fail: failed.length,
        }))
      }
      setSelected((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
    } catch (err: any) {
      toast('error', err?.message ?? t('common.error'))
    }
  }

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) {
        for (const s of servers) next.delete(s.id)
      } else {
        for (const s of servers) next.add(s.id)
      }
      return next
    })
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div>
        <PageHeader
          title={t('nav.hosts', 'Hosts')}
          actions={
            <>
              <Seg
                value={view}
                onChange={setViewPersist}
                size="sm"
                options={[
                  { value: 'grid' as const, icon: LayoutGrid, label: t('view.grid', 'Grid') },
                  { value: 'table' as const, icon: Rows3, label: t('view.table', 'Table') },
                ]}
              />
              <Button asChild size="sm">
                <Link to="/admin/servers/new">
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  {t('admin.add_server', 'Add server')}
                </Link>
              </Button>
            </>
          }
        />
        <p className="text-muted-foreground text-sm mt-1">
          {servers.length} {t('hosts.of', 'of')} {all.length}
        </p>
      </div>

      {/* KPI strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard
          label={t('hosts.kpi.online', 'Online')}
          value={`${onlineCount}/${all.length}`}
          sub={`${counts.offline} ${t('wall.offline', 'offline')}`}
          tone={counts.offline === 0 && all.length > 0 ? 'ok' : undefined}
          icon={Server}
        />
        <StatCard
          label={t('hosts.kpi.cpu', 'Avg CPU')}
          value={`${avgCpu.toFixed(1)}%`}
          sub={t('wall.stat.realtime', 'Live')}
          icon={Cpu}
        />
        <StatCard
          label={t('hosts.kpi.mem', 'Avg memory')}
          value={`${avgMem.toFixed(1)}%`}
          sub={t('wall.stat.realtime', 'Live')}
          icon={MemoryStick}
        />
        <StatCard
          label={t('hosts.kpi.alerts', 'Alerts')}
          value={String(counts.err + counts.warn)}
          sub={`${counts.err} ${t('filter.err', 'critical')}`}
          tone={counts.err > 0 ? 'err' : counts.warn > 0 ? 'warn' : undefined}
          icon={AlertTriangle}
        />
      </div>

      {/* Filter row */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-fg-dim pointer-events-none" />
          <Input
            placeholder={t('common.filter', 'Filter…')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="pl-7 max-w-full sm:max-w-[240px] h-7 text-sm"
          />
        </div>
        {chipDefs.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setStatusFilter(c.key)}
            className={cn(
              'h-7 px-2.5 rounded-full text-xs inline-flex items-center gap-1.5 border transition-colors',
              statusFilter === c.key
                ? 'bg-accent text-accent-foreground border-transparent'
                : 'bg-sunken text-muted-foreground border-transparent hover:text-foreground',
            )}
          >
            {c.label}
            <span className="font-mono text-2xs opacity-70">{c.count}</span>
          </button>
        ))}
      </div>

      {/* Batch action toolbar — only visible when filtered servers are selected */}
      {visibleSelectedIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-accent/30 px-4 py-2.5">
          <span className="text-sm font-medium">
            {t('server.selected_count', '{{n}} selected', { n: visibleSelectedIds.length })}
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={batchUpdate.isPending}
            onClick={handleBatchUpdate}
            className="text-sm"
          >
            <ArrowUpCircle className="h-3.5 w-3.5 mr-1" />
            {batchUpdate.isPending
              ? t('server.updating', 'Updating…')
              : t('server.batch_update_agents', 'Update {{n}} agents', { n: visibleSelectedIds.length })}
          </Button>
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
            <input type="checkbox" checked={batchCN} onChange={(e) => setBatchCN(e.target.checked)} />
            {t('server.cn_mirror', 'CN mirror')}
          </label>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="ml-auto text-xs text-muted-foreground hover:text-foreground"
          >
            {t('common.cancel', 'Cancel')}
          </button>
        </div>
      )}

      {/* Views */}
      {servers.length === 0 ? (
        all.length === 0 ? (
          <EmptyState
            title={t('servers.empty')}
            action={
              <Button asChild className="h-8">
                <Link to="/admin/servers/new">{t('admin.add_server')}</Link>
              </Button>
            }
          />
        ) : (
          <EmptyState
            title={t('common.no_results')}
            action={
              <Button variant="outline" className="h-7" onClick={() => { setFilter(''); setStatusFilter('all') }}>
                {t('common.clear_filter')}
              </Button>
            }
          />
        )
      ) : view === 'grid' ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-3">
          {servers.map((s) => (
            <HostCard
              key={s.id}
              server={s}
              onDelete={() => handleDelete(s)}
              onSSH={() => void handleOpenSSH(s)}
              onInspect={() => setInspectId(s.id)}
              t={t}
            />
          ))}
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-8">
                <input
                  type="checkbox"
                  aria-label={t('server.select_all', 'Select all')}
                  checked={allVisibleSelected}
                  onChange={toggleSelectAll}
                  className="h-3.5 w-3.5 cursor-pointer"
                />
              </TableHead>
              <SortableTh
                label={t('admin.name', 'Name')}
                sortKey="name"
                sort={serverSort}
                onToggle={serverToggle}
              />
              <TableHead className="hidden md:table-cell">{t('admin.host', 'Host')}</TableHead>
              <TableHead className="hidden lg:table-cell">OS</TableHead>
              <TableHead className="hidden md:table-cell">Stage</TableHead>
              <TableHead className="hidden lg:table-cell">{t('admin.agent_last_seen', 'Last seen')}</TableHead>
              <SortableTh
                label="CPU"
                sortKey="cpu"
                sort={serverSort}
                onToggle={serverToggle}
              />
              <SortableTh
                label="MEM"
                sortKey="mem"
                sort={serverSort}
                onToggle={serverToggle}
                className="hidden sm:table-cell"
              />
              <TableHead className="text-right">{t('admin.actions', 'Actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {servers.map((s) => {
              const online = isOnline(s)
              const lastSeen = relativeTime(s.agent_last_seen?.Valid ? s.agent_last_seen.Time : null)
              const memPct = pct(s.latest?.mem_used, s.latest?.mem_total)
              const stage = hostStage(s)
              return (
                <TableRow
                  key={s.id}
                  className="cursor-pointer"
                  onClick={() => navigate(`/admin/servers/${s.id}`)}
                >
                  <TableCell onClick={(e) => { e.stopPropagation(); toggleSelect(s.id) }}>
                    <input
                      type="checkbox"
                      aria-label={t('server.select', 'Select {{name}}', { name: s.name })}
                      checked={selected.has(s.id)}
                      onChange={() => toggleSelect(s.id)}
                      onClick={(e) => e.stopPropagation()}
                      className="h-3.5 w-3.5 cursor-pointer"
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2.5 min-w-0">
                      <OnlineDot online={online} />
                      <Link
                        to={`/admin/servers/${s.id}`}
                        className="font-mono font-medium truncate hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {s.name}
                      </Link>
                      {s.country_code?.String && (
                        <CountryFlag code={s.country_code.String} />
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell font-mono text-xs text-muted-foreground">
                    {s.ssh_host?.String ?? '—'}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell font-mono text-xs text-fg-dim">
                    {[s.agent_os?.String, s.agent_arch?.String].filter(Boolean).join('/') || '—'}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {(() => {
                      const st = hostStage(s)
                      return (
                        <Pill kind={hostStageKind(st)}>
                          {t(`host_stage.${st}`, st)}
                        </Pill>
                      )
                    })()}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell text-xs text-muted-foreground font-mono tabular-nums">
                    {lastSeen ? t(lastSeen.key, { n: lastSeen.n, lng: i18n.language }) : '—'}
                  </TableCell>
                  <TableCell><Bar value={s.latest?.cpu_pct} channel="cpu" /></TableCell>
                  <TableCell className="hidden sm:table-cell"><Bar value={memPct} channel="mem" /></TableCell>
                  <TableCell className="text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    {(stage === 'install-failed' || stage === 'not-installed') && (
                      <ReinstallButton server={s} t={t} />
                    )}
                    {online && (
                      <>
                        <Button
                          variant="ghost"
                          size="xs"
                          className="w-7 p-0"
                          title={t('console.open', 'WebSSH')}
                          aria-label={t('console.open', 'WebSSH')}
                          onClick={() => void handleOpenSSH(s)}
                        >
                          <Terminal className="h-3.5 w-3.5 text-primary" />
                        </Button>
                        <Button
                          asChild
                          variant="ghost"
                          size="xs"
                          className="w-7 p-0"
                          title={t('nav.files', 'Files')}
                        >
                          <Link to={`/admin/files/${s.id}`} aria-label={t('nav.files', 'Files')}>
                            <FolderTree className="h-3.5 w-3.5 text-muted-foreground" />
                          </Link>
                        </Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="xs"
                      className="w-7 p-0"
                      title={t('wall.quick_inspect', 'Quick preview')}
                      aria-label={t('wall.quick_inspect', 'Quick preview')}
                      onClick={() => setInspectId(s.id)}
                    >
                      <PanelRightOpen className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                    <Button asChild variant="ghost" size="xs" className="text-sm">
                      <Link to={`/admin/servers/${s.id}`}>{t('admin.details', 'Details')}</Link>
                    </Button>
                    <DeleteButton server={s} onDelete={() => handleDelete(s)} t={t} />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}

      {/* Slide-over Host Inspector */}
      <Sheet open={inspectId != null} onOpenChange={(open) => !open && setInspectId(null)}>
        <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto">
          {inspectId != null && (() => {
            const target = all.find((x) => x.id === inspectId)
            if (!target) return null
            const online = isOnline(target)
            const memPct = pct(target.latest?.mem_used, target.latest?.mem_total) ?? 0
            return (
              <div className="flex flex-col gap-4 pt-1">
                <SheetHeader className="text-left border-b pb-3">
                  <div className="flex items-center gap-2">
                    <OnlineDot online={online} />
                    {target.country_code?.String && <CountryFlag code={target.country_code.String} />}
                    <SheetTitle className="font-mono text-base truncate">{target.name}</SheetTitle>
                  </div>
                  <div className="font-mono text-2xs text-muted-foreground">
                    {[target.ssh_host?.String, target.agent_os?.String, target.agent_arch?.String]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </div>
                </SheetHeader>

                <div className="grid grid-cols-2 gap-2">
                  <Button
                    size="sm"
                    disabled={!online}
                    onClick={() => {
                      setInspectId(null)
                      void handleOpenSSH(target)
                    }}
                  >
                    <Terminal className="h-3.5 w-3.5 mr-1.5" />
                    WebSSH
                  </Button>
                  <Button asChild size="sm" variant="outline">
                    <Link to={`/admin/files/${target.id}`} onClick={() => setInspectId(null)}>
                      <FolderTree className="h-3.5 w-3.5 mr-1.5" />
                      {t('nav.files', 'Files')}
                    </Link>
                  </Button>
                </div>

                {online && target.latest ? (
                  <div className="space-y-2.5">
                    <MetricBar label="CPU" value={target.latest.cpu_pct ?? 0} channel="cpu" />
                    <MetricBar label="MEM" value={memPct} channel="mem" />
                    <div className="grid grid-cols-2 gap-2.5 pt-2 font-mono">
                      <div className="rounded-lg bg-sunken border p-2.5">
                        <div className="text-2xs text-muted-foreground">LOAD</div>
                        <div className="text-sm font-semibold mt-0.5">
                          {(target.latest.load_1 ?? 0).toFixed(2)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-sunken border p-2.5">
                        <div className="text-2xs text-muted-foreground">TCP</div>
                        <div className="text-sm font-semibold mt-0.5">
                          {(target.latest.tcp_conn ?? 0).toLocaleString()}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg bg-sunken border p-5 text-center font-mono text-xs text-muted-foreground">
                    {t('wall.offline', 'offline')}
                  </div>
                )}

                <Button asChild variant="secondary" className="w-full mt-2">
                  <Link to={`/admin/servers/${target.id}`} onClick={() => setInspectId(null)}>
                    {t('admin.details', 'Details')} →
                  </Link>
                </Button>
              </div>
            )
          })()}
        </SheetContent>
      </Sheet>
    </div>
  )
}

function ReinstallButton({
  server,
  t,
}: {
  server: ServerWithLatest
  t: (k: string, opts?: any) => string
}) {
  const toast = useUI((s) => s.toast)
  const [open, setOpen] = useState(false)
  const [user, setUser] = useState(server.ssh_user?.String ?? '')
  const [password, setPassword] = useState('')
  const [key, setKey] = useState('')
  const [arch, setArch] = useState<'amd64' | 'arm64'>(
    server.agent_arch?.String === 'arm64' ? 'arm64' : 'amd64',
  )
  const reinstall = useReinstall(server.id)

  const submit = () => {
    if (!password && !key) {
      toast('error', t('server.reinstall_need_cred', 'Enter a password or private key'))
      return
    }
    reinstall.mutate(
      {
        ssh_user: user || undefined,
        ssh_password: password || undefined,
        ssh_key: key || undefined,
        arch,
      },
      {
        onSuccess: () => {
          toast('success', t('server.reinstall_started', 'Re-install started'))
          setOpen(false)
          setPassword('')
          setKey('')
        },
        onError: (e: any) => toast('error', String(e?.message ?? e)),
      },
    )
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="xs" className="text-sm">
          {t('server.reinstall', 'Reinstall')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('server.reinstall', 'Reinstall')} · {server.name}</DialogTitle>
          <DialogDescription>
            {t(
              'server.reinstall_desc',
              'Retry the agent install over SSH with fresh credentials. Use a private key if password auth is disabled on the host.',
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-xs text-fg-dim">ssh_user</label>
            <Input value={user} onChange={(e) => setUser(e.target.value)} placeholder="root" className="mt-1 h-8 text-sm" />
          </div>
          <div>
            <label className="text-xs text-fg-dim">ssh_password</label>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 h-8 text-sm" />
          </div>
          <div>
            <label className="text-xs text-fg-dim">ssh_key (PEM)</label>
            <textarea
              rows={4}
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              className="mt-1 block w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 resize-vertical"
            />
            <p className="text-fg-dim text-2xs mt-1">
              {t('server.reinstall_cred_hint', 'Provide either password or key. Passphrase-protected keys are not supported.')}
            </p>
          </div>
          <div>
            <label className="text-xs text-fg-dim">arch</label>
            <div className="mt-1">
              <Seg
                value={arch}
                onChange={(v) => setArch(v as 'amd64' | 'arm64')}
                options={[
                  { value: 'amd64', label: 'amd64' },
                  { value: 'arm64', label: 'arm64' },
                ]}
              />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={reinstall.isPending}>
            {reinstall.isPending ? t('server.reinstall_starting', 'Starting…') : t('server.reinstall', 'Reinstall')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DeleteButton({
  server,
  onDelete,
  t,
}: {
  server: ServerWithLatest
  onDelete: () => void
  t: (k: string, opts?: any) => string
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="xs" aria-label={t('admin.delete', 'Delete')} className="w-7 p-0">
          <Trash2 className="h-3.5 w-3.5 text-destructive" />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('admin.delete', 'Delete')}</DialogTitle>
          <DialogDescription>
            {t('admin.confirm_delete', { name: server.name })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{t('common.cancel', 'Cancel')}</Button>
          </DialogClose>
          <Button variant="destructive" onClick={onDelete}>
            {t('admin.delete', 'Delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function HostCard({
  server,
  onDelete,
  onSSH,
  onInspect,
  t,
}: {
  server: ServerWithLatest
  onDelete: () => void
  onSSH: () => void
  onInspect: () => void
  t: (k: string, opts?: any) => string
}) {
  const online = isOnline(server)
  const status = hostStatus(server)
  const cpu = server.latest?.cpu_pct ?? 0
  const mem = pct(server.latest?.mem_used, server.latest?.mem_total) ?? 0
  const load = server.latest?.load_1 ?? 0
  const tcp = server.latest?.tcp_conn ?? 0

  const statusLabel =
    status === 'ok'
      ? t('filter.ok', 'healthy')
      : status === 'warn'
        ? t('filter.warn', 'warn')
        : status === 'err'
          ? t('filter.err', 'critical')
          : t('filter.offline', 'offline')

  return (
    <div className="shep-card rounded-lg p-3.5 hover:border-primary/60 transition-colors flex flex-col gap-3">
      <div className="flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <OnlineDot online={online} />
            {server.country_code?.String && <CountryFlag code={server.country_code.String} />}
            <Link
              to={`/admin/servers/${server.id}`}
              className="font-mono font-semibold text-sm hover:text-primary truncate block"
            >
              {server.name}
            </Link>
          </div>
          <div className="font-mono text-2xs text-muted-foreground mt-1 truncate">
            {[server.ssh_host?.String, server.agent_os?.String, server.public_group?.String]
              .filter(Boolean)
              .join(' · ') || '—'}
          </div>
        </div>
        <Pill kind={status === 'offline' ? 'neutral' : status}>{statusLabel}</Pill>
      </div>

      {online ? (
        <div className="space-y-2">
          <MetricBar label="CPU" value={cpu} channel="cpu" />
          <MetricBar label="MEM" value={mem} channel="mem" />
          <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-2xs text-muted-foreground">
            <span>
              LOAD <b className="text-foreground">{load.toFixed(2)}</b>
            </span>
            <span className="text-right">
              TCP <b className="text-foreground">{tcp.toLocaleString()}</b>
            </span>
          </div>
        </div>
      ) : (
        <div className="py-3 text-center font-mono text-2xs text-fg-dim">
          {t('wall.offline', 'offline')}
        </div>
      )}

      <div className="flex items-center gap-1 pt-2.5 border-t border-border/70 mt-auto">
        {online && (
          <>
            <Button variant="ghost" size="xs" onClick={onSSH} title="WebSSH">
              <Terminal className="h-3.5 w-3.5 mr-1 text-primary" />
              SSH
            </Button>
            <Button asChild variant="ghost" size="xs" title={t('nav.files', 'Files')}>
              <Link to={`/admin/files/${server.id}`}>
                <FolderTree className="h-3.5 w-3.5 text-muted-foreground" />
              </Link>
            </Button>
          </>
        )}
        <Button variant="ghost" size="xs" onClick={onInspect} title={t('wall.quick_inspect', 'Quick preview')}>
          <PanelRightOpen className="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
        <Button asChild variant="ghost" size="xs" className="ml-auto">
          <Link to={`/admin/servers/${server.id}`}>{t('admin.details', 'Details')}</Link>
        </Button>
        <div onClick={(e) => e.stopPropagation()}>
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="ghost" size="xs" className="w-7 p-0" aria-label={t('admin.delete', 'Delete')}>
                <Trash2 className="h-3.5 w-3.5 text-destructive" />
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t('admin.delete', 'Delete')}</DialogTitle>
                <DialogDescription>
                  {t('admin.confirm_delete', { name: server.name })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="destructive" onClick={onDelete}>
                  {t('admin.delete', 'Delete')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>
    </div>
  )
}
