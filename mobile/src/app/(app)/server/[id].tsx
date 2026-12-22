import React, { useEffect, useRef, useState } from 'react'
import { ScrollView, View, Text, ActivityIndicator, Alert, RefreshControl } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'
import { useServersLatest, useHostTraffic, updateAgent, repairServer, deleteServer } from '@/api/servers'
import { APIError } from '@/api/client'
import { isOnline, memPct, maxDiskArr, maxDiskPct, nullStr, useTelemetrySeries, type TelemetryRange } from '@/api/metrics'
import { bps, bytes, pct, relTime } from '@/lib/format'
import { useLiveNet } from '@/api/wallLive'
import {
  NavBar, IconButton, Pill, Card, CardHead, Button, ListRow, Cc, Empty, Kpi, statusOf, barKind,
  Segmented, AreaChart,
} from '@/components/ds'
import { useTheme } from '@/theme'

// expo-clipboard is a NATIVE module. Load it guardedly so a JS-only update on an
// older dev client (one built before this dep was added) doesn't crash the
// screen — Copy just disappears until the client is rebuilt.
let clipboardSet: ((s: string) => Promise<unknown>) | null = null
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  clipboardSet = require('expo-clipboard').setStringAsync
} catch {
  clipboardSet = null
}

const EM_DASH = '—'

// Hermes-safe local timestamp (no Intl/toLocaleString).
function fmtTime(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// One line in the details Card: dim label left, mono value right. `first` drops
// the top divider so it doesn't double up with the Card border.
function Row({ label, value, first }: { label: string; value: React.ReactNode; first?: boolean }) {
  const t = useTheme()
  return (
    <View style={{
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
      paddingVertical: 11, paddingHorizontal: 14,
      borderTopWidth: first ? 0 : 1, borderTopColor: t.border,
    }}>
      <Text style={{ fontFamily: t.font(), fontSize: 13, color: t.muted }}>{label}</Text>
      <Text
        numberOfLines={1}
        style={{ flexShrink: 1, textAlign: 'right', fontFamily: t.mono(), fontSize: 13, color: t.text }}
      >
        {value}
      </Text>
    </View>
  )
}

const RANGES: { value: TelemetryRange; label: string }[] = [
  { value: '1h', label: '1h' }, { value: '24h', label: '24h' }, { value: '7d', label: '7d' },
]

// One labelled chart inside the History card: mono label left, sparkline below.
function ChartBlock({ label, values, color, format }: {
  label: string; values: (number | null)[]; color?: string; format?: (v: number) => string
}) {
  const t = useTheme()
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontFamily: t.mono(), fontSize: 10, letterSpacing: 0.4, color: t.muted }}>{label}</Text>
      <AreaChart data={values} height={56} color={color} format={format} />
    </View>
  )
}

// History: telemetry charts (CPU / MEM / NET) with a 1h/24h/7d range selector.
function History({ id }: { id: number }) {
  const t = useTheme()
  const [range, setRange] = useState<TelemetryRange>('1h')
  const q = useTelemetrySeries(id, range)
  const pts = q.data ?? []
  const fmtPct = (v: number) => pct(v)
  return (
    <Card>
      <CardHead>
        <Text style={{ flex: 1, fontFamily: t.font(500), fontSize: 12.5, color: t.text }}>History</Text>
        <Segmented value={range} onChange={setRange} options={RANGES} />
      </CardHead>
      <View style={{ padding: 14, gap: 14 }}>
        {q.isLoading ? (
          <ActivityIndicator color={t.primary} style={{ marginVertical: 40 }} />
        ) : (
          <>
            <ChartBlock label="CPU %" values={pts.map((p) => p.cpu_pct ?? null)} color={t.metricCpu} format={fmtPct} />
            <ChartBlock label="MEM %" values={pts.map((p) => memPct(p))} color={t.metricMem} format={fmtPct} />
            <ChartBlock label="NET ↓ RX" values={pts.map((p) => p.net_rx_bps ?? null)} color={t.metricRx} format={bps} />
            <ChartBlock label="NET ↑ TX" values={pts.map((p) => p.net_tx_bps ?? null)} color={t.metricTx} format={bps} />
          </>
        )}
      </View>
    </Card>
  )
}

// Traffic: current billing-cycle counters (read-only — reset-day editing and
// manual reset stay on web this round).
function Traffic({ id }: { id: number }) {
  const t = useTheme()
  const q = useHostTraffic(id)
  const d = q.data
  return (
    <Card>
      <CardHead>Traffic</CardHead>
      {q.isLoading ? (
        <ActivityIndicator color={t.primary} style={{ marginVertical: 24 }} />
      ) : !d ? (
        <Text style={{ fontFamily: t.mono(), fontSize: 12, color: t.muted, padding: 14 }}>
          {q.isError ? 'failed to load traffic' : 'no traffic data'}
        </Text>
      ) : (
        <View>
          <Row first label="This cycle" value={`↑ ${bytes(d.cum_bytes_up)}  ↓ ${bytes(d.cum_bytes_down)}`} />
          <Row
            label="Previous cycle"
            value={
              <Text style={{ fontFamily: t.mono(), fontSize: 12, color: t.muted }}>
                {`↑ ${bytes(d.prev_bytes_up)}  ↓ ${bytes(d.prev_bytes_down)}`}
              </Text>
            }
          />
          <Text style={{ fontFamily: t.font(), fontSize: 11.5, color: t.muted, paddingHorizontal: 14, paddingBottom: 12 }}>
            resets day {d.reset_day}{d.last_reset_at ? ` · last reset ${relTime(d.last_reset_at)}` : ''}
          </Text>
        </View>
      )}
    </Card>
  )
}

type ActionKey = 'update' | 'repair' | 'delete'

// Actions: per-host admin operations. Each action keeps its own busy flag and
// inline error (same pattern as plugin/[id]/hosts.tsx); confirms via Alert.
function Actions({ id, name }: { id: number; name: string }) {
  const t = useTheme()
  const router = useRouter()
  const qc = useQueryClient()
  const [busy, setBusy] = useState<ActionKey | null>(null)
  const [errors, setErrors] = useState<Partial<Record<ActionKey, string>>>({})
  const [notice, setNotice] = useState<{ key: 'update' | 'repair'; msg: string } | null>(null)
  const [repairToken, setRepairToken] = useState<{ token: string; expires: string } | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current) }, [])

  const flashNotice = (key: 'update' | 'repair', msg: string) => {
    setNotice({ key, msg })
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), 4000)
  }

  const run = async (action: ActionKey, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(action)
    setErrors((prev) => ({ ...prev, [action]: '' }))
    try {
      await fn()
    } catch (e) {
      const msg = e instanceof APIError && e.status === 409
        ? 'agent offline — bring it online first'
        : e instanceof Error ? e.message : `${action} failed`
      setErrors((prev) => ({ ...prev, [action]: msg }))
    } finally {
      setBusy(null)
    }
  }

  const confirmUpdate = () => {
    Alert.alert('Update agent?', `Push an agent self-update to ${name}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Update',
        onPress: () => { void run('update', async () => { await updateAgent(id); flashNotice('update', 'agent update started') }) },
      },
      {
        text: 'Update (CN mirror)',
        onPress: () => { void run('update', async () => { await updateAgent(id, true); flashNotice('update', 'agent update started (CN mirror)') }) },
      },
    ])
  }

  const confirmRepair = () => {
    Alert.alert('Repair enrollment?', 'Issues a short-lived token to re-enroll the agent on this host.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Repair',
        onPress: () => {
          void run('repair', async () => {
            const out = await repairServer(id)
            setRepairToken({ token: out.enrollment_token, expires: out.expires_at })
          })
        },
      },
    ])
  }

  const confirmDelete = () => {
    Alert.alert(`Delete ${name}?`, 'Removes this server and its data from Shepherd.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void run('delete', async () => {
            await deleteServer(id)
            await qc.invalidateQueries({ queryKey: ['servers'] })
            router.back()
          })
        },
      },
    ])
  }

  const spinner = (k: ActionKey) =>
    busy === k ? <ActivityIndicator size="small" color={t.primary} testID={`busy-${k}`} /> : null
  const errLine = (k: ActionKey) =>
    errors[k] ? (
      <Text testID={`action-error-${k}`} style={{ fontFamily: t.mono(), fontSize: 12, color: t.err, paddingHorizontal: 14, paddingBottom: 10 }}>
        {errors[k]}
      </Text>
    ) : null
  const divider = { borderTopWidth: 1, borderTopColor: t.border }

  return (
    <Card>
      <CardHead>Actions</CardHead>
      <ListRow
        icon="refresh-cw"
        title="Update agent"
        sub="self-update via control channel"
        chevron={false}
        onPress={busy ? undefined : confirmUpdate}
        right={spinner('update')}
      />
      {notice?.key === 'update' ? (
        <Text testID="action-notice" style={{ fontFamily: t.mono(), fontSize: 12, color: t.ok, paddingHorizontal: 14, paddingBottom: 10 }}>
          {notice.msg}
        </Text>
      ) : null}
      {errLine('update')}
      <View style={divider}>
        <ListRow
          icon="shield"
          title="Repair enrollment"
          sub="issue a re-enrollment token"
          chevron={false}
          onPress={busy ? undefined : confirmRepair}
          right={spinner('repair')}
        />
      </View>
      {errLine('repair')}
      {repairToken ? (
        <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 8 }}>
          <Text
            selectable
            testID="repair-token"
            style={{
              fontFamily: t.mono(), fontSize: 12, color: t.text,
              backgroundColor: t.sunken, borderRadius: t.radius, padding: 10,
            }}
          >
            {repairToken.token}
          </Text>
          <Text style={{ fontFamily: t.font(), fontSize: 11.5, color: t.muted }}>
            expires {fmtTime(repairToken.expires)}
          </Text>
          {clipboardSet ? (
            <Button
              testID="copy-token"
              variant="outline"
              icon="copy"
              onPress={() => { void clipboardSet?.(repairToken.token); flashNotice('repair', 'token copied') }}
            >
              Copy
            </Button>
          ) : null}
          {notice?.key === 'repair' ? (
            <Text testID="repair-notice" style={{ fontFamily: t.mono(), fontSize: 12, color: t.ok }}>
              {notice.msg}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View style={divider}>
        <ListRow
          icon="x"
          iconColor={t.err}
          title="Delete server"
          titleColor={t.err}
          sub="remove this host from Shepherd"
          chevron={false}
          onPress={busy ? undefined : confirmDelete}
          right={spinner('delete')}
        />
      </View>
      {errLine('delete')}
    </Card>
  )
}

export default function ServerDetail() {
  const t = useTheme()
  const router = useRouter()
  const qc = useQueryClient()
  const { id } = useLocalSearchParams<{ id: string }>()
  const serverID = Number(id)
  const live = useLiveNet(serverID)
  const latest = useServersLatest()
  const [refreshing, setRefreshing] = useState(false)
  const onRefresh = async () => {
    setRefreshing(true)
    try {
      await Promise.all([
        latest.refetch?.(),
        qc.invalidateQueries({ queryKey: ['telemetry', serverID] }),
        qc.invalidateQueries({ queryKey: ['host-traffic', serverID] }),
      ])
    } finally {
      setRefreshing(false)
    }
  }
  const row = latest.data?.find((s) => s.id === serverID)

  if (!row && latest.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <NavBar backLabel="Servers" onBack={() => router.back()} />
        <ActivityIndicator color={t.primary} style={{ marginTop: 32 }} />
      </View>
    )
  }
  if (!row && latest.isError) {
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <NavBar title="Error" backLabel="Servers" onBack={() => router.back()} />
        <View style={{ alignItems: 'center', gap: 12, padding: 24 }}>
          <Text style={{ fontFamily: t.font(), fontSize: t.fs.sm, color: t.err }}>
            Failed to load server details.
          </Text>
          <Button variant="outline" icon="refresh-cw" onPress={() => { void latest.refetch?.() }}>
            Retry
          </Button>
        </View>
      </View>
    )
  }
  if (!row) {
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <NavBar title="Not found" backLabel="Servers" onBack={() => router.back()} />
        <Empty>Host #{String(id)} not found.</Empty>
      </View>
    )
  }

  const l = row.latest
  const online = isOnline(row)
  const alias = nullStr(row.public_alias) || row.name
  const group = nullStr(row.public_group)
  const cc = nullStr(row.country_code)
  const kernel = nullStr(row.agent_kernel)
  const cpuVal = live?.cpu_pct ?? l?.cpu_pct ?? null
  const memVal = live?.mem_pct ?? memPct(l)
  const diskVal = maxDiskArr(live?.disks_pct) ?? maxDiskPct(l?.disks_json)
  const load1 = live?.load_1 ?? l?.load_1
  const tcpConn = live?.tcp_conn ?? l?.tcp_conn
  const rx = live?.rx_bps ?? l?.net_rx_bps ?? 0
  const tx = live?.tx_bps ?? l?.net_tx_bps ?? 0
  const netIfaces = live?.net_ifaces ?? []
  const st = statusOf({
    online,
    cpu: cpuVal ?? 0,
    mem: memVal ?? 0,
    disk: diskVal ?? 0,
  })
  const lastSeen = live?.ts ?? (typeof row.agent_last_seen === 'object' && row.agent_last_seen?.Valid
    ? row.agent_last_seen.Time
    : null)
  const load = load1 != null ? load1.toFixed(2) : EM_DASH

  const openConsole = () => router.push(`/(app)/console/${row.id}`)

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <NavBar
        title={alias}
        backLabel="Servers"
        onBack={() => router.back()}
        actions={<IconButton name="square-terminal" size={20} onPress={openConsole} />}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16, paddingBottom: 44, gap: 16 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.primary} />}
      >
        <View style={{ gap: 9 }}>
          <Text
            numberOfLines={1}
            style={{ fontFamily: t.mono(600), fontSize: 23, letterSpacing: -0.23, color: t.text }}
          >
            {row.name}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <Pill kind={st.kind}>{st.label}</Pill>
            {group ? <Pill kind="neutral">{group}</Pill> : null}
            {cc ? <Pill kind="neutral"><Cc code={cc} /></Pill> : null}
          </View>
        </View>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          <View style={{ flexGrow: 1, flexBasis: '46%' }}>
            <Kpi
              label="CPU"
              value={online ? pct(cpuVal) : EM_DASH}
              tone={online ? (barKind(cpuVal) || undefined) : undefined}
              channel="cpu"
              progress={online ? cpuVal : null}
            />
          </View>
          <View style={{ flexGrow: 1, flexBasis: '46%' }}>
            <Kpi
              label="Memory"
              value={online ? pct(memVal) : EM_DASH}
              tone={online ? (barKind(memVal) || undefined) : undefined}
              channel="mem"
              progress={online ? memVal : null}
            />
          </View>
          <View style={{ flexGrow: 1, flexBasis: '46%' }}>
            <Kpi
              label="Disk"
              value={online ? pct(diskVal) : EM_DASH}
              tone={online ? (barKind(diskVal) || undefined) : undefined}
              channel="disk"
              progress={online ? diskVal : null}
            />
          </View>
          <View style={{ flexGrow: 1, flexBasis: '46%' }}>
            <Kpi label="Load 1m" value={online ? load : EM_DASH} channel="traffic" />
          </View>
        </View>

        <Card>
          <Row first label="Net" value={online ? `↓ ${bps(rx)}  ↑ ${bps(tx)}` : EM_DASH} />
          <Row label="TCP conns" value={online && tcpConn != null ? String(tcpConn) : EM_DASH} />
          <Row label="OS / Arch" value={`${nullStr(row.agent_os) || EM_DASH} / ${nullStr(row.agent_arch) || EM_DASH}`} />
          <Row label="Kernel" value={kernel || EM_DASH} />
          <Row label="Last seen" value={lastSeen ? relTime(lastSeen) : EM_DASH} />
        </Card>

        {online && netIfaces.length > 1 ? (
          <Card>
            <CardHead>{`Network interfaces (${netIfaces.length})`}</CardHead>
            {netIfaces.map((nic, idx) => {
              const active = nic.rx_bps > 0 || nic.tx_bps > 0
              return (
                <View
                  key={nic.name}
                  style={{
                    paddingVertical: 10, paddingHorizontal: 14, gap: 4,
                    borderTopWidth: idx === 0 ? 0 : 1, borderTopColor: t.border,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: active ? t.ok : t.fgDim }} />
                    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontFamily: t.mono(600), fontSize: 12.5, color: t.text }}>
                      {nic.name}
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <Text style={{ fontFamily: t.mono(500), fontSize: 12, color: t.metricRx }}>↓ {bps(nic.rx_bps)}</Text>
                      <Text style={{ fontFamily: t.mono(500), fontSize: 12, color: t.metricTx }}>↑ {bps(nic.tx_bps)}</Text>
                    </View>
                  </View>
                  {(nic.rx_bytes != null || nic.tx_bytes != null) ? (
                    <Text style={{ fontFamily: t.mono(), fontSize: 11, color: t.muted, marginLeft: 13 }}>
                      {`total  ↓ ${bytes(nic.rx_bytes ?? 0)}  ↑ ${bytes(nic.tx_bytes ?? 0)}`}
                    </Text>
                  ) : null}
                </View>
              )
            })}
          </Card>
        ) : null}

        <History id={row.id} />

        <Traffic id={row.id} />

        <View style={{ gap: 12 }}>
          <Button variant="primary" block icon="square-terminal" onPress={openConsole}>Open console</Button>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Button variant="outline" block icon="folder-tree" onPress={() => router.push(`/(app)/files/${row.id}`)}>Files</Button>
            </View>
            <View style={{ flex: 1 }}>
              <Button variant="outline" block icon="play" onPress={() => router.push(`/(app)/scripts?serverId=${row.id}`)}>Run script</Button>
            </View>
          </View>
        </View>

        <Actions id={row.id} name={alias} />
      </ScrollView>
    </View>
  )
}
