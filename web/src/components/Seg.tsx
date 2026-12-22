import { cn } from '@/lib/utils'

interface SegOption<T extends string> {
  value: T
  label: string
  icon?: React.ComponentType<{ className?: string }>
}

interface SegProps<T extends string> {
  value: T
  onChange: (v: T) => void
  options: SegOption<T>[]
  size?: 'sm' | 'default'
  className?: string
}

/**
 * Seg — segmented toggle control.
 * Pill-style segment selector used for view toggles and small option groups.
 * Mirrors the design's <Seg> primitive.
 */
export function Seg<T extends string>({ value, onChange, options, size = 'default', className }: SegProps<T>) {
  const h = size === 'sm' ? 'h-7' : 'h-8'
  return (
    <div
      role="group"
      className={cn(
        'inline-flex items-center border rounded-lg bg-sunken p-0.5 gap-0.5',
        h,
        className,
      )}
    >
      {options.map((o) => {
        const active = value === o.value
        return (
          <button
            key={o.value}
            type="button"
            title={o.label}
            aria-label={o.label}
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={cn(
              'h-full px-2.5 font-mono text-xs inline-flex items-center gap-1.5 rounded-md transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'bg-elev text-foreground shadow-sm font-medium'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {o.icon && <o.icon className="h-3.5 w-3.5 shrink-0" />}
            <span className={cn(o.icon && 'hidden sm:inline')}>{o.label}</span>
          </button>
        )
      })}
    </div>
  )
}
