import type { ServerEntryIP, ServerRecord } from '@/api/servers'

// Resolve active subscription/share-URL entry endpoints for a server.
// Full-override semantics: when entry_ips contains at least one enabled row
// with a non-empty host, those entries replace ssh_host; otherwise falls back
// to ssh_host.
export function effectiveServerEntries(
  s: Pick<ServerRecord, 'ssh_host' | 'entry_ips'> | undefined,
): ServerEntryIP[] {
  if (!s) return []
  const seen = new Set<string>()
  const active: ServerEntryIP[] = []
  for (const e of s.entry_ips ?? []) {
    if (!e.enabled) continue
    let h = e.host.trim()
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1).trim()
    if (!h) continue
    const key = h.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    active.push({ host: h, label: e.label?.trim() || undefined, enabled: true })
  }
  if (active.length > 0) return active
  const fallback = s.ssh_host?.Valid ? s.ssh_host.String.trim() : ''
  if (!fallback) return []
  return [{ host: fallback, enabled: true }]
}

export function formatURLHost(host: string): string {
  const h = host.trim()
  if (h.includes(':') && !h.startsWith('[')) return `[${h}]`
  return h
}
