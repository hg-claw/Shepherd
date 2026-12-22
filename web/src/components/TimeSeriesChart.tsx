import { useId, useLayoutEffect, useRef, useState, useMemo } from 'react'
import { cn } from '@/lib/utils'

type SeriesPoint = { ts: string; v: number | null }
type Series = { name: string; values: SeriesPoint[]; color?: string }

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

function formatAxisTime(ms: number, showDate: boolean): string {
  const d = new Date(ms)
  if (showDate) {
    return d.toLocaleDateString([], { month: 'numeric', day: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatTooltipTime(iso: string, showDate: boolean): string {
  const d = new Date(iso)
  if (showDate) {
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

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

  const { min, max, span, tMin, tMax, tSpan, validCount } = useMemo(() => {
    const allValues: number[] = []
    const allTs: number[] = []
    for (const s of series) {
      for (const p of s.values) {
        if (p.v != null && Number.isFinite(p.v)) {
          allValues.push(p.v)
          allTs.push(+new Date(p.ts))
        }
      }
    }
    const mn = yMin ?? (allValues.length ? Math.min(...allValues) : 0)
    const mx = yMax ?? (allValues.length ? Math.max(...allValues) : 1)
    const tmn = allTs.length ? Math.min(...allTs) : 0
    const tmx = allTs.length ? Math.max(...allTs) : 1
    return {
      min: mn,
      max: mx,
      span: mx - mn || 1,
      tMin: tmn,
      tMax: tmx,
      tSpan: tmx - tmn || 1,
      validCount: allValues.length,
    }
  }, [series, yMin, yMax])

  const pad = { l: 56, r: 10, t: 10, b: 22 }
  const innerW = Math.max(0, width - pad.l - pad.r)
  const innerH = height - pad.t - pad.b
  const showDate = tSpan > 20 * 3600 * 1000

  const x = (ts: string) => pad.l + ((+new Date(ts) - tMin) / tSpan) * innerW
  const y = (v: number) => pad.t + (1 - (v - min) / span) * innerH

  const yTicks = useMemo(() => {
    const n = 4
    return [...Array(n + 1)].map((_, i) => min + (span * i) / n)
  }, [min, span])

  const xTicks = useMemo(() => {
    const n = showDate ? 3 : 4
    return [...Array(n + 1)].map((_, i) => tMin + (tSpan * i) / n)
  }, [tMin, tSpan, showDate])

  const closestPoints = useMemo(() => {
    if (hoverX == null) return null
    return series.map((s, idx) => {
      let best: { ts: string; v: number } | null = null
      let bestDx = Infinity
      for (const p of s.values) {
        if (p.v == null || !Number.isFinite(p.v)) continue
        const px = x(p.ts)
        const dx = Math.abs(px - hoverX)
        if (dx < bestDx) {
          bestDx = dx
          best = { ts: p.ts, v: p.v }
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

  // Split series into contiguous non-null segments so outages render as gaps
  // instead of misleading lines dropping to 0.
  const { linePaths, areaPaths } = useMemo(() => {
    const baseY = (pad.t + innerH).toFixed(1)
    const lp: (string | null)[] = []
    const ap: (string | null)[] = []
    for (const s of series) {
      const segs: { ts: string; v: number }[][] = []
      let cur: { ts: string; v: number }[] = []
      for (const p of s.values) {
        if (p.v == null || !Number.isFinite(p.v)) {
          if (cur.length > 0) {
            segs.push(cur)
            cur = []
          }
        } else {
          cur.push({ ts: p.ts, v: p.v })
        }
      }
      if (cur.length > 0) segs.push(cur)

      const lineParts: string[] = []
      const areaParts: string[] = []
      for (const seg of segs) {
        if (seg.length < 2) continue
        const segLine = seg
          .map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.ts).toFixed(1)} ${y(p.v).toFixed(1)}`)
          .join(' ')
        const firstX = x(seg[0].ts).toFixed(1)
        const lastX = x(seg[seg.length - 1].ts).toFixed(1)
        lineParts.push(segLine)
        areaParts.push(`${segLine} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`)
      }
      lp.push(lineParts.length > 0 ? lineParts.join(' ') : null)
      ap.push(areaParts.length > 0 ? areaParts.join(' ') : null)
    }
    return { linePaths: lp, areaPaths: ap }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, width, height, min, max, tMin, tMax])

  const hasData = validCount >= 2
  const hoverTs = closestPoints?.find((cp) => cp.point != null)?.point?.ts
  const tooltipLeft = hoverX != null && width > 0 && hoverX > width * 0.6

  const updateHover = (clientX: number, el: SVGSVGElement) => {
    const rect = el.getBoundingClientRect()
    const raw = clientX - rect.left
    if (raw < pad.l || raw > width - pad.r) {
      setHoverX(null)
      return
    }
    setHoverX(raw)
  }

  return (
    <div ref={containerRef} className="relative w-full" style={{ overflow: 'hidden' }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          style={{ display: 'block', touchAction: 'pan-y' }}
          onPointerMove={(e) => updateHover(e.clientX, e.currentTarget)}
          onPointerDown={(e) => updateHover(e.clientX, e.currentTarget)}
          onPointerLeave={() => setHoverX(null)}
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
              {hasData && (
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
              )}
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
                {formatAxisTime(t, showDate)}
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
      {width > 0 && !hasData && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-2xs text-fg-dim">
          —
        </div>
      )}
      {closestPoints && hoverX != null && hasData && (
        <div
          className={cn(
            'pointer-events-none absolute top-2 rounded-lg border border-strong/80 bg-popover/95 backdrop-blur px-2.5 py-1.5 text-2xs font-mono shadow-md',
            tooltipLeft ? 'left-16' : 'right-2',
          )}
        >
          {hoverTs && (
            <div className="text-fg-dim mb-1 border-b border-border/60 pb-0.5">
              {formatTooltipTime(hoverTs, showDate)}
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
