import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Pill } from '@/components/Pill'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useUI } from '@/store/ui'
import { copyText } from '@/lib/clipboard'
import {
  listSingboxInbounds, deleteSingboxInbound,
  fetchSingboxTrafficBatch, patchSingboxServerVersion, listPluginHosts,
  type SingboxInbound, type PluginHost,
} from '@/api/plugins'
import InboundDialog from './InboundDialog'
import BulkRelayDialog from './BulkRelayDialog'
import WGPeersDialog from './WGPeersDialog'
import { useServers, type ServerEntryIP } from '@/api/servers'
import { effectiveServerEntries, formatURLHost } from '@/lib/entryIPs'

// All 18 protocols that have share-URL builders implemented.
// snell-v5/snell-v6 are intentionally excluded — there is no de-facto
// standard "snell://" share-link format (unlike vless://, vmess://, etc.),
// so buildSingboxShareURL falls through to its default `return null` for
// them and the Copy URL button stays disabled.
const SINGBOX_URL_PROTOCOLS = new Set([
  'vless-reality',
  'vless-ws-tls',
  'vless-h2-tls',
  'vless-httpupgrade-tls',
  'vmess-tcp',
  'vmess-http',
  'vmess-quic',
  'vmess-ws-tls',
  'vmess-h2-tls',
  'vmess-httpupgrade-tls',
  'trojan-tls',
  'trojan-ws-tls',
  'trojan-h2-tls',
  'trojan-httpupgrade-tls',
  'hysteria2',
  'tuic-v5',
  'anytls',
  'shadowsocks-2022',
])

function buildSingboxShareURL(inbound: SingboxInbound, hostname: string, entryLabel?: string): string | null {
  if (!hostname || !inbound.port) return null
  const urlHost = formatURLHost(hostname)
  const displayName = `${inbound.server_name}/${inbound.tag}${entryLabel ? ` - ${entryLabel}` : ''}`
  const label = encodeURIComponent(displayName)
  const p = inbound.protocol

  // ── VLESS family ────────────────────────────────────────────────────────────
  if (p === 'vless-reality') {
    if (!inbound.uuid || !inbound.reality_public_key) return null
    const q = new URLSearchParams({
      encryption: 'none',
      security: 'reality',
      sni: inbound.sni ?? '',
      fp: 'chrome',
      pbk: inbound.reality_public_key,
      sid: inbound.reality_short_id ?? '',
      type: 'tcp',
      flow: 'xtls-rprx-vision',
    })
    return `vless://${inbound.uuid}@${urlHost}:${inbound.port}?${q.toString()}#${label}`
  }

  if (p === 'vless-ws-tls' || p === 'vless-h2-tls' || p === 'vless-httpupgrade-tls') {
    if (!inbound.uuid) return null
    const netMap: Record<string, string> = {
      'vless-ws-tls': 'ws',
      'vless-h2-tls': 'http',
      'vless-httpupgrade-tls': 'httpupgrade',
    }
    const q = new URLSearchParams({
      encryption: 'none',
      security: 'tls',
      sni: inbound.sni ?? inbound.transport_host ?? '',
      fp: 'chrome',
      type: netMap[p],
      path: inbound.transport_path || '/',
      host: inbound.transport_host ?? '',
    })
    return `vless://${inbound.uuid}@${urlHost}:${inbound.port}?${q.toString()}#${label}`
  }

  // ── VMess family ─────────────────────────────────────────────────────────────
  if (p === 'vmess-tcp' || p === 'vmess-http' || p === 'vmess-quic' ||
      p === 'vmess-ws-tls' || p === 'vmess-h2-tls' || p === 'vmess-httpupgrade-tls') {
    if (!inbound.uuid) return null
    const netMap: Record<string, string> = {
      'vmess-tcp': 'tcp',
      'vmess-http': 'tcp',
      'vmess-quic': 'quic',
      'vmess-ws-tls': 'ws',
      'vmess-h2-tls': 'h2',
      'vmess-httpupgrade-tls': 'httpupgrade',
    }
    const tlsProtos = new Set(['vmess-ws-tls', 'vmess-h2-tls', 'vmess-httpupgrade-tls'])
    const obj = {
      v: '2',
      ps: displayName,
      add: hostname,
      port: String(inbound.port),
      id: inbound.uuid,
      aid: String(inbound.alter_id ?? 0),
      scy: 'auto',
      net: netMap[p],
      type: p === 'vmess-http' ? 'http' : 'none',
      host: inbound.transport_host ?? '',
      path: inbound.transport_path || '/',
      tls: tlsProtos.has(p) ? 'tls' : '',
      sni: inbound.sni ?? inbound.transport_host ?? '',
    }
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(obj))))
    return `vmess://${b64}`
  }

  // ── Trojan family ────────────────────────────────────────────────────────────
  if (p === 'trojan-tls' || p === 'trojan-ws-tls' || p === 'trojan-h2-tls' || p === 'trojan-httpupgrade-tls') {
    if (!inbound.password) return null
    const netMap: Record<string, string> = {
      'trojan-tls': 'tcp',
      'trojan-ws-tls': 'ws',
      'trojan-h2-tls': 'http',
      'trojan-httpupgrade-tls': 'httpupgrade',
    }
    const q = new URLSearchParams({
      security: 'tls',
      sni: inbound.sni ?? '',
      type: netMap[p],
    })
    if (p !== 'trojan-tls') {
      q.set('path', inbound.transport_path || '/')
      q.set('host', inbound.transport_host ?? '')
    }
    const password = encodeURIComponent(inbound.password)
    return `trojan://${password}@${urlHost}:${inbound.port}?${q.toString()}#${label}`
  }

  // ── Single protocols ─────────────────────────────────────────────────────────
  if (p === 'hysteria2') {
    if (!inbound.password || !inbound.sni) return null
    const q = new URLSearchParams({ sni: inbound.sni, insecure: '0' })
    const password = encodeURIComponent(inbound.password)
    return `hysteria2://${password}@${urlHost}:${inbound.port}?${q.toString()}#${label}`
  }

  if (p === 'tuic-v5') {
    if (!inbound.uuid || !inbound.password || !inbound.sni) return null
    const q = new URLSearchParams({
      congestion_control: 'cubic',
      udp_relay_mode: 'native',
      sni: inbound.sni,
    })
    const password = encodeURIComponent(inbound.password)
    return `tuic://${inbound.uuid}:${password}@${urlHost}:${inbound.port}?${q.toString()}#${label}`
  }

  if (p === 'anytls') {
    if (!inbound.password) return null
    const q = new URLSearchParams({ insecure: '0' })
    if (inbound.sni) q.set('sni', inbound.sni)
    const password = encodeURIComponent(inbound.password)
    return `anytls://${password}@${urlHost}:${inbound.port}?${q.toString()}#${label}`
  }

  if (p === 'shadowsocks-2022') {
    if (!inbound.ss_method || !inbound.ss_password) return null
    const userinfo = btoa(`${inbound.ss_method}:${inbound.ss_password}`).replace(/=/g, '')
    return `ss://${userinfo}@${urlHost}:${inbound.port}#${label}`
  }

  return null
}

export default function InboundsTab() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const toast = useUI((s) => s.toast)
  const serversQ = useServers({ refetchInterval: 30_000 })
  const inboundsQ = useQuery({
    queryKey: ['singbox', 'inbounds'],
    queryFn: () => listSingboxInbounds(),
    refetchInterval: 5_000,
  })
  const hostsQ = useQuery({
    queryKey: ['plugin-hosts', 'singbox'],
    queryFn: () => listPluginHosts('singbox'),
    refetchInterval: 5_000,
  })

  // Group inbounds by server_id
  const groups = useMemo(() => {
    const m = new Map<number, SingboxInbound[]>()
    for (const i of inboundsQ.data ?? []) {
      const arr = m.get(i.server_id) ?? []
      arr.push(i)
      m.set(i.server_id, arr)
    }
    return m
  }, [inboundsQ.data])

  // Count relay dependents per landing-inbound id
  const dependentsByLandingID = useMemo(() => {
    const m = new Map<number, number>()
    for (const i of inboundsQ.data ?? []) {
      if (i.role === 'relay' && i.upstream_inbound_id != null) {
        m.set(i.upstream_inbound_id, (m.get(i.upstream_inbound_id) ?? 0) + 1)
      }
    }
    return m
  }, [inboundsQ.data])

  // Inbound by id for forward-relay URL building: a forward relay's
  // share URL is the LANDING's protocol config with the relay's
  // hostname:port substituted, since the relay carries no per-row
  // secrets in forward mode.
  const inboundByID = useMemo(() => {
    const m = new Map<number, SingboxInbound>()
    for (const i of inboundsQ.data ?? []) m.set(i.id, i)
    return m
  }, [inboundsQ.data])

  // PluginHost lookup for singbox version + process status
  const hostByServer = useMemo(() => {
    const m = new Map<number, PluginHost>()
    for (const h of hostsQ.data ?? []) m.set(h.server_id, h)
    return m
  }, [hostsQ.data])

  const del = useMutation({
    mutationFn: (id: number) => deleteSingboxInbound(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['singbox', 'inbounds'] })
      qc.invalidateQueries({ queryKey: ['plugin-hosts', 'singbox'] })
    },
    onError: (e: any) => toast('error', String(e?.message ?? e)),
  })

  // Active/idle detection: binary signal from last 2-min traffic batch.
  // Group tags by server_id to issue one batch call per server.
  const allTags = useMemo(() => (inboundsQ.data ?? []).map((i) => i.tag), [inboundsQ.data])

  const tagsByServer = useMemo(() => {
    const m = new Map<number, string[]>()
    for (const i of inboundsQ.data ?? []) {
      const arr = m.get(i.server_id) ?? []
      arr.push(i.tag)
      m.set(i.server_id, arr)
    }
    return m
  }, [inboundsQ.data])

  const activeByTag = useQuery({
    queryKey: ['singbox', 'traffic', 'active', allTags.join(',')],
    queryFn: async () => {
      const now = new Date()
      const from = new Date(now.getTime() - 2 * 60 * 1000).toISOString()
      const to = now.toISOString()
      const results = await Promise.all(
        Array.from(tagsByServer.entries()).map(([serverID, tags]) =>
          // sing-box agent emits kind="landing"|"relay" (not "inbound"); omit the
          // kind filter so the WHERE clause doesn't exclude every row.
          fetchSingboxTrafficBatch({ server_id: serverID, tags, from, to, resolution: 'raw' })
        )
      )
      const active = new Map<string, boolean>()
      for (const res of results) {
        for (const series of res.series ?? []) {
          const hasTraffic = series.points.some((p) => p.bytes_up + p.bytes_down > 0)
          active.set(series.tag, hasTraffic)
        }
      }
      return active
    },
    enabled: allTags.length > 0,
    refetchInterval: 30_000,
  })

  const activeMap: Map<string, boolean> = activeByTag.data ?? new Map()

  const [dialog, setDialog] = useState<
    { kind: 'new'; serverID?: number } |
    { kind: 'edit'; inbound: SingboxInbound } |
    null
  >(null)

  const [bulkRelayTarget, setBulkRelayTarget] = useState<SingboxInbound | null>(null)
  const [peersTarget, setPeersTarget] = useState<{
    wgInbound: SingboxInbound
    connectInbound: SingboxInbound
    entries: ServerEntryIP[]
  } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<SingboxInbound | null>(null)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {t('singbox.inbounds.description', 'Each row is one sing-box inbound. A single server can host multiple inbounds.')}
        </p>
        <Button size="sm" onClick={() => setDialog({ kind: 'new' })}>
          + {t('singbox.inbounds.new_inbound', 'New inbound')}
        </Button>
      </div>

      {inboundsQ.isLoading && (
        <p className="text-sm text-muted-foreground px-1">{t('common.loading', 'Loading…')}</p>
      )}

      {!inboundsQ.isLoading && (serversQ.data ?? []).map((s) => {
        const inbounds = groups.get(s.id) ?? []
        const host = hostByServer.get(s.id)
        const hostname = s.ssh_host?.Valid ? s.ssh_host.String : ''
        const entries = effectiveServerEntries(s)
        return (
          <div key={s.id} className="rounded-lg border bg-elev overflow-hidden">
            <div className="flex items-center justify-between px-3 py-2 border-b bg-background/40">
              <div className="text-sm font-mono flex flex-wrap items-center gap-y-1">
                <span className="font-medium">{s.name}</span>
                <span className="text-fg-dim ml-2">
                  {hostname || '—'}
                </span>
                {entries.length > 1 && (
                  <span className="ml-2">
                    <Pill kind="neutral">
                      {t('server.entry_ips.count_badge', '{{n}} entries', { n: entries.length })}
                    </Pill>
                  </span>
                )}
                {host && (
                  <span className="text-fg-dim ml-3">
                    <VersionInline serverID={s.id} current={host?.deployed_version ?? null} />
                  </span>
                )}
                {host && (
                  <span className="ml-3">
                    <Pill kind={host.status === 'running' ? 'ok' : 'neutral'}>{host.status}</Pill>
                  </span>
                )}
              </div>
              <Button size="xs" variant="ghost"
                onClick={() => setDialog({ kind: 'new', serverID: s.id })}>
                + {t('singbox.inbounds.add_inbound', 'Add inbound')}
              </Button>
            </div>
            <Table wrapperClassName="border-0 rounded-none bg-transparent">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>{t('singbox.inbounds.tag', 'Tag')}</TableHead>
                  <TableHead>{t('singbox.inbounds.role', 'Role')}</TableHead>
                  <TableHead>{t('singbox.inbounds.protocol', 'Protocol')}</TableHead>
                  <TableHead>{t('singbox.inbounds.port', 'Port')}</TableHead>
                  <TableHead>{t('singbox.inbounds.alias', 'Alias')}</TableHead>
                  <TableHead className="text-right">{t('admin.actions', 'Actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inbounds.length === 0 && (
                  <TableEmpty colSpan={6}>{t('singbox.empty.inbounds', 'No inbounds on this server.')}</TableEmpty>
                )}
                {inbounds.map((i) => {
                  const dep = dependentsByLandingID.get(i.id) ?? 0
                  const isLanding = i.role === 'landing'
                  // Share URL construction:
                  // - landing → URL from the landing's own credentials
                  //   + landing's hostname:port
                  // - proxy-mode relay → URL from the relay's own
                  //   credentials (generated at create-time) + relay's
                  //   hostname:port
                  // - forward-mode relay → URL from the LANDING's
                  //   credentials + relay's hostname:port (the client
                  //   ultimately terminates with the landing — the
                  //   relay is a transparent NAT)
                  let urlSource = i
                  if (i.role === 'relay' && i.relay_mode === 'forward' && i.upstream_inbound_id != null) {
                    const landing = inboundByID.get(i.upstream_inbound_id)
                    if (landing) {
                      // Synthesise a row that has the landing's secrets
                      // but the relay's port. host comes from the
                      // relay's server (the outer loop's `hostname`).
                      urlSource = { ...landing, port: i.port }
                    }
                  }
                  const shareURLs = entries
                    .map((e) => buildSingboxShareURL(urlSource, e.host, e.label))
                    .filter((u): u is string => Boolean(u))
                  const shareText = shareURLs.length > 0 ? shareURLs.join('\n') : null
                  const urlSupported = SINGBOX_URL_PROTOCOLS.has(i.protocol)
                  const canCopyURL = urlSupported && !!shareText
                  const copyTitle = canCopyURL
                    ? shareURLs.length > 1
                      ? t('singbox.inbounds.copy_all_urls_title', 'Copy {{n}} entry URLs', { n: shareURLs.length })
                      : t('singbox.inbounds.copy_url_title', 'Copy share URL')
                    : urlSupported
                    ? t('singbox.inbounds.copy_url_missing_fields', 'cannot build URL — missing fields')
                    : t('singbox.inbounds.copy_url_unsupported', 'client URL not yet supported for this protocol')
                  // TLS protocols that need a cert but have none: show warning.
                  // Forward-mode relays don't terminate the protocol on the
                  // relay — the landing handles TLS — so the cert column is
                  // irrelevant on those rows. Skip the warning there to avoid
                  // a false-positive ⚠ on every forward relay.
                  const needsTLS = (
                    i.protocol.endsWith('-tls') ||
                    i.protocol === 'hysteria2' ||
                    i.protocol === 'tuic-v5' ||
                    i.protocol === 'anytls'
                  )
                  const isForwardRelay = i.role === 'relay' && i.relay_mode === 'forward'
                  const isDirectPortForward = isForwardRelay && i.protocol === 'direct' && !!i.custom_upstream_url
                  const directMeta = (() => {
                    if (!isDirectPortForward || !i.extra_json) return { network: '', allowIPs: [] as string[] }
                    try {
                      const ex = JSON.parse(i.extra_json) as { network?: string; allow_source_ips?: string[] }
                      const network = ex.network === 'tcp' || ex.network === 'udp' ? ex.network : ''
                      const allowIPs = Array.isArray(ex.allow_source_ips)
                        ? ex.allow_source_ips.filter((v): v is string => typeof v === 'string' && v.length > 0)
                        : []
                      return { network, allowIPs }
                    } catch {
                      return { network: '', allowIPs: [] as string[] }
                    }
                  })()
                  const directNetwork = directMeta.network
                  const directAllowIPs = directMeta.allowIPs
                  const directAddrs = isDirectPortForward
                    ? entries.map((e) => `${formatURLHost(e.host)}:${i.port}`).filter(Boolean)
                    : []
                  const missingCert = needsTLS && !isForwardRelay && i.cert_id == null
                  const isActive = activeMap.get(i.tag) === true
                  const wgOwner = i.protocol === 'wireguard' && !isForwardRelay
                    ? i
                    : (isForwardRelay && i.upstream_inbound_id != null && inboundByID.get(i.upstream_inbound_id)?.protocol === 'wireguard'
                        ? inboundByID.get(i.upstream_inbound_id)!
                        : null)

                  return (
                    <TableRow key={i.id}>
                      <TableCell className="font-mono">
                        <span
                          className={`inline-block w-1.5 h-1.5 rounded-full mr-2 align-middle ${
                            isActive ? 'bg-ok' : 'bg-fg-dim/40'
                          }`}
                          title={isActive ? t('singbox.inbounds.active_title', 'active (traffic in last 2 min)') : t('singbox.inbounds.idle_title', 'idle (no recent traffic)')}
                        />
                        {i.tag}
                        {missingCert && (
                          <span
                            className="ml-1.5 text-warn text-2xs"
                            title={t('singbox.inbounds.missing_cert_title', 'TLS protocol but no certificate assigned — assign a cert in the Certificates tab')}
                          >⚠</span>
                        )}
                      </TableCell>
                      <TableCell>
                        {isLanding ? (
                          <Pill kind="neutral">landing</Pill>
                        ) : isDirectPortForward ? (
                          <span className="font-mono inline-flex flex-wrap items-center gap-1">
                            <Pill kind="ok">forward</Pill>
                            <span className="text-fg-dim">→ {i.custom_upstream_url}</span>
                            {directAllowIPs.length > 0 && (
                              <span title={directAllowIPs.join('\n')}>
                                <Pill kind="neutral">
                                  {t('singbox.inbounds.whitelist_badge', 'Whitelist {{n}}', { n: directAllowIPs.length })}
                                </Pill>
                              </span>
                            )}
                          </span>
                        ) : i.custom_upstream_url ? (
                          <span className="font-mono" title={i.custom_upstream_url}>
                            <Pill kind="ok">relay</Pill>
                            <span className="text-fg-dim ml-1">→ custom</span>
                          </span>
                        ) : (
                          <span className="font-mono">
                            <Pill kind="ok">relay</Pill>
                            <span className="text-fg-dim ml-1">→ {i.upstream_tag} @ {i.upstream_server_name}</span>
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="font-mono text-sm">
                        {isDirectPortForward
                          ? `direct (${directNetwork || 'tcp+udp'})`
                          : i.protocol}
                      </TableCell>
                      <TableCell className="font-mono text-sm">{i.port}</TableCell>
                      <TableCell className="font-mono text-sm text-muted-foreground">{i.alias || '—'}</TableCell>
                      <TableCell className="text-right whitespace-nowrap">
                        {wgOwner && (
                          <Button
                            size="xs"
                            variant="outline"
                            className="mr-1"
                            onClick={() => setPeersTarget({ wgInbound: wgOwner, connectInbound: i, entries })}
                          >
                            {t('singbox.wg.peers_button', 'Peers ({{n}})', { n: wgOwner.wg_peer_count ?? 0 })}
                          </Button>
                        )}
                        {isLanding && (
                          <Button size="xs" variant="ghost"
                            onClick={() => setBulkRelayTarget(i)}>
                            + {t('singbox.inbounds.bulk_relay_button', 'Bulk Relay')}
                          </Button>
                        )}
                        {!wgOwner && isDirectPortForward && (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={directAddrs.length === 0}
                            title={t('singbox.inbounds.copy_addr_title', 'Copy relay listen address (host:port)')}
                            onClick={async () => {
                              if (directAddrs.length === 0) return
                              try {
                                await copyText(directAddrs.join('\n'))
                                toast('success', t('singbox.inbounds.copy_addr_copied_toast', 'Forward address copied'))
                              } catch (e) { toast('error', String((e as Error)?.message ?? e)) }
                            }}
                          >
                            {t('singbox.inbounds.copy_addr_button', 'Copy Addr')}
                          </Button>
                        )}
                        {!wgOwner && !isDirectPortForward && (
                          <Button size="xs" variant="ghost"
                            disabled={!canCopyURL}
                            title={copyTitle}
                            onClick={async () => {
                              if (!shareText) return
                              try {
                                await copyText(shareText)
                                toast(
                                  'success',
                                  shareURLs.length > 1
                                    ? t('server.entry_ips.copied_multi_toast', 'Copied {{n}} entry URLs', { n: shareURLs.length })
                                    : t('singbox.inbounds.copy_url_copied_toast', 'Share URL copied'),
                                )
                              } catch (e) { toast('error', String((e as Error)?.message ?? e)) }
                            }}>
                            {t('singbox.inbounds.copy_url_button', 'Copy URL')}
                          </Button>
                        )}
                        <Button size="xs" variant="ghost"
                          onClick={() => setDialog({ kind: 'edit', inbound: i })}>
                          {t('singbox.inbounds.edit_button', 'Edit')}
                        </Button>
                        <Button size="xs" variant="ghost" className="text-destructive"
                          disabled={del.isPending || dep > 0}
                          title={dep > 0 ? t('singbox.inbounds.delete_disabled_title', '{{n}} relay(s) depend on this landing; delete them first', { n: dep }) : undefined}
                          onClick={() => setPendingDelete(i)}>
                          {t('admin.delete', 'Delete')}
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )
      })}

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(open) => { if (!open) setPendingDelete(null) }}
        title={t('singbox.delete_inbound')}
        description={t('singbox.delete_inbound_confirm', { name: pendingDelete?.alias || (pendingDelete?.tag ?? '') })}
        onConfirm={() => { if (pendingDelete) del.mutate(pendingDelete.id) }}
      />

      {dialog?.kind === 'new' && (
        <InboundDialog
          serverID={dialog.serverID ?? (serversQ.data?.[0]?.id ?? 0)}
          serverHost={(() => {
            const s = serversQ.data?.find((v) => v.id === (dialog.serverID ?? serversQ.data?.[0]?.id))
            return s?.ssh_host?.Valid ? s.ssh_host.String : undefined
          })()}
          open
          onClose={() => setDialog(null)}
          onSaved={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'edit' && (
        <InboundDialog
          serverID={dialog.inbound.server_id}
          serverHost={(() => {
            const s = serversQ.data?.find((v) => v.id === dialog.inbound.server_id)
            return s?.ssh_host?.Valid ? s.ssh_host.String : undefined
          })()}
          initial={dialog.inbound}
          open
          onClose={() => setDialog(null)}
          onSaved={() => setDialog(null)}
        />
      )}
      {bulkRelayTarget && (
        <BulkRelayDialog
          open
          onOpenChange={(v) => { if (!v) setBulkRelayTarget(null) }}
          landingInbound={bulkRelayTarget}
          allInbounds={inboundsQ.data ?? []}
        />
      )}
      {peersTarget && (
        <WGPeersDialog
          open
          onClose={() => setPeersTarget(null)}
          wgInbound={peersTarget.wgInbound}
          connectInbound={peersTarget.connectInbound}
          entries={peersTarget.entries}
        />
      )}
    </div>
  )
}

function VersionInline({ serverID, current }: { serverID: number; current: string | null }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const toast = useUI((s) => s.toast)
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(current ?? '')
  const apply = useMutation({
    mutationFn: () => patchSingboxServerVersion(serverID, value),
    onSuccess: () => {
      toast('success', t('singbox.deploy.upgrading_toast', 'Upgrading to v{{version}}', { version: value }))
      qc.invalidateQueries({ queryKey: ['plugin-hosts', 'singbox'] })
      setEditing(false)
    },
    onError: (e: any) => toast('error', String(e?.message ?? e)),
  })
  if (!editing) {
    return (
      <span className="text-fg-dim">
        sing-box v{current ?? '—'}{' '}
        <button className="text-fg-dim underline" onClick={() => setEditing(true)}>{t('singbox.deploy.change', 'change')}</button>
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1">
      <Input value={value} onChange={(e) => setValue(e.target.value)}
        className="h-7 w-20 font-mono text-2xs" />
      <Button size="xs" className="text-2xs" disabled={apply.isPending}
        onClick={() => apply.mutate()}>{t('singbox.deploy.apply', 'Apply')}</Button>
      <button className="text-fg-dim text-2xs" onClick={() => setEditing(false)}>{t('singbox.deploy.cancel', 'cancel')}</button>
    </span>
  )
}
