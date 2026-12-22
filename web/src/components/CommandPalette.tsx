import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  Search,
  Terminal,
  Server as ServerIcon,
  LayoutDashboard,
  Plus,
  PlayCircle,
  FolderTree,
  Puzzle,
  Settings as SettingsIcon,
  Globe,
  ScrollText,
} from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { CountryFlag } from '@/components/CountryFlag'
import { openConsole } from '@/api/console'
import { useConsoleTabs } from '@/store/consoleTabs'
import { useUI } from '@/store/ui'
import type { ServerWithLatest } from '@/api/servers'
import type { PluginEntry } from '@/api/plugins'
import { cn } from '@/lib/utils'

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  servers: ServerWithLatest[]
  plugins: PluginEntry[]
}

type CmdItem = {
  id: string
  group: 'host' | 'plugin' | 'nav'
  label: string
  sub?: string
  online?: boolean
  country?: string
  serverId?: number
  icon?: React.ComponentType<{ className?: string }>
  onSelect: () => void
}

export function CommandPalette({ open, onOpenChange, servers, plugins }: CommandPaletteProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const toast = useUI((s) => s.toast)
  const openTab = useConsoleTabs((s) => s.open)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)

  // Global Cmd+K / Ctrl+K listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onOpenChange])

  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIdx(0)
    }
  }, [open])

  const launchSSH = async (srv: ServerWithLatest) => {
    onOpenChange(false)
    try {
      const { sid, session_id } = await openConsole(srv.id, {
        rows: 24,
        cols: 80,
        term: 'xterm-256color',
      })
      openTab({ id: sid, sid, sessionId: session_id, title: srv.name, kind: 'console' })
    } catch (err: any) {
      toast('error', err?.message ?? t('common.error'))
    }
  }

  const items = useMemo<CmdItem[]>(() => {
    const q = query.trim().toLowerCase()
    const hostItems: CmdItem[] = []
    const pluginItems: CmdItem[] = []
    const navItems: CmdItem[] = []

    for (const s of servers) {
      const host = s.ssh_host?.String ?? ''
      if (q && !s.name.toLowerCase().includes(q) && !host.toLowerCase().includes(q)) continue
      const online =
        s.connected ??
        (s.agent_last_seen?.Valid
          ? Date.now() - new Date(s.agent_last_seen.Time).getTime() <= 90_000
          : false)
      hostItems.push({
        id: `host-${s.id}`,
        group: 'host',
        label: s.name,
        sub: host || undefined,
        online,
        country: s.country_code?.String,
        serverId: s.id,
        onSelect: () => {
          onOpenChange(false)
          navigate(`/admin/servers/${s.id}`)
        },
      })
    }

    for (const p of plugins.filter((pl) => pl.enabled)) {
      if (q && !p.meta.name.toLowerCase().includes(q) && !p.id.toLowerCase().includes(q)) continue
      pluginItems.push({
        id: `plugin-${p.id}`,
        group: 'plugin',
        label: p.meta.name,
        sub: p.meta.category,
        icon: Puzzle,
        onSelect: () => {
          onOpenChange(false)
          navigate(`/admin/plugins/${p.id}`)
        },
      })
    }

    const navs: { id: string; label: string; to: string; icon: React.ComponentType<{ className?: string }>; external?: boolean }[] = [
      { id: 'nav-dash', label: t('nav.overview', 'Overview'), to: '/admin/dashboard', icon: LayoutDashboard },
      { id: 'nav-hosts', label: t('nav.hosts', 'Hosts'), to: '/admin/servers', icon: ServerIcon },
      { id: 'nav-new', label: t('admin.add_server', 'Add server'), to: '/admin/servers/new', icon: Plus },
      { id: 'nav-batch', label: t('nav.batch', 'Batch'), to: '/admin/scripts', icon: PlayCircle },
      { id: 'nav-files', label: t('nav.files', 'Files'), to: '/admin/files', icon: FolderTree },
      { id: 'nav-plugins', label: t('nav.plugins', 'Plugins'), to: '/admin/plugins', icon: Puzzle },
      { id: 'nav-audit', label: t('audit.title', 'Audit log'), to: '/admin/audit', icon: ScrollText },
      { id: 'nav-settings', label: t('admin.settings', 'Settings'), to: '/admin/settings', icon: SettingsIcon },
      { id: 'nav-wall', label: t('nav.public_wall', 'Public wall'), to: '/', icon: Globe, external: true },
    ]
    for (const n of navs) {
      if (q && !n.label.toLowerCase().includes(q) && !n.to.toLowerCase().includes(q)) continue
      navItems.push({
        id: n.id,
        group: 'nav',
        label: n.label,
        sub: n.to,
        icon: n.icon,
        onSelect: () => {
          onOpenChange(false)
          if (n.external) window.open(n.to, '_blank', 'noopener,noreferrer')
          else navigate(n.to)
        },
      })
    }

    // Reserve slots per group when browsing so large fleets never crowd out
    // plugins and navigation shortcuts.
    if (!q) {
      return [...hostItems.slice(0, 6), ...pluginItems.slice(0, 4), ...navItems.slice(0, 6)]
    }
    return [...hostItems.slice(0, 8), ...pluginItems.slice(0, 4), ...navItems.slice(0, 6)].slice(0, 16)
  }, [query, servers, plugins, navigate, onOpenChange, t])

  const clampedIdx = Math.min(activeIdx, Math.max(0, items.length - 1))

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0))
    } else if (e.key === 'Enter' && items[clampedIdx]) {
      e.preventDefault()
      items[clampedIdx].onSelect()
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-0 gap-0 max-w-lg overflow-hidden">
        <DialogTitle className="sr-only">{t('cmdk.title', 'Command palette')}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('cmdk.placeholder', 'Search hosts, plugins, or pages…')}
        </DialogDescription>
        <div className="flex items-center gap-2.5 pl-3.5 pr-11 py-2.5 border-b">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIdx(0)
            }}
            onKeyDown={handleKeyDown}
            placeholder={t('cmdk.placeholder', 'Search hosts, plugins, or pages…')}
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd className="hidden sm:inline-flex items-center rounded border bg-sunken px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {t('common.no_results', 'No results')}
            </div>
          ) : (
            items.map((item, idx) => {
              const active = idx === clampedIdx
              const Icon = item.icon
              const srv = item.serverId != null ? servers.find((s) => s.id === item.serverId) : undefined
              return (
                <div
                  key={item.id}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={item.onSelect}
                  className={cn(
                    'flex items-center gap-2.5 px-2.5 py-2 rounded-md text-sm cursor-pointer transition-colors',
                    active ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-sunken',
                  )}
                >
                  {item.group === 'host' ? (
                    <>
                      <span
                        className={cn(
                          'h-2 w-2 rounded-full shrink-0',
                          item.online ? 'bg-ok' : 'bg-fg-dim',
                        )}
                      />
                      {item.country && <CountryFlag code={item.country} />}
                    </>
                  ) : (
                    Icon && <Icon className="h-3.5 w-3.5 shrink-0 opacity-75" />
                  )}
                  <span className="font-mono text-xs font-medium truncate">{item.label}</span>
                  {item.sub && (
                    <span className="font-mono text-2xs text-muted-foreground truncate">
                      {item.sub}
                    </span>
                  )}
                  <div className="ml-auto flex items-center gap-1.5 shrink-0">
                    {srv && item.online && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          void launchSSH(srv)
                        }}
                        title={t('console.open', 'Open WebSSH')}
                        className="inline-flex items-center gap-1 rounded border bg-elev px-1.5 py-0.5 font-mono text-2xs text-foreground hover:border-primary transition-colors"
                      >
                        <Terminal className="h-3 w-3 text-primary" />
                        SSH
                      </button>
                    )}
                    <span className="font-mono text-2xs uppercase text-fg-dim">
                      {item.group}
                    </span>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
