import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, FileText, Plus, RotateCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Pill } from '@/components/Pill'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useUI } from '@/store/ui'
import { copyText } from '@/lib/clipboard'
import { formatURLHost } from '@/lib/entryIPs'
import type { ServerEntryIP } from '@/api/servers'
import {
  listSingboxWGPeers,
  createSingboxWGPeer,
  patchSingboxWGPeer,
  deleteSingboxWGPeer,
  type SingboxInbound,
  type SingboxWGPeer,
} from '@/api/plugins'
import { listSubgenWGPeerUsage } from '@/api/subgen'

interface Props {
  open: boolean
  onClose: () => void
  /** The WireGuard endpoint row that owns the peers and server_public_key. */
  wgInbound: SingboxInbound
  /** Effective display/connect target (the WG endpoint itself, or a forward relay). */
  connectInbound: SingboxInbound
  /** Effective server entries (dual-line / multi-entry IPs) of connectInbound's server. */
  entries: ServerEntryIP[]
}

interface WGExtraMeta {
  server_public_key?: string
  address?: string
  mtu?: number
}

function parseWGExtra(raw?: string | null): WGExtraMeta {
  if (!raw) return {}
  try {
    return JSON.parse(raw) as WGExtraMeta
  } catch {
    return {}
  }
}

export function buildWGShareURL(
  peer: SingboxWGPeer,
  serverPublicKey: string,
  mtu: number,
  host: string,
  port: number,
  nodeLabel: string,
): string | null {
  if (!host || !port || !serverPublicKey || !peer.client_private_key) return null
  const urlHost = formatURLHost(host)
  const q = new URLSearchParams({
    publicKey: serverPublicKey,
    privateKey: peer.client_private_key,
    ip: peer.client_ip,
    mtu: String(mtu || 1420),
    udp: '1',
  })
  if (peer.preshared_key) q.set('presharedKey', peer.preshared_key)
  if (peer.reserved) q.set('reserved', peer.reserved)
  return `wg://${urlHost}:${port}?${q.toString()}#${encodeURIComponent(nodeLabel)}`
}

export function buildWGConf(
  peer: SingboxWGPeer,
  serverPublicKey: string,
  mtu: number,
  entries: ServerEntryIP[],
  port: number,
): string | null {
  if (entries.length === 0 || !port || !serverPublicKey || !peer.client_private_key) return null
  const primary = entries[0]
  const lines = [
    '[Interface]',
    `PrivateKey = ${peer.client_private_key}`,
    `Address = ${peer.client_ip}`,
    'DNS = 1.1.1.1, 8.8.8.8',
    `MTU = ${mtu || 1420}`,
    '',
    '[Peer]',
    `PublicKey = ${serverPublicKey}`,
  ]
  if (peer.preshared_key) {
    lines.push(`PresharedKey = ${peer.preshared_key}`)
  }
  lines.push('AllowedIPs = 0.0.0.0/0, ::/0')
  lines.push(`Endpoint = ${formatURLHost(primary.host)}:${port}`)
  for (let i = 1; i < entries.length; i++) {
    const e = entries[i]
    const comment = e.label ? ` (${e.label})` : ''
    lines.push(`# Endpoint = ${formatURLHost(e.host)}:${port}${comment}`)
  }
  lines.push('PersistentKeepalive = 25')
  return lines.join('\n')
}

export default function WGPeersDialog({ open, onClose, wgInbound, connectInbound, entries }: Props) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const toast = useUI((s) => s.toast)

  const meta = useMemo(() => parseWGExtra(wgInbound.extra_json), [wgInbound.extra_json])
  const serverPub = meta.server_public_key ?? ''
  const mtu = meta.mtu ?? 1420

  const peersQ = useQuery({
    queryKey: ['singbox', 'wg-peers', wgInbound.id],
    queryFn: () => listSingboxWGPeers(wgInbound.id),
    enabled: open,
  })

  const usageQ = useQuery({
    queryKey: ['subgen-wg-peer-usage'],
    queryFn: () => listSubgenWGPeerUsage().catch(() => []),
    enabled: open,
  })

  const subsByPeerID = useMemo(() => {
    const m = new Map<number, string[]>()
    for (const u of usageQ.data ?? []) {
      const list = m.get(u.peer_id) ?? []
      if (!list.includes(u.subscription_name)) list.push(u.subscription_name)
      m.set(u.peer_id, list)
    }
    return m
  }, [usageQ.data])

  const [name, setName] = useState('')
  const [clientIP, setClientIP] = useState('')
  const [reserved, setReserved] = useState('')
  const [generatePSK, setGeneratePSK] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<SingboxWGPeer | null>(null)

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['singbox', 'wg-peers', wgInbound.id] })
    qc.invalidateQueries({ queryKey: ['singbox', 'wg-peers-all'] })
    qc.invalidateQueries({ queryKey: ['singbox', 'inbounds'] })
  }

  const create = useMutation({
    mutationFn: () =>
      createSingboxWGPeer(wgInbound.id, {
        name: name.trim(),
        client_ip: clientIP.trim() || undefined,
        reserved: reserved.trim() || undefined,
        generate_psk: generatePSK,
      }),
    onSuccess: () => {
      setName('')
      setClientIP('')
      setReserved('')
      setGeneratePSK(false)
      invalidate()
      toast('success', t('singbox.wg.peer_created_toast', 'WireGuard peer added'))
    },
    onError: (e: unknown) => toast('error', String((e as Error)?.message ?? e)),
  })

  const rotate = useMutation({
    mutationFn: (peerID: number) =>
      patchSingboxWGPeer(wgInbound.id, peerID, { rotate_keys: true }),
    onSuccess: () => {
      invalidate()
      toast('success', t('singbox.wg.peer_rotated_toast', 'Peer keys rotated'))
    },
    onError: (e: unknown) => toast('error', String((e as Error)?.message ?? e)),
  })

  const remove = useMutation({
    mutationFn: (peerID: number) => deleteSingboxWGPeer(wgInbound.id, peerID),
    onSuccess: () => {
      setPendingDelete(null)
      invalidate()
      toast('success', t('singbox.wg.peer_deleted_toast', 'WireGuard peer removed'))
    },
    onError: (e: unknown) => toast('error', String((e as Error)?.message ?? e)),
  })

  const copyPeerURLs = async (peer: SingboxWGPeer) => {
    const baseName = `${connectInbound.alias || `${connectInbound.server_name}/${connectInbound.tag}`} (${peer.name})`
    const urls = entries
      .map((e) =>
        buildWGShareURL(
          peer,
          serverPub,
          mtu,
          e.host,
          connectInbound.port,
          e.label ? `${baseName} - ${e.label}` : baseName,
        ),
      )
      .filter((u): u is string => Boolean(u))
    if (urls.length === 0) {
      toast('error', t('singbox.inbounds.copy_url_missing_fields', 'cannot build URL — missing fields'))
      return
    }
    try {
      await copyText(urls.join('\n'))
      toast(
        'success',
        urls.length > 1
          ? t('server.entry_ips.copied_multi_toast', 'Copied {{n}} entry URLs', { n: urls.length })
          : t('singbox.wg.copied_url_toast', 'WireGuard URL copied'),
      )
    } catch (e) {
      toast('error', String((e as Error)?.message ?? e))
    }
  }

  const copyPeerConf = async (peer: SingboxWGPeer) => {
    const conf = buildWGConf(peer, serverPub, mtu, entries, connectInbound.port)
    if (!conf) {
      toast('error', t('singbox.inbounds.copy_url_missing_fields', 'cannot build URL — missing fields'))
      return
    }
    try {
      await copyText(conf)
      toast('success', t('singbox.wg.copied_conf_toast', 'WireGuard .conf copied'))
    } catch (e) {
      toast('error', String((e as Error)?.message ?? e))
    }
  }

  const peers = peersQ.data ?? []
  const isViaForward = connectInbound.id !== wgInbound.id
  const deleteSubs = pendingDelete ? (subsByPeerID.get(pendingDelete.id) ?? []) : []

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
        <DialogContent className="max-w-2xl max-h-[82vh] flex flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle className="font-mono text-sm">
              {t('singbox.wg.peers_title', 'WireGuard Peers — {{tag}}', { tag: wgInbound.tag })}
            </DialogTitle>
          </DialogHeader>

          <div className="shrink-0 rounded-md border bg-sunken/40 px-3 py-2 text-2xs font-mono space-y-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>{t('singbox.wg.endpoint_addr', 'Subnet')}: <strong>{meta.address || '10.67.0.1/24'}</strong></span>
              <span>MTU: <strong>{mtu}</strong></span>
              <span>{t('singbox.inbounds.port', 'Port')}: <strong>{connectInbound.port}</strong></span>
              {entries.length > 1 && (
                <Pill kind="neutral">{t('server.entry_ips.count_badge', '{{n}} entries', { n: entries.length })}</Pill>
              )}
            </div>
            {serverPub && (
              <div className="text-muted-foreground truncate" title={serverPub}>
                {t('singbox.wg.server_pubkey', 'Server PublicKey')}: {serverPub}
              </div>
            )}
            {isViaForward && (
              <div className="text-muted-foreground">
                {t('singbox.wg.via_forward_hint', 'Links copied here connect via forward relay {{relay}} (:{{port}}).', {
                  relay: connectInbound.server_name,
                  port: connectInbound.port,
                })}
              </div>
            )}
          </div>

          {/* Add peer form */}
          <div className="shrink-0 rounded-md border p-3 space-y-2.5 bg-background">
            <div className="text-xs font-medium">{t('singbox.wg.add_peer', 'Add peer')}</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <Label className="text-2xs text-muted-foreground" htmlFor="wg-peer-name">
                  {t('singbox.wg.peer_name', 'Device / Peer name')}
                </Label>
                <Input
                  id="wg-peer-name"
                  className="h-8 text-xs font-mono mt-0.5"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="iPhone / MacBook"
                />
              </div>
              <div>
                <Label className="text-2xs text-muted-foreground" htmlFor="wg-peer-ip">
                  {t('singbox.wg.peer_ip', 'Tunnel IP (optional)')}
                </Label>
                <Input
                  id="wg-peer-ip"
                  className="h-8 text-xs font-mono mt-0.5"
                  value={clientIP}
                  onChange={(e) => setClientIP(e.target.value)}
                  placeholder={t('singbox.wg.peer_ip_placeholder', 'Auto next IP')}
                />
              </div>
              <div>
                <Label className="text-2xs text-muted-foreground" htmlFor="wg-peer-res">
                  {t('singbox.wg.peer_reserved', 'Reserved (optional)')}
                </Label>
                <Input
                  id="wg-peer-res"
                  className="h-8 text-xs font-mono mt-0.5"
                  value={reserved}
                  onChange={(e) => setReserved(e.target.value)}
                  placeholder="0,0,0"
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={generatePSK}
                  onChange={(e) => setGeneratePSK(e.target.checked)}
                />
                <span>{t('singbox.wg.generate_psk', 'Generate preshared key (PSK)')}</span>
              </label>
              <Button
                size="xs"
                disabled={create.isPending}
                onClick={() => create.mutate()}
              >
                <Plus className="h-3.5 w-3.5 mr-1" />
                {t('singbox.wg.add_peer_btn', 'Add Peer')}
              </Button>
            </div>
          </div>

          {/* Peer list */}
          <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
            {peersQ.isLoading && (
              <div className="py-4 text-xs text-muted-foreground">{t('common.loading', 'Loading…')}</div>
            )}
            {!peersQ.isLoading && peers.length === 0 && (
              <div className="py-6 text-center text-xs text-muted-foreground">
                {t('singbox.wg.no_peers', 'No peers yet. Add a peer above so clients can connect without colliding.')}
              </div>
            )}
            {peers.map((peer) => {
              const boundSubs = subsByPeerID.get(peer.id) ?? []
              return (
                <div key={peer.id} className="rounded-md border bg-elev px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-medium">{peer.name}</span>
                      <span className="font-mono text-xs text-muted-foreground">{peer.client_ip}</span>
                      {peer.preshared_key && <Pill kind="neutral">PSK</Pill>}
                      {peer.reserved && <Pill kind="neutral">res:{peer.reserved}</Pill>}
                      {boundSubs.length > 0 && (
                        <Pill kind={boundSubs.length > 1 ? 'warn' : 'ok'}>
                          {t('singbox.wg.used_by', 'Used by: {{subs}}', { subs: boundSubs.join(', ') })}
                        </Pill>
                      )}
                    </div>
                    <div className="font-mono text-2xs text-fg-dim truncate" title={peer.client_public_key}>
                      pub: {peer.client_public_key}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="xs"
                      variant="outline"
                      title={t('singbox.wg.copy_url_title', 'Copy wg:// share URL')}
                      onClick={() => copyPeerURLs(peer)}
                    >
                      <Copy className="h-3 w-3 mr-1" />
                      wg://
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      title={t('singbox.wg.copy_conf_title', 'Copy WireGuard .conf')}
                      onClick={() => copyPeerConf(peer)}
                    >
                      <FileText className="h-3 w-3 mr-1" />
                      .conf
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={rotate.isPending}
                      title={t('singbox.wg.rotate_keys_title', 'Rotate client keypair')}
                      onClick={() => rotate.mutate(peer.id)}
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="text-destructive"
                      disabled={remove.isPending}
                      title={t('admin.delete', 'Delete')}
                      onClick={() => setPendingDelete(peer)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>

          <DialogFooter className="shrink-0">
            <Button variant="outline" size="sm" onClick={onClose}>{t('common.close', 'Close')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(o) => { if (!o) setPendingDelete(null) }}
        title={t('singbox.wg.delete_peer_title', 'Delete WireGuard peer')}
        description={
          deleteSubs.length > 0
            ? t('singbox.wg.delete_peer_in_use', 'Delete peer "{{name}}"? It is currently bound to subscription(s): {{subs}}.', {
                name: pendingDelete?.name ?? '',
                subs: deleteSubs.join(', '),
              })
            : t('singbox.wg.delete_peer_confirm', 'Delete peer "{{name}}" ({{ip}})? The server config will reload automatically.', {
                name: pendingDelete?.name ?? '',
                ip: pendingDelete?.client_ip ?? '',
              })
        }
        onConfirm={() => { if (pendingDelete) remove.mutate(pendingDelete.id) }}
      />
    </>
  )
}
