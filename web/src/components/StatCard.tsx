import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

type Tone = 'ok' | 'warn' | 'err'

type Props = {
  label: string
  value: string | number
  sub?: string
  tone?: Tone
  icon?: LucideIcon
  variant?: 'kpi' | 'compact'
}

const toneClass: Record<Tone, string> = { ok: 'text-ok', warn: 'text-warn', err: 'text-err' }

/**
 * StatCard — unified stat tile. `kpi` = big number with eyebrow label;
 * `compact` = icon + value row.
 */
export function StatCard({ label, value, sub, tone, icon: Icon, variant = 'kpi' }: Props) {
  if (variant === 'compact') {
    return (
      <div className="shep-card rounded-lg p-3.5 flex items-center gap-3 transition-colors hover:border-strong">
        {Icon && (
          <span
            className={cn(
              'grid place-items-center h-9 w-9 rounded-lg bg-sunken border border-border/60 shrink-0',
              tone ? toneClass[tone] : 'text-muted-foreground',
            )}
          >
            <Icon className="h-4 w-4" />
          </span>
        )}
        <div className="min-w-0">
          <div className="text-fg-dim text-2xs uppercase tracking-[0.06em]">{label}</div>
          <div className={cn('font-mono font-semibold tabular-nums truncate text-lg leading-tight mt-0.5', tone && toneClass[tone])}>
            {value}
          </div>
          {sub && <div className="font-mono text-muted-foreground truncate text-2xs mt-0.5">{sub}</div>}
        </div>
      </div>
    )
  }
  return (
    <div className="shep-card rounded-lg px-4 py-3.5 transition-colors hover:border-strong">
      <div className="flex items-center justify-between gap-2">
        <div className="text-2xs uppercase tracking-[0.06em] text-muted-foreground whitespace-nowrap">
          {label}
        </div>
        {Icon && (
          <Icon className={cn('h-3.5 w-3.5 shrink-0', tone ? toneClass[tone] : 'text-fg-dim')} />
        )}
      </div>
      <div
        className={cn(
          'font-mono font-semibold text-display mt-2 tabular-nums leading-none tracking-tight',
          tone ? toneClass[tone] : 'text-foreground',
        )}
      >
        {value}
      </div>
      {sub && <div className="font-mono text-2xs text-muted-foreground mt-2">{sub}</div>}
    </div>
  )
}
