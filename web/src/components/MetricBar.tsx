import { cn } from '@/lib/utils'

export type MetricChannel = 'cpu' | 'mem' | 'disk' | 'traffic'

const channelFill: Record<MetricChannel, string> = {
  cpu: 'bg-metric-cpu',
  mem: 'bg-metric-mem',
  disk: 'bg-metric-disk',
  traffic: 'bg-metric-traffic',
}

// MetricBar: thin labeled usage bar with DStatus-style channel colours
// (CPU blue, Memory violet, Disk emerald, Traffic cyan) and 80%/92% thresholds.
export function MetricBar({
  label,
  value,
  channel,
}: {
  label: string
  value: number
  channel?: MetricChannel
}) {
  const tone = value >= 92 ? 'err' : value >= 80 ? 'warn' : 'ok'
  const fillClass =
    tone === 'err'
      ? 'bg-err'
      : tone === 'warn'
        ? 'bg-warn'
        : channel
          ? channelFill[channel]
          : 'bg-primary'

  return (
    <div className="flex items-center gap-2">
      {label && <span className="font-mono text-fg-dim text-2xs w-[30px] shrink-0">{label}</span>}
      <div className="flex-1 h-1.5 rounded-full bg-sunken overflow-hidden">
        <div
          className={cn('h-full rounded-full transition-[width] duration-300', fillClass)}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
      <span
        className={cn(
          'font-mono tabular-nums text-2xs w-[36px] text-right',
          tone === 'warn' && 'text-warn font-medium',
          tone === 'err' && 'text-err font-medium',
        )}
      >
        {value.toFixed(0)}%
      </span>
    </div>
  )
}
