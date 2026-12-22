import { useParams, useNavigate, Link } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderTree, Terminal as TerminalIcon, ArrowUpCircle, Plus, Trash2 } from 'lucide-react'
import { useServer, useTelemetry, usePatchServer, useDeleteServer, useRepair, usePushConfig, useServerIPCandidates, useServerInstallCommand, useUpdateAgent, useHostInventory, useHostTraffic, useSetTrafficResetDay, useResetTraffic, type IPCandidate, type ServerEntryIP } from '@/api/servers'
import { useLiveNet } from '../../api/livenet'
import { InstallCommandPanel } from '@/components/admin/InstallCommandPanel'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Switch } from '@/components/ui/switch'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { TimeSeriesChart } from '@/components/TimeSeriesChart'
import { InstallProgress } from '@/components/InstallProgress'
import { StatCard } from '@/components/StatCard'
import { useUI } from '@/store/ui'
import { bps, bytes, pct } from '@/lib/bytes'
import type { Range } from '@/api/servers'
import { openConsole } from '@/api/console'
import { useConsoleTabs } from '@/store/consoleTabs'
import { LoadingState } from '@/components/LoadingState'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { cn } from '@/lib/utils'

export default function AdminServerDetail() {
  const { id: idStr } = useParams<{ id: string }>()
  const id = Number(idStr)
  const { t } = useTranslation()
  if (!Number.isInteger(id) || id <= 0) {
    return <p className="text-sm text-muted-foreground">{t('common.not_found', 'Not found')}</p>
  }
  return <AdminServerDetailInner key={id} id={id} />
}

function AdminServerDetailInner({ id }: { id: number }) {
  const { t } = useTranslation()
  const toast = useUI((s) => s.toast)
  const navigate = useNavigate()
  const openTab = useConsoleTabs((s) => s.open)

  const [targetVersion, setTargetVersion] = useState<string | null>(null)

  const server = useServer(id, {
    refetchInterval: ((q: any) => {
      const data = q?.state?.data as { install_stage?: string; agent_version?: { String?: string } } | undefined
      const stage = data?.install_stage
      if (stage === 'installing' || stage === 'pending') return 1500
      // Poll every 3s while waiting for agent to come back with new version
      if (targetVersion && data?.agent_version?.String !== targetVersion) return 3000
      return 30_000
    }) as unknown as number,
  })
  const s = server.data

  const [range, setRange] = useState<Range>('1h')
  const tele = useTelemetry(id, range, false)

  const patch = usePatchServer(id)
  const repair = useRepair(id)
  const config = usePushConfig(id)
  const del = useDeleteServer()
  const ipCandidates = useServerIPCandidates(id)
  const installCmd = useServerInstallCommand(id)

  const updateAgent = useUpdateAgent(id)
  const inv = useHostInventory(id)
  const traffic = useHostTraffic(id)
  const setDay = useSetTrafficResetDay(id)
  const resetTraffic = useResetTraffic(id)
  const live = useLiveNet(id)

  const [interval, setIntervalSecs] = useState(30)
  const [selectedIface, setSelectedIface] = useState<string>('all')
  const [repairToken, setRepairToken] = useState<{ token: string; expires: string } | null>(null)
  const [installPanel, setInstallPanel] = useState<{ command: string; expires_at: string } | null>(null)
  // CN mirror toggle. Affects both "Install command" and "Update agent"
  // — when on, the script URL + asset downloads go through
  // https://gh-proxy.com/ for mainland-China-friendly routing.
  // Session-local (deliberately not persisted on the server row):
  // operators flip it per action.
  const [cnMirror, setCNMirror] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  if (!s) return <LoadingState />

  const points = tele.data ?? []
  const cpu = points.map((p) => ({ ts: p.ts, v: p.cpu_pct ?? 0 }))
  const memPctSeries = points.map((p) => ({ ts: p.ts, v: pct(p.mem_used, p.mem_total) ?? 0 }))
  const netRx = points.map((p) => ({ ts: p.ts, v: p.net_rx_bps ?? 0 }))
  const netTx = points.map((p) => ({ ts: p.ts, v: p.net_tx_bps ?? 0 }))

  // Hero metric values (from server record, not telemetry)
  // Prefer the real-time `connected` field returned by the API (sourced from
  // Hub.IsOnline) — survives the "fresh last_seen but actually disconnected"
  // case that occurs during a Shepherd restart. Fall back to the time-based
  // heuristic only when the field is absent (older API responses).
  const isOnline = s.connected ??
    (s.agent_last_seen?.Valid
      ? Date.now() - new Date(s.agent_last_seen.Time).getTime() <= 90_000
      : false)

  const saveField = (body: Parameters<typeof patch.mutate>[0]) => {
    patch.mutate(body, {
      onSuccess: () => toast('success', t('admin.saved', 'Saved')),
      onError: (e: any) => toast('error', e?.message ?? t('common.error')),
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl sm:text-2xl font-semibold truncate min-w-0 flex-1">{s.name}</h1>
        <Dialog>
          <DialogTrigger asChild>
            <Button variant="destructive" size="sm">{t('admin.delete')}</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('admin.delete')}</DialogTitle>
              <DialogDescription>{t('admin.confirm_delete', { name: s.name })}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">{t('common.cancel', 'Cancel')}</Button>
              </DialogClose>
              <Button
                variant="destructive"
                disabled={del.isPending}
                onClick={async () => {
                  try {
                    await del.mutateAsync(s.id)
                    navigate('/admin/servers')
                  } catch (e: any) {
                    toast('error', e?.message ?? t('common.error'))
                  }
                }}
              >
                {t('admin.delete')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {/* Hero metric strip — 4-up KPI cards showing current live values */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard
          label={t('metric.cpu', 'CPU')}
          value={
            isOnline && (live.cpu != null || points.length > 0)
              ? `${(live.cpu ?? points[points.length - 1]?.cpu_pct ?? 0).toFixed(0)}%`
              : '—'
          }
        />
        <StatCard
          label={t('metric.mem', 'MEM')}
          value={
            isOnline && (live.memPct != null || points.length > 0)
              ? `${(live.memPct ?? pct(points[points.length - 1]?.mem_used, points[points.length - 1]?.mem_total) ?? 0).toFixed(0)}%`
              : '—'
          }
        />
        <StatCard
          label={t('metric.load1', 'LOAD-1')}
          value={
            isOnline && (live.load1 != null || points.length > 0)
              ? (live.load1 ?? points[points.length - 1]?.load_1 ?? 0).toFixed(2)
              : '—'
          }
        />
        <StatCard
          label={t('metric.tcp_conn', 'TCP conn')}
          value={
            isOnline && (live.tcpConn != null || points.length > 0)
              ? (live.tcpConn ?? points[points.length - 1]?.tcp_conn ?? 0).toString()
              : '—'
          }
        />
      </div>

      <Card>
        <CardHeader><CardTitle>Identity</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-sm">
          <Field label="name" defaultValue={s.name} onBlur={(v) => saveField({ name: v })} />
          <KV k="ssh_host" v={s.ssh_host?.String ?? '-'} />
          <div className="flex justify-between gap-4 items-center">
            <span className="text-muted-foreground">agent_version</span>
            <span className="font-mono text-xs flex items-center gap-2">
              {s.agent_version?.String ?? '-'}
              {targetVersion && s.agent_version?.String !== targetVersion && (
                <span className="inline-flex items-center gap-1 rounded-full bg-warn-soft text-warn px-2 py-0.5 text-2xs font-medium">
                  {t('server.updating_to', 'Updating to v{{v}}…', { v: targetVersion.replace(/^v/, '') })}
                </span>
              )}
            </span>
          </div>
          <KV k="agent_os" v={`${s.agent_os?.String ?? '-'}/${s.agent_arch?.String ?? '-'}`} />
          <KV k="agent_kernel" v={s.agent_kernel?.String ?? '-'} />
          <KV k="agent_fingerprint" v={s.agent_fingerprint?.String ?? '-'} long />
          <KV k="agent_last_seen" v={s.agent_last_seen?.Valid ? s.agent_last_seen.Time : '-'} />
          <KV k="install_stage" v={s.install_stage} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Hardware</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-sm">
          {!inv.data ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <>
              <KV
                k="cpu"
                v={`${inv.data.cpu_physical} 物理核 / ${inv.data.cpu_logical} 线程${inv.data.cpu_model ? ` · ${inv.data.cpu_model}` : ''}`}
              />
              <KV k="memory" v={bytes(inv.data.mem_total)} />
              <KV k="disk" v={bytes(inv.data.disk_total)} />
              <KV
                k="gpu"
                v={inv.data.gpus.length === 0
                  ? '无独立显卡'
                  : inv.data.gpus.map((g) => g.vram_mib > 0 ? `${g.name} (${Math.round(g.vram_mib / 1024)}GB)` : g.name).join(', ')}
              />
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>流量</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-sm">
          {!traffic.data ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <>
              <KV k="本周期" v={`↑ ${bytes(traffic.data.cum_bytes_up)}　↓ ${bytes(traffic.data.cum_bytes_down)}`} />
              <KV k="上周期" v={`↑ ${bytes(traffic.data.prev_bytes_up)}　↓ ${bytes(traffic.data.prev_bytes_down)}`} />
              <div className="flex justify-between gap-4 items-center">
                <span className="text-muted-foreground">重置日</span>
                <input
                  type="number"
                  min={1}
                  max={28}
                  defaultValue={traffic.data.reset_day}
                  className="font-mono text-xs w-16 rounded border border-input bg-background px-2 py-0.5 text-right"
                  onBlur={(e) => {
                    const d = Number(e.target.value)
                    if (d >= 1 && d <= 28 && d !== traffic.data!.reset_day) {
                      setDay.mutate(d, {
                        onSuccess: () => toast('success', t('admin.saved', 'Saved')),
                        onError: (err: any) => toast('error', err?.message ?? t('common.error')),
                      })
                    }
                  }}
                />
              </div>
              <KV k={t('servers.last_reset', 'Last reset')} v={traffic.data.last_reset_at ? new Date(traffic.data.last_reset_at).toLocaleString() : '—'} />
              <div className="sm:col-span-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setConfirmReset(true)
                  }}
                >
                  {t('servers.reset_now', 'Reset now')}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>SSH host</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <Field
            label="ssh_host"
            defaultValue={s.ssh_host?.String ?? ''}
            onBlur={(v) => saveField({ ssh_host: v })}
          />
          <div className="space-y-1">
            <Label>Pick from detected IPs</Label>
            {ipCandidates.data && ipCandidates.data.length > 0 ? (
              <Select onValueChange={(v) => saveField({ ssh_host: v })}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a candidate IP…" />
                </SelectTrigger>
                <SelectContent>
                  {ipCandidates.data.map((c) => (
                    <SelectItem key={c.addr} value={c.addr}>
                      {c.addr} — {c.kind} ({c.source})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <p className="text-xs text-muted-foreground">
                No candidates yet — agent hasn&apos;t reported IPs.
              </p>
            )}
          </div>

          <div className="pt-3 border-t space-y-2.5">
            <EntryIPsEditor
              sshHost={s.ssh_host?.Valid ? s.ssh_host.String : ''}
              entries={s.entry_ips ?? []}
              candidates={ipCandidates.data ?? []}
              saving={patch.isPending}
              onSave={(entry_ips) => saveField({ entry_ips })}
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2 mb-2">
        <Button asChild size="sm" variant="outline">
          <Link to={`/admin/files/${id}`}>
            <FolderTree className="h-4 w-4 mr-1" />
            {t('files.title', 'Files')}
          </Link>
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!isOnline}
          onClick={async () => {
            try {
              const out = await openConsole(Number(id), { rows: 24, cols: 80, term: 'xterm-256color' })
              openTab({
                id: `console-${out.session_id}`,
                sid: out.sid,
                sessionId: out.session_id,
                title: s.name,
                kind: 'console',
              })
            } catch (e: any) {
              toast('error', e?.message ?? t('common.error'))
            }
          }}
        >
          <TerminalIcon className="h-4 w-4 mr-1" />
          {t('console.open', 'Console')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={installCmd.isPending}
          onClick={async () => {
            try {
              const r = await installCmd.mutateAsync({ cn: cnMirror })
              setInstallPanel({ command: r.command, expires_at: r.expires_at })
            } catch (e) {
              toast('error', (e as Error).message ?? 'failed')
            }
          }}
        >
          {installCmd.isPending ? 'Issuing…' : 'Install command'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={updateAgent.isPending}
          onClick={async () => {
            try {
              const r = await updateAgent.mutateAsync({ cn: cnMirror })
              setTargetVersion(r.target_version)
              toast('success', t('server.update_started', 'Update started → {{v}}', { v: r.target_version }))
            } catch (e: any) {
              toast('error', e?.message ?? t('common.error'))
            }
          }}
        >
          <ArrowUpCircle className="h-4 w-4 mr-1" />
          {updateAgent.isPending ? t('server.updating', 'Updating…') : t('server.update_agent', 'Update agent')}
        </Button>
        {/* CN mirror toggle — applies to both Install command and
            Update agent on this page. Routes script + asset downloads
            through gh-proxy.com for hosts that can't reach github.com. */}
        <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground ml-1 cursor-pointer select-none">
          <input type="checkbox" checked={cnMirror} onChange={(e) => setCNMirror(e.target.checked)} />
          CN mirror
        </label>
      </div>

      {installPanel && (
        <InstallCommandPanel
          command={installPanel.command}
          expiresAt={installPanel.expires_at}
          title="Re-install / upgrade this host"
        />
      )}

      {(s.install_stage === 'installing' || s.install_stage === 'failed') && (
        <Card>
          <CardHeader><CardTitle>{t('admin.install_progress')}</CardTitle></CardHeader>
          <CardContent>
            <InstallProgress log={s.install_log} stage={s.install_stage} />
            {s.install_error?.Valid && (
              <p className="mt-2 text-sm text-destructive">{s.install_error.String}</p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle>Public visibility</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field
            label="public_alias"
            defaultValue={s.public_alias?.String ?? ''}
            onBlur={(v) => saveField({ public_alias: v })}
          />
          <Field
            label="public_group"
            defaultValue={s.public_group?.String ?? ''}
            onBlur={(v) => saveField({ public_group: v })}
          />
          <Field
            label="country_code"
            defaultValue={s.country_code?.String ?? ''}
            onBlur={(v) => saveField({ country_code: v })}
          />
          <div className="flex items-center gap-2">
            <Switch
              checked={s.show_on_public}
              onCheckedChange={(v) => saveField({ show_on_public: v })}
            />
            <Label>show_on_public</Label>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Operations</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-end gap-2">
            <div className="flex-1">
              <Label>{t('admin.config_interval')}</Label>
              <Input
                type="number"
                min={5}
                max={3600}
                value={interval}
                onChange={(e) => setIntervalSecs(Number(e.target.value))}
              />
            </div>
            <Button
              onClick={async () => {
                try {
                  await config.mutateAsync({ telemetry_interval_seconds: interval })
                  toast('success', t('admin.config_pushed'))
                } catch (err: any) {
                  toast('error', err?.status === 409 ? t('admin.config_offline') : err?.message ?? t('common.error'))
                }
              }}
            >
              push
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={repair.isPending}
              onClick={async () => {
                try {
                  const out = await repair.mutateAsync()
                  setRepairToken({ token: out.enrollment_token, expires: out.expires_at })
                  toast('success', t('admin.repair_token_issued', { expires: new Date(out.expires_at).toLocaleString() }))
                } catch (e: any) {
                  toast('error', e?.message ?? t('common.error'))
                }
              }}
            >
              {t('admin.repair')}
            </Button>
            {repairToken && (
              <code className="rounded border bg-muted px-2 py-1 text-xs break-all max-w-full">
                {repairToken.token}
              </code>
            )}
            {repairToken && (
              <Button variant="ghost" size="sm" onClick={() => navigator.clipboard.writeText(repairToken.token).then(() => toast('success', t('common.copied')))}>
                {t('common.copy')}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Telemetry</h2>
        <Tabs value={range} onValueChange={(v) => setRange(v as Range)}>
          <TabsList>
            <TabsTrigger value="1h">{t('range.1h')}</TabsTrigger>
            <TabsTrigger value="24h">{t('range.24h')}</TabsTrigger>
            <TabsTrigger value="7d">{t('range.7d')}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <Card>
        <CardHeader><CardTitle>{t('metric.cpu')}</CardTitle></CardHeader>
        <CardContent className="min-w-0">
          <TimeSeriesChart series={[{ name: 'CPU%', values: cpu }]} yMin={0} yMax={100} yFormat={(v) => `${v.toFixed(0)}%`} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{t('metric.mem')}</CardTitle></CardHeader>
        <CardContent className="min-w-0">
          <TimeSeriesChart series={[{ name: 'MEM%', values: memPctSeries }]} yMin={0} yMax={100} yFormat={(v) => `${v.toFixed(0)}%`} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>{t('metric.net')}</CardTitle></CardHeader>
        <CardContent className="min-w-0">
          <TimeSeriesChart
            series={[
              { name: 'rx', values: netRx },
              { name: 'tx', values: netTx },
            ]}
            yFormat={(v) => bps(v)}
            tooltipFormat={(v) => bps(v)}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between gap-2">
            <span>实时网速</span>
            {(live.ifaces?.length ?? 0) > 1 && (
              <span className="font-mono text-2xs font-normal text-muted-foreground">
                {live.ifaces!.length} NICs
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="min-w-0 space-y-3">
          {live.rx === null ? (
            <p className="text-muted-foreground text-xs">{live.connected ? '等待数据…' : '未连接'}</p>
          ) : (() => {
            const liveIfaces = live.ifaces ?? []
            const multiNIC = liveIfaces.length > 1
            const activeIface = multiNIC && selectedIface !== 'all' && liveIfaces.some((n) => n.name === selectedIface)
              ? selectedIface
              : 'all'
            const activeSeries = activeIface === 'all'
              ? { rx: live.rxSeries, tx: live.txSeries }
              : (live.ifaceSeries?.[activeIface] ?? { rx: [], tx: [] })
            return (
              <>
                <div className="text-sm font-mono tabular-nums">
                  ↑ {bps(live.tx ?? 0)}　↓ {bps(live.rx ?? 0)}
                </div>
                {multiNIC && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedIface('all')}
                      className={cn(
                        'rounded-md border px-3 py-2 text-left transition-colors',
                        activeIface === 'all'
                          ? 'border-primary bg-accent/50'
                          : 'border-border bg-sunken hover:border-strong',
                      )}
                    >
                      <div className="font-mono text-xs font-semibold text-foreground">
                        {t('server.all_ifaces', 'All interfaces')}
                      </div>
                      <div className="mt-1 flex items-center gap-3 font-mono tabular-nums text-xs">
                        <span className="text-metric-rx">↓ {bps(live.rx ?? 0)}</span>
                        <span className="text-metric-tx">↑ {bps(live.tx ?? 0)}</span>
                      </div>
                    </button>
                    {liveIfaces.map((nic) => {
                      const isSel = activeIface === nic.name
                      const active = nic.rx_bps > 0 || nic.tx_bps > 0
                      return (
                        <button
                          key={nic.name}
                          type="button"
                          onClick={() => setSelectedIface(nic.name)}
                          className={cn(
                            'rounded-md border px-3 py-2 text-left transition-colors',
                            isSel
                              ? 'border-primary bg-accent/50'
                              : 'border-border bg-sunken hover:border-strong',
                          )}
                        >
                          <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground">
                            <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', active ? 'bg-ok' : 'bg-fg-dim')} />
                            <span className="truncate">{nic.name}</span>
                          </div>
                          <div className="mt-1 flex items-center gap-3 font-mono tabular-nums text-xs">
                            <span className="text-metric-rx">↓ {bps(nic.rx_bps)}</span>
                            <span className="text-metric-tx">↑ {bps(nic.tx_bps)}</span>
                          </div>
                          {(nic.rx_bytes != null || nic.tx_bytes != null) && (
                            <div className="mt-1 flex items-center gap-3 font-mono tabular-nums text-2xs text-muted-foreground">
                              <span>↓ {bytes(nic.rx_bytes ?? 0)}</span>
                              <span>↑ {bytes(nic.tx_bytes ?? 0)}</span>
                            </div>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
                <TimeSeriesChart
                  series={[
                    { name: activeIface === 'all' ? 'rx' : `${activeIface} rx`, values: activeSeries.rx },
                    { name: activeIface === 'all' ? 'tx' : `${activeIface} tx`, values: activeSeries.tx },
                  ]}
                  yFormat={(v) => bps(v)}
                  tooltipFormat={(v) => bps(v)}
                />
              </>
            )
          })()}
        </CardContent>
      </Card>
      {points.length > 0 && (
        <p className="text-xs text-muted-foreground">
          mem snapshot: {bytes(points[points.length - 1].mem_used)} / {bytes(points[points.length - 1].mem_total)}
        </p>
      )}
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={t('servers.reset_traffic')}
        description={t('servers.reset_traffic_confirm')}
        onConfirm={() =>
          resetTraffic.mutate(undefined, {
            onSuccess: () => toast('success', t('admin.saved', 'Saved')),
            onError: (e: any) => toast('error', e?.message ?? t('common.error')),
          })
        }
      />
    </div>
  )
}

function EntryIPsEditor({
  sshHost,
  entries,
  candidates,
  saving,
  onSave,
}: {
  sshHost: string
  entries: ServerEntryIP[]
  candidates: IPCandidate[]
  saving: boolean
  onSave: (entries: ServerEntryIP[]) => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<ServerEntryIP[]>(entries)
  const serializedServer = JSON.stringify(entries)
  useEffect(() => {
    setDraft(entries)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serializedServer])

  const dirty = JSON.stringify(draft) !== serializedServer
  const existingHosts = new Set(draft.map((e) => e.host.trim().toLowerCase()).filter(Boolean))
  const addableCandidates = candidates.filter((c) => !existingHosts.has(c.addr.trim().toLowerCase()))
  const canImportSSH = Boolean(sshHost.trim()) && !existingHosts.has(sshHost.trim().toLowerCase())

  const updateRow = (idx: number, patch: Partial<ServerEntryIP>) => {
    setDraft((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)))
  }
  const removeRow = (idx: number) => {
    setDraft((prev) => prev.filter((_, i) => i !== idx))
  }
  const addRow = (host = '', label = '') => {
    setDraft((prev) => [...prev, { host, label, enabled: true }])
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Label>{t('server.entry_ips.title', 'Subscription entry IPs (dual-line / multi-IP)')}</Label>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t(
              'server.entry_ips.hint',
              'Leave empty to use SSH host above. When configured with enabled entries, subscriptions emit all enabled entries instead of SSH host.',
            )}
          </p>
        </div>
        <Button type="button" size="xs" variant="outline" onClick={() => addRow()}>
          <Plus className="h-3.5 w-3.5 mr-1" />
          {t('server.entry_ips.add', 'Add entry')}
        </Button>
      </div>

      {draft.length > 0 && (
        <div className="space-y-2">
          {draft.map((row, idx) => (
            <div key={idx} className="flex flex-wrap sm:flex-nowrap items-center gap-2 rounded-md border bg-sunken/50 px-2.5 py-2">
              <Switch
                checked={row.enabled}
                onCheckedChange={(v) => updateRow(idx, { enabled: v })}
                aria-label={t('server.entry_ips.enabled', 'Enabled')}
              />
              <Input
                className="h-8 w-full sm:w-32 text-xs"
                placeholder={t('server.entry_ips.label_placeholder', 'Line (e.g. CT / CU)')}
                value={row.label ?? ''}
                onChange={(e) => updateRow(idx, { label: e.target.value })}
              />
              <Input
                className="h-8 flex-1 min-w-[160px] font-mono text-xs"
                placeholder={t('server.entry_ips.host_placeholder', 'IPv4, IPv6, or domain')}
                value={row.host}
                onChange={(e) => updateRow(idx, { host: e.target.value })}
              />
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="w-7 p-0 text-muted-foreground hover:text-destructive shrink-0"
                onClick={() => removeRow(idx)}
                title={t('admin.delete', 'Delete')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

      {(canImportSSH || addableCandidates.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 text-2xs">
          <span className="text-muted-foreground">
            {t('server.entry_ips.quick_add', 'Quick add')}:
          </span>
          {canImportSSH && (
            <button
              type="button"
              onClick={() => addRow(sshHost.trim(), '')}
              className="rounded border bg-elev px-2 py-0.5 font-mono text-muted-foreground hover:text-foreground hover:border-strong transition-colors"
            >
              + SSH ({sshHost.trim()})
            </button>
          )}
          {addableCandidates.slice(0, 6).map((c) => (
            <button
              key={c.addr}
              type="button"
              onClick={() => addRow(c.addr, '')}
              className="rounded border bg-elev px-2 py-0.5 font-mono text-muted-foreground hover:text-foreground hover:border-strong transition-colors"
            >
              + {c.addr} ({c.source})
            </button>
          ))}
        </div>
      )}

      {dirty && (
        <div className="flex items-center gap-2 pt-1">
          <Button
            type="button"
            size="xs"
            disabled={saving || draft.some((e) => !e.host.trim())}
            onClick={() => onSave(draft)}
          >
            {saving ? t('admin.saving', 'Saving…') : t('server.entry_ips.save', 'Save entries')}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => setDraft(entries)}>
            {t('common.cancel', 'Cancel')}
          </Button>
        </div>
      )}
    </div>
  )
}

function KV({ k, v, long }: { k: string; v: string; long?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground">{k}</span>
      <span className={long ? 'truncate font-mono text-xs' : 'font-mono text-xs'}>{v}</span>
    </div>
  )
}

function Field({
  label,
  defaultValue,
  onBlur,
}: {
  label: string
  defaultValue: string
  onBlur: (v: string) => void
}) {
  const [val, setVal] = useState(defaultValue)
  useEffect(() => {
    setVal(defaultValue)
  }, [defaultValue])
  const commit = () => {
    if (val !== defaultValue) onBlur(val)
  }
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <Input
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            setVal(defaultValue)
            e.currentTarget.blur()
          }
        }}
      />
    </div>
  )
}
