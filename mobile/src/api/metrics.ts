import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { authedFetch } from './authed'
import type { Point, ServerRow, NullStr } from './servers'

export type { Point } from './servers'

const ONLINE_WINDOW_MS = 90_000

export type TelemetryRange = '1h' | '24h' | '7d'

// useTelemetrySeries fetches the history series for one server. 1h is raw 30s
// samples so it refreshes at that cadence; the rolled-up ranges move slower.
export function useTelemetrySeries(id: number, range: TelemetryRange): UseQueryResult<Point[]> {
  return useQuery({
    queryKey: ['telemetry', id, range],
    queryFn: () => authedFetch<Point[]>(`/api/servers/${id}/telemetry?range=${range}`),
    refetchInterval: range === '1h' ? 30000 : 60000,
    staleTime: 10000,
  })
}

// nullStr extracts a plain string from a Go sql.NullString ({String, Valid}),
// a plain string, or null/undefined → '' when absent.
export function nullStr(v: NullStr | string | null | undefined): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  return v.Valid ? v.String : ''
}

export function memPct(p: Point | null): number | null {
  if (!p || p.mem_used == null || p.mem_total == null || p.mem_total === 0) return null
  return (p.mem_used / p.mem_total) * 100
}

export function maxDiskArr(disks?: number[] | null): number | null {
  if (!disks || disks.length === 0) return null
  return Math.max(...disks)
}

export function maxDiskPct(disksJSON?: string): number | null {
  if (!disksJSON) return null
  try {
    const arr = JSON.parse(disksJSON)
    if (!Array.isArray(arr) || arr.length === 0) return null
    let best: number | null = null
    for (const item of arr as { used?: number; total?: number; pct?: number }[]) {
      let v: number | null = null
      if (typeof item.pct === 'number') v = item.pct
      else if (typeof item.used === 'number' && typeof item.total === 'number' && item.total > 0) {
        v = (item.used / item.total) * 100
      }
      if (v != null && (best == null || v > best)) best = v
    }
    return best
  } catch {
    return null
  }
}

export function firstDiskPct(disksJSON?: string): number | null {
  return maxDiskPct(disksJSON)
}

function lastSeenISO(v: ServerRow['agent_last_seen']): string | null {
  if (!v) return null
  if (typeof v === 'string') return v
  return v.Valid ? v.Time : null
}

export function isOnline(row: ServerRow): boolean {
  if (typeof row.connected === 'boolean') return row.connected
  const iso = lastSeenISO(row.agent_last_seen)
  if (!iso) return false
  return Date.now() - new Date(iso).getTime() <= ONLINE_WINDOW_MS
}
