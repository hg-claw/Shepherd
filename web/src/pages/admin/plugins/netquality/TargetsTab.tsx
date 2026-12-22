import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, RefreshCw, Search, Trash } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Pill } from '@/components/Pill'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import {
  listNetqualityTargets,
  patchNetqualityTarget,
  createNetqualityTarget,
  deleteNetqualityTarget,
  getNetqualitySyncStatus,
  syncNetqualityTargets,
  type NetqualityISP,
  type NetqualityTarget,
} from '@/api/netquality'
import { useUI } from '@/store/ui'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { LoadingState } from '@/components/LoadingState'
import { cn } from '@/lib/utils'

const ISP_LABEL_FALLBACK: Record<NetqualityISP, string> = {
  telecom: 'Telecom',
  unicom: 'Unicom',
  mobile: 'Mobile',
  overseas: 'Overseas',
}

type TargetFilter = 'all' | 'enabled' | 'province' | 'city' | 'overseas' | 'custom'

function isOverseasBuiltin(t: NetqualityTarget): boolean {
  return t.source === 'builtin' && t.isp === 'overseas'
}

function isCityNode(t: NetqualityTarget): boolean {
  return t.source === 'builtin' && t.isp !== 'overseas' && t.region.includes('·')
}

function isProvinceNode(t: NetqualityTarget): boolean {
  return t.source === 'builtin' && t.isp !== 'overseas' && !t.region.includes('·')
}

export default function TargetsTab() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const toast = useUI((s) => s.toast)
  const targetsQ = useQuery({ queryKey: ['netquality', 'targets'], queryFn: listNetqualityTargets })
  const syncStatusQ = useQuery({
    queryKey: ['netquality', 'sync-status'],
    queryFn: getNetqualitySyncStatus,
    refetchInterval: 30_000,
  })
  const [removeTarget, setRemoveTarget] = useState<NetqualityTarget | null>(null)
  const [filter, setFilter] = useState<TargetFilter>('enabled')
  const [search, setSearch] = useState('')

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      patchNetqualityTarget(id, { enabled }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['netquality', 'targets'] })
      qc.invalidateQueries({ queryKey: ['netquality', 'host-targets'] })
      qc.invalidateQueries({ queryKey: ['netquality', 'latest'] })
    },
    onError: (e: unknown) => toast('error', String((e as Error)?.message ?? e)),
  })
  const remove = useMutation({
    mutationFn: deleteNetqualityTarget,
    onSuccess: () => {
      toast('success', t('netquality.targets.removed_toast', 'Removed'))
      qc.invalidateQueries({ queryKey: ['netquality', 'targets'] })
      qc.invalidateQueries({ queryKey: ['netquality', 'host-targets'] })
      qc.invalidateQueries({ queryKey: ['netquality', 'latest'] })
    },
    onError: (e: unknown) => toast('error', String((e as Error)?.message ?? e)),
  })
  const syncNow = useMutation({
    mutationFn: syncNetqualityTargets,
    onSuccess: (res) => {
      toast(
        'success',
        t(
          'netquality.targets.sync_toast',
          'Synced {{total}} nodes (+{{added}} / ~{{updated}} / -{{retired}})',
          {
            total: res.total_count,
            added: res.added,
            updated: res.updated,
            retired: res.retired,
          },
        ),
      )
      qc.invalidateQueries({ queryKey: ['netquality', 'targets'] })
      qc.invalidateQueries({ queryKey: ['netquality', 'sync-status'] })
    },
    onError: (e: unknown) => {
      toast('error', String((e as Error)?.message ?? e))
      qc.invalidateQueries({ queryKey: ['netquality', 'sync-status'] })
    },
  })

  const allTargets = targetsQ.data ?? []

  const counts = useMemo(() => {
    let enabled = 0
    let province = 0
    let city = 0
    let overseas = 0
    let custom = 0
    for (const tg of allTargets) {
      if (tg.enabled) enabled++
      if (tg.isp === 'overseas') overseas++
      if (tg.source === 'custom') custom++
      else if (isCityNode(tg)) city++
      else if (isProvinceNode(tg)) province++
    }
    return { all: allTargets.length, enabled, province, city, overseas, custom }
  }, [allTargets])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return allTargets.filter((tg) => {
      if (filter === 'enabled' && !tg.enabled) return false
      if (filter === 'province' && !isProvinceNode(tg)) return false
      if (filter === 'city' && !isCityNode(tg)) return false
      if (filter === 'overseas' && tg.isp !== 'overseas') return false
      if (filter === 'custom' && tg.source !== 'custom') return false
      if (q) {
        return (
          tg.region.toLowerCase().includes(q) ||
          tg.label.toLowerCase().includes(q) ||
          tg.host.toLowerCase().includes(q)
        )
      }
      return true
    })
  }, [allTargets, filter, search])

  // Group by ISP for the rendered table. Province nodes land before city
  // nodes; custom rows appear at the bottom for visibility.
  const grouped = useMemo(() => {
    const m = new Map<NetqualityISP, NetqualityTarget[]>()
    for (const tg of filtered) {
      const arr = m.get(tg.isp) ?? []
      arr.push(tg)
      m.set(tg.isp, arr)
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => {
        if (a.source !== b.source) return a.source === 'builtin' ? -1 : 1
        const aCity = isCityNode(a) ? 1 : 0
        const bCity = isCityNode(b) ? 1 : 0
        if (aCity !== bCity) return aCity - bCity
        return a.label.localeCompare(b.label)
      })
    }
    return m
  }, [filtered])

  const st = syncStatusQ.data
  const intervalHours = st ? Math.max(1, Math.round(st.interval_seconds / 3600)) : 6
  const filterTabs: { id: TargetFilter; label: string; count: number }[] = [
    { id: 'enabled', label: t('netquality.targets.filter_enabled', 'Enabled'), count: counts.enabled },
    { id: 'province', label: t('netquality.targets.filter_province', 'Province'), count: counts.province },
    { id: 'city', label: t('netquality.targets.filter_city', 'City'), count: counts.city },
    { id: 'overseas', label: t('netquality.targets.filter_overseas', 'Overseas'), count: counts.overseas },
    { id: 'custom', label: t('netquality.targets.filter_custom', 'Custom'), count: counts.custom },
    { id: 'all', label: t('netquality.targets.filter_all', 'All'), count: counts.all },
  ]

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {t(
          'netquality.targets.description',
          'Domestic targets are synced periodically from zstaticcdn.com alongside built-in overseas anchors. Disabling a target deletes its historical samples and hides it from Results; custom entries support ICMP (IP/host) or TCPing (host:port).',
        )}
      </p>

      {/* Sync status & manual trigger bar */}
      <div className="border rounded-md bg-elev px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="font-medium">
            {t('netquality.targets.sync_source', 'Node source')}:{' '}
            <a
              href="https://www.zstaticcdn.com/"
              target="_blank"
              rel="noreferrer"
              className="font-mono text-primary hover:underline"
            >
              zstaticcdn.com
            </a>
          </span>
          <span className="text-muted-foreground font-mono">
            {t('netquality.targets.sync_cadence', 'Auto-sync every {{hours}}h', { hours: intervalHours })}
          </span>
          {st?.last_sync_at && (
            <span className="text-muted-foreground font-mono">
              {t('netquality.targets.last_sync', 'Last sync')}: {new Date(st.last_sync_at).toLocaleString()}
            </span>
          )}
          {st?.last_error && (
            <span title={st.last_error}>
              <Pill kind="err">{st.last_error.length > 80 ? `${st.last_error.slice(0, 80)}…` : st.last_error}</Pill>
            </span>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={syncNow.isPending || st?.syncing}
          onClick={() => syncNow.mutate()}
        >
          <RefreshCw className={cn('h-3.5 w-3.5 mr-1.5', (syncNow.isPending || st?.syncing) && 'animate-spin')} />
          {t('netquality.targets.sync_now', 'Sync now')}
        </Button>
      </div>

      <NewTargetForm />

      {/* Filter pills + search */}
      {allTargets.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                  filter === tab.id
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-elev text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{tab.label}</span>
                <span className="font-mono text-2xs opacity-80">{tab.count}</span>
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              className="h-8 pl-8 text-xs"
              placeholder={t('netquality.targets.search_placeholder', 'Search region, label or host…')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={removeTarget != null}
        onOpenChange={(open) => { if (!open) setRemoveTarget(null) }}
        title={t('netquality.delete_target')}
        description={t('netquality.delete_target_confirm', { name: removeTarget?.label ?? '' })}
        onConfirm={() => { if (removeTarget) remove.mutate(removeTarget.id) }}
      />

      {targetsQ.isLoading ? (
        <LoadingState />
      ) : allTargets.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t('netquality.empty.targets', 'No targets synced yet. Click "Sync now" to fetch nodes from zstaticcdn.com.')}
        </p>
      ) : null}

      {allTargets.length > 0 && filtered.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('netquality.targets.no_match', 'No targets match the current filter.')}
        </p>
      )}

      {(['telecom', 'unicom', 'mobile', 'overseas'] as NetqualityISP[]).map((isp) => {
        const rows = grouped.get(isp) ?? []
        if (rows.length === 0) return null
        return (
          <div key={isp} className="border rounded-md overflow-hidden">
            <div className="px-3 py-2 bg-elev border-b text-xs font-medium">
              {t(`netquality.isp.${isp}`, ISP_LABEL_FALLBACK[isp])}{' '}
              <span className="text-muted-foreground">({rows.length})</span>
            </div>
            <Table wrapperClassName="border-0 rounded-none bg-transparent">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>{t('netquality.targets.region', 'Region')}</TableHead>
                  <TableHead>{t('netquality.targets.label', 'Label')}</TableHead>
                  <TableHead className="font-mono">{t('netquality.targets.host', 'Host')}</TableHead>
                  <TableHead>{t('netquality.targets.source', 'Source')}</TableHead>
                  <TableHead>{t('netquality.targets.enabled', 'Enabled')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((target) => (
                  <TableRow key={target.id}>
                    <TableCell>{target.region}</TableCell>
                    <TableCell>{target.label}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{target.host}</TableCell>
                    <TableCell>
                      <Pill kind={target.source === 'builtin' ? 'neutral' : 'ok'}>
                        {target.source === 'builtin'
                          ? isOverseasBuiltin(target)
                            ? t('netquality.targets.source_overseas', 'builtin')
                            : isCityNode(target)
                              ? t('netquality.targets.source_city', 'zstatic · city')
                              : t('netquality.targets.source_province', 'zstatic')
                          : 'custom'}
                      </Pill>
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={target.enabled}
                        disabled={toggle.isPending && toggle.variables?.id === target.id}
                        onCheckedChange={(v) => toggle.mutate({ id: target.id, enabled: v })}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      {target.source === 'custom' && (
                        <Button
                          variant="ghost"
                          size="xs"
                          className="w-7 p-0"
                          disabled={remove.isPending && remove.variables === target.id}
                          onClick={() => setRemoveTarget(target)}
                          title={t('admin.delete', 'Delete')}
                        >
                          <Trash className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )
      })}
    </div>
  )
}

function NewTargetForm() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const toast = useUI((s) => s.toast)
  const [isp, setISP] = useState<NetqualityISP>('overseas')
  const [region, setRegion] = useState('')
  const [label, setLabel] = useState('')
  const [host, setHost] = useState('')
  const create = useMutation({
    mutationFn: createNetqualityTarget,
    onSuccess: () => {
      toast('success', t('netquality.targets.add_toast', 'Added'))
      setRegion(''); setLabel(''); setHost('')
      qc.invalidateQueries({ queryKey: ['netquality', 'targets'] })
    },
    onError: (e: unknown) => toast('error', String((e as Error)?.message ?? e)),
  })
  return (
    <form
      className="border rounded-md bg-elev p-3 flex items-center gap-2 flex-wrap"
      onSubmit={(e) => {
        e.preventDefault()
        if (!create.isPending && host && label) {
          create.mutate({ isp, region, label, host })
        }
      }}
    >
      <Select value={isp} onValueChange={(v) => setISP(v as NetqualityISP)}>
        <SelectTrigger className="h-8 w-32 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(ISP_LABEL_FALLBACK) as NetqualityISP[]).map((k) => (
            <SelectItem key={k} value={k} className="text-xs">
              {t(`netquality.isp.${k}`, ISP_LABEL_FALLBACK[k])}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        className="h-8 w-36 text-xs"
        placeholder={t('netquality.targets.region_placeholder', 'Region (e.g. HK)')}
        value={region}
        onChange={(e) => setRegion(e.target.value)}
      />
      <Input
        className="h-8 w-48 text-xs"
        placeholder={t('netquality.targets.label_placeholder', 'Label (e.g. My VPS)')}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      <Input
        className="h-8 w-56 text-xs font-mono"
        placeholder={t('netquality.targets.host_placeholder', 'Host, IP, or host:port')}
        value={host}
        onChange={(e) => setHost(e.target.value)}
      />
      <Button
        type="submit"
        size="sm"
        disabled={create.isPending || !host || !label}
      >
        <Plus className="h-3.5 w-3.5 mr-1" />
        {t('netquality.targets.add_custom', 'Add custom')}
      </Button>
    </form>
  )
}
