import type { PublicCard } from '@/api/public'
import { useWallLiveStore } from '@/api/wallLive'
import { bps } from '@/lib/bytes'
import { flagEmoji } from '@/lib/country'

// Lightweight pure-SVG dotted globe telemetry visual inspired by DStatus.
// Displays active geographic highlights and top live-throughput nodes without
// pulling in WebGL/Three.js into the initial bundle.
export function DottedGlobe({ servers }: { servers: PublicCard[] }) {
  const live = useWallLiveStore((s) => s.live)

  const topNodes = servers
    .filter((s) => s.online)
    .map((s) => {
      const rx = live[s.id]?.rx_bps ?? s.latest?.net_rx_bps ?? 0
      const tx = live[s.id]?.tx_bps ?? s.latest?.net_tx_bps ?? 0
      return { server: s, rx, tx, total: rx + tx }
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, 3)

  const tagPositions = [
    'top-3 left-3',
    'top-7 right-3',
    'bottom-3 right-4',
  ]

  return (
    <div className="shep-card rounded-lg relative overflow-hidden min-h-[154px] flex items-center justify-center p-2">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 52% 48%, hsl(var(--glow-primary) / 0.16), transparent 64%)',
        }}
      />
      <svg
        viewBox="0 0 240 154"
        className="w-full h-[146px] text-foreground relative z-[1]"
        aria-hidden
      >
        <defs>
          <radialGradient id="shepGlobeFill" cx="46%" cy="42%" r="52%">
            <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity="0.22" />
            <stop offset="100%" stopColor="hsl(var(--background))" stopOpacity="0.04" />
          </radialGradient>
          <pattern id="shepGlobeDots" width="7" height="7" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1.05" fill="currentColor" opacity="0.24" />
          </pattern>
        </defs>
        <circle
          cx="120"
          cy="77"
          r="64"
          fill="url(#shepGlobeFill)"
          stroke="hsl(var(--border-strong))"
          strokeWidth="1"
        />
        <circle cx="120" cy="77" r="62" fill="url(#shepGlobeDots)" />
        <ellipse
          cx="120"
          cy="77"
          rx="62"
          ry="23"
          fill="none"
          stroke="hsl(var(--border))"
          strokeDasharray="2 3"
        />
        <ellipse
          cx="120"
          cy="77"
          rx="26"
          ry="62"
          fill="none"
          stroke="hsl(var(--border))"
          strokeDasharray="2 3"
        />
        <path
          d="M 84 57 Q 122 26 162 61"
          fill="none"
          stroke="hsl(var(--primary))"
          strokeWidth="1.4"
          strokeDasharray="3 2"
        />
        <path
          d="M 162 61 Q 164 85 150 105"
          fill="none"
          stroke="hsl(var(--ok))"
          strokeWidth="1.4"
        />
        <path
          d="M 84 57 Q 110 73 150 105"
          fill="none"
          stroke="hsl(var(--metric-mem))"
          strokeWidth="1.1"
          opacity="0.75"
        />
        <circle cx="84" cy="57" r="3.6" fill="hsl(var(--warn))" />
        <circle cx="162" cy="61" r="4.2" fill="hsl(var(--ok))" />
        <circle cx="150" cy="105" r="3.6" fill="hsl(var(--primary))" />
      </svg>

      {topNodes.map((item, idx) => {
        const flag = flagEmoji(item.server.country_code)
        return (
          <div
            key={item.server.id}
            className={`absolute ${tagPositions[idx]} z-[2] rounded-md border border-strong/80 bg-elev/90 backdrop-blur px-2 py-0.5 font-mono text-2xs shadow-sm max-w-[155px] truncate`}
          >
            <span className="mr-1">{flag || '●'}</span>
            <span className="text-metric-rx">↓{bps(item.rx)}</span>
            <span className="text-fg-dim mx-1">/</span>
            <span className="text-metric-tx">↑{bps(item.tx)}</span>
          </div>
        )
      })}
    </div>
  )
}
