import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useConsoleTabs } from '@/store/consoleTabs'
import { cn } from '@/lib/utils'
import { XtermPane } from './XtermPane'

export function ConsoleDock() {
  const { tabs, active, focus, close } = useConsoleTabs()
  const [collapsed, setCollapsed] = useState(false)
  const prevCountRef = useRef(tabs.length)

  useEffect(() => {
    if (tabs.length > prevCountRef.current) {
      setCollapsed(false)
    }
    prevCountRef.current = tabs.length
  }, [tabs.length])

  if (tabs.length === 0) return null

  return (
    <div
      className={cn(
        'fixed bottom-0 left-0 right-0 z-50 flex flex-col',
        'border-t border-console-border',
        'bg-console text-console-fg',
        'font-mono',
        'transition-[height] duration-150',
        'pb-[env(safe-area-inset-bottom)]',
        collapsed ? 'h-9' : 'h-64 sm:h-80',
      )}
    >
      {/* Tab bar */}
      <div
        className={cn(
          'flex items-center gap-1.5 px-3 py-1 overflow-x-auto shrink-0',
          'bg-console-elev/70',
          !collapsed && 'border-b border-console-border',
        )}
      >
        <span className="text-2xs uppercase tracking-[0.08em] text-console-muted/80 mr-1.5 hidden sm:inline shrink-0">
          Console
        </span>
        {/* Tabs */}
        <div className="flex gap-1 flex-1 min-w-0 overflow-x-auto">
          {tabs.map((t) => (
            <div
              key={t.id}
              className={cn(
                'group flex items-center gap-1 pl-2.5 pr-1 py-1 text-2xs rounded-md shrink-0 max-w-[13rem]',
                'border transition-colors',
                t.id === active
                  ? 'bg-accent/35 border-primary/40 text-console-fg font-medium'
                  : 'bg-console/50 border-transparent text-console-muted hover:bg-console-elev hover:text-console-fg',
                t.status === 'exited' && 'opacity-60',
              )}
            >
              <button
                type="button"
                onClick={() => {
                  focus(t.id)
                  setCollapsed(false)
                }}
                className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
              >
                {/* Status dot */}
                <span
                  className={cn(
                    'inline-block h-1.5 w-1.5 rounded-full shrink-0',
                    t.status === 'open' ? 'bg-ok' : 'bg-console-muted',
                  )}
                />
                <span className="truncate">
                  {t.title}
                  {t.status === 'exited' ? ` (exit ${t.exitCode})` : ''}
                </span>
              </button>
              <button
                type="button"
                aria-label="close tab"
                className={cn(
                  'ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded shrink-0',
                  'opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 hover:bg-console-fg/10',
                  'transition-opacity',
                )}
                onClick={() => close(t.id)}
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Controls */}
        <div className="flex items-center gap-1 ml-auto shrink-0">
          <button
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-console-elev text-console-muted hover:text-console-fg transition-colors"
            aria-label={collapsed ? 'expand console' : 'collapse console'}
          >
            {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Terminal panes — stay mounted when collapsed so active SSH sessions survive */}
      <div className={cn('flex-1 relative overflow-hidden', collapsed && 'hidden')}>
        {tabs.map((t) => (
          <div key={t.id} className={cn('absolute inset-0', t.id === active ? '' : 'hidden')}>
            <XtermPane tabId={t.id} sid={t.sid} />
          </div>
        ))}
      </div>
    </div>
  )
}
