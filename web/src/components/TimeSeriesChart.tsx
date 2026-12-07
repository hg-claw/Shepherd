import { useId, useLayoutEffect, useRef, useState, useMemo } from 'react'

type Series = { name: string; values: { ts: string; v: number }[]; color?: string }

type Props = {
  height?: number
  series: Series[]
  yMin?: number
  yMax?: number
  yFormat?: (v: number) => string
  tooltipFormat?: (v: number) => string
  fillArea?: boolean
}

const DEFAULT_PALETTE = [
  'hsl(var(--chart-1))',
  'hsl(var(--chart-2))',
  'hsl(var(--chart-3))',
  'hsl(var(--chart-4))',
]

export function TimeSeriesChart({
  height = 140,
  series,
  yMin,
  yMax,
  yFormat = (v) => v.toFixed(0),
  tooltipFormat = (v) => v.toFixed(2),
  fillArea = true,
}: Props) {
  const uid = useId().replace(/:/g, '')
  const containerRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [hoverX, setHoverX] = useState<number | null>(null)

  // Measure container width before paint and whenever it resizes.
  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    const measure = () => {
      const w = el.getBoundingClientRect().width
      setWidth(Math.max(120, Math.round(w)))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { min, max, span, tMin, tMax, tSpan } = useMemo(() => {
    const allValues = series.flatMap((s) => s.values.map((p) => p.v))
    const mn = yMin ?? (allValues.length ? Math.min(...allValues) : 0)
    const mx = yMax ?? (allValues.length ? Math.max(...allValues) : 1)
    const allTs = series.flatMap((s) => s.values.map((p) => +new Date(p.ts)))
    const tmn = allTs.length ? Math.min(...allTs) : 0
    const tmx = allTs.length ? Math.max(...allTs) : 1
    return { min: mn, max: mx, span: mx - mn || 1, tMin: tmn, tMax: tmx, tSpan: tmx - tmn || 1 }
  }, [series, yMin, yMax])

  const pad = { l: 46, r: 10, t: 10, b: 22 }
  const innerW = Math.max(0, width - pad.l - pad.r)
  const innerH = height - pad.t - pad.b

  const x = (ts: string) => pad.l + ((+new Date(ts) - tMin) / tSpan) * innerW
  const y = (v: number) => pad.t + (1 - (v - min) / span) * innerH

  const yTicks = useMemo(() => {
    const n = 4
    return [...Array(n + 1)].map((_, i) => min + (span * i) / n)
  }, [min, span])

  const xTicks = useMemo(() => {
    const n = 4
    return [...Array(n + 1)].map((_, i) => tMin + (tSpan * i) / n)
  }, [tMin, tSpan])

  const closestPoints = useMemo(() => {
    if (hoverX == null) return null
    return series.map((s, idx) => {
      let best: { ts: string; v: number } | null = null
      let bestDx = Infinity
      for (const p of s.values) {
        const px = x(p.ts)
        const dx = Math.abs(px - hoverX)
        if (dx < bestDx) {
          bestDx = dx
          best = p
        }
      }
      return {
        name: s.name,
        color: s.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length],
        point: best,
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoverX, series, width, height, min, max, tMin, tMax])

  const { linePaths, areaPaths } = useMemo(() => {
    const baseY = (pad.t + innerH).toFixed(1)
    const lp: (string | null)[] = []
    const ap: (string | null)[] = []
    for (const s of series) {
      if (s.values.length < 2) {
        lp.push(null)
        ap.push(null)
        continue
      }
      const line = s.values
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.ts).toFixed(1)} ${y(p.v).toFixed(1)}`)
        .join(' ')
      const firstX = x(s.values[0].ts).toFixed(1)
      const lastX = x(s.values[s.values.length - 1].ts).toFixed(1)
      lp.push(line)
      ap.push(`${line} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`)
    }
    return { linePaths: lp, areaPaths: ap }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, width, height, min, max, tMin, tMax])

  const hasData = series.some((s) => s.values.length >= 2)
  const hoverTs = closestPoints?.find((cp) => cp.point != null)?.point?.ts

  return (
    <div ref={containerRef} className="relative w-full" style={{ overflow: 'hidden' }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          style={{ display: 'block' }}
          onMouseMove={(e) => {
            const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
            setHoverX(e.clientX - rect.left)
          }}
          onMouseLeave={() => setHoverX(null)}
        >
          <defs>
            {series.map((s, idx) => {
              const color = s.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length]
              return (
                <linearGradient key={s.name} id={`${uid}-grad-${idx}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={series.length === 1 ? 0.24 : 0.14} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.0} />
                </linearGradient>
              )
            })}
          </defs>

          {yTicks.map((v, i) => (
            <g key={`y${i}`}>
              <line
                x1={pad.l}
                x2={width - pad.r}
                y1={y(v)}
                y2={y(v)}
                stroke="hsl(var(--border))"
                strokeDasharray={i === 0 ? undefined : '2 3'}
              />
              <text
                x={pad.l - 6}
                y={y(v) + 3}
                fontSize={9.5}
                textAnchor="end"
                fill="hsl(var(--muted-foreground))"
                className="font-mono"
              >
                {yFormat(v)}
              </text>
            </g>
          ))}

          {hasData &&
            xTicks.map((t, i) => (
              <text
                key={`x${i}`}
                x={pad.l + (innerW * i) / (xTicks.length - 1)}
                y={height - 4}
                fontSize={9.5}
                textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
                fill="hsl(var(--muted-foreground))"
                className="font-mono"
              >
                {new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </text>
            ))}

          {fillArea &&
            series.map((s, idx) => {
              const a = areaPaths[idx]
              if (a == null) return null
              return <path key={`area-${s.name}`} d={a} fill={`url(#${uid}-grad-${idx})`} />
            })}

          {series.map((s, idx) => {
            const d = linePaths[idx]
            if (d == null) return null
            return (
              <path
                key={s.name}
                d={d}
                fill="none"
                stroke={s.color ?? DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length]}
                strokeWidth={1.75}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )
          })}

          {hoverX != null && hasData && (
            <>
              <line
                x1={hoverX}
                x2={hoverX}
                y1={pad.t}
                y2={height - pad.b}
                stroke="hsl(var(--muted-foreground))"
                strokeDasharray="2 2"
                opacity={0.75}
              />
              {closestPoints?.map((cp) =>
                cp.point ? (
                  <circle
                    key={`dot-${cp.name}`}
                    cx={x(cp.point.ts)}
                    cy={y(cp.point.v)}
                    r={3.2}
                    fill={cp.color}
                    stroke="hsl(var(--bg-elev))"
                    strokeWidth={1.5}
                  />
                ) : null,
              )}
            </>
          )}
        </svg>
      )}
      {closestPoints && hoverX != null && hasData && (
        <div className="pointer-events-none absolute right-2 top-2 rounded-lg border border-strong/80 bg-popover/95 backdrop-blur px-2.5 py-1.5 text-2xs font-mono shadow-md">
          {hoverTs && (
            <div className="text-fg-dim mb-1 border-b border-border/60 pb-0.5">
              {new Date(hoverTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </div>
          )}
          {closestPoints.map(
            (cp) =>
              cp.point && (
                <div key={cp.name} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: cp.color }} />
                    {cp.name}
                  </span>
                  <span className="font-semibold tabular-nums text-foreground">
                    {tooltipFormat(cp.point.v)}
                  </span>
                </div>
              ),
          )}
        </div>
      )}
    </div>
  )
}
