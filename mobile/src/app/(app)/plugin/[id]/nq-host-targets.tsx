import { useContext, useMemo, useState } from 'react'
import { View, Text, ScrollView, Pressable, ActivityIndicator, RefreshControl } from 'react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { QueryClientContext } from '@tanstack/react-query'
import {
  useNetqualityHostTargets, updateNetqualityHostTargets,
  type NetqualityISP, type NetqualityHostTarget,
} from '@/api/netquality'
import { cmpStr } from '@/lib/format'
import { useTheme } from '@/theme'
import { Screen } from '@/components/Screen'
import { NavBar, Card, CardHead, Switch, Button, Empty, ErrLine, Input, Icon } from '@/components/ds'

const ISP_ORDER: NetqualityISP[] = ['telecom', 'unicom', 'mobile', 'overseas']
const ISP_LABEL: Record<NetqualityISP, string> = {
  telecom: '电信',
  unicom: '联通',
  mobile: '移动',
  overseas: '海外',
}

// initialSelection derives the seed Set of selected target ids from the query
// data — a pure derive, NOT setState-in-effect (eslint forbids the effect form).
export function initialSelection(rows: readonly NetqualityHostTarget[]): Set<number> {
  return new Set(rows.filter((r) => r.selected).map((r) => r.target_id))
}

function TargetPicker({ serverID }: { serverID: number }) {
  const t = useTheme()
  const router = useRouter()
  const qc = useContext(QueryClientContext)
  const q = useNetqualityHostTargets(serverID)
  // Local edit buffer. Seeded lazily from query data on the render where it first
  // resolves (a derive guarded by a "did we seed yet" + dirty flag in state),
  // never via an effect, and never clobbering unsaved edits on background refetch.
  const [seededFor, setSeededFor] = useState<readonly NetqualityHostTarget[] | null>(null)
  const [dirty, setDirty] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (q.data && q.data !== seededFor && !dirty) {
    setSeededFor(q.data)
    setSelected(initialSelection(q.data))
  }

  const grouped = useMemo(() => {
    const term = search.trim().toLowerCase()
    const m = new Map<NetqualityISP, NetqualityHostTarget[]>()
    for (const r of q.data ?? []) {
      if (
        term &&
        !r.region.toLowerCase().includes(term) &&
        !r.label.toLowerCase().includes(term) &&
        !r.host.toLowerCase().includes(term)
      ) {
        continue
      }
      const arr = m.get(r.isp) ?? []
      arr.push(r)
      m.set(r.isp, arr)
    }
    for (const arr of m.values()) arr.sort((a, b) => cmpStr(a.label, b.label))
    return m
  }, [q.data, search])

  const toggle = (id: number) => {
    setDirty(true)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  const onRefresh = async () => {
    setRefreshing(true)
    try { await q.refetch() } finally { setRefreshing(false) }
  }

  const save = async () => {
    setBusy(true); setError(null)
    try {
      await updateNetqualityHostTargets(serverID, [...selected])
      await Promise.all([
        qc?.invalidateQueries({ queryKey: ['netquality-host-targets', serverID] }),
        qc?.invalidateQueries({ queryKey: ['netquality-latest', serverID] }),
      ])
      router.back()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'save failed')
    } finally {
      setBusy(false)
    }
  }

  if (q.isLoading) {
    return <ActivityIndicator testID="picker-loading" color={t.primary} style={{ marginTop: 32 }} />
  }
  if (q.isError) {
    return (
      <View style={{ alignItems: 'center', gap: 12, padding: 24 }}>
        <ErrLine>Failed to load targets.</ErrLine>
        <Button variant="outline" icon="refresh-cw" onPress={() => { void q.refetch() }}>Retry</Button>
      </View>
    )
  }
  if ((q.data ?? []).length === 0) {
    return <Empty>No enabled targets — add some in the Targets tab.</Empty>
  }

  const totalFiltered = [...grouped.values()].reduce((n, arr) => n + arr.length, 0)

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16, paddingBottom: 24, gap: 14 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.primary} />}
      >
        <View style={{ justifyContent: 'center' }}>
          <Input
            testID="picker-search"
            value={search}
            onChangeText={setSearch}
            placeholder="Search region, label, or host"
            autoCapitalize="none"
            autoCorrect={false}
            style={{ height: 36, fontSize: t.fs.sm, paddingRight: 36 }}
          />
          {search !== '' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setSearch('')}
              style={{ position: 'absolute', right: 0, width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
            >
              <Icon name="x" size={14} color={t.muted} />
            </Pressable>
          ) : null}
        </View>
        {totalFiltered === 0 ? <Empty>No matching targets.</Empty> : null}
        {ISP_ORDER.map((isp) => {
          const rows = grouped.get(isp) ?? []
          if (rows.length === 0) return null
          return (
            <Card key={isp}>
              <CardHead>{ISP_LABEL[isp]}</CardHead>
              {rows.map((r) => (
                <View
                  key={String(r.target_id)}
                  style={{
                    flexDirection: 'row', alignItems: 'center', gap: 8,
                    paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.border,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontFamily: t.font(500), fontSize: t.fs.sm, color: t.text }}>
                      {r.label}
                    </Text>
                    <Text numberOfLines={1} style={{ fontFamily: t.mono(), fontSize: t.fs.xs, color: t.muted, marginTop: 2 }}>
                      {r.region}{r.region ? ' · ' : ''}{r.host}
                    </Text>
                  </View>
                  <Switch
                    testID={`pick-${r.target_id}`}
                    on={selected.has(r.target_id)}
                    onChange={() => toggle(r.target_id)}
                  />
                </View>
              ))}
            </Card>
          )
        })}
        {error ? <ErrLine>{error}</ErrLine> : null}
      </ScrollView>
      <View style={{ padding: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: t.border, gap: 8, backgroundColor: t.surface }}>
        <Text style={{ fontFamily: t.mono(), fontSize: 11.5, color: t.fgDim, textAlign: 'center' }}>
          {selected.size} selected
        </Text>
        <Button testID="picker-save" variant="primary" block disabled={busy} onPress={save}>Save</Button>
      </View>
    </View>
  )
}

export default function NetqualityHostTargetsScreen() {
  const router = useRouter()
  const { serverId } = useLocalSearchParams<{ id: string; serverId?: string }>()
  const sid = Number(serverId)
  const valid = serverId != null && serverId !== 'undefined' && Number.isFinite(sid)
  return (
    <Screen edges={['bottom']}>
      <Stack.Screen options={{ title: 'Host targets' }} />
      <NavBar title="Host targets" onBack={() => router.back()} backLabel="Network quality" />
      {valid ? (
        <TargetPicker serverID={sid} />
      ) : (
        <Empty>No server selected.</Empty>
      )}
    </Screen>
  )
}
