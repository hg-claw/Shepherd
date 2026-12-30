import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NetqualityHistoryPoint, NetqualityISPSummary } from '@/api/public'
import type { Range } from '@/api/servers'
import { cn } from '@/lib/utils'

export type NetqualitySeries = {
  isp: NetqualityISPSummary['isp']
  name: string
  color: string
  points: NetqualityHistoryPoint[]
}

export type LossTone = 'ok' | 'warn' | 'err' | 'neutral'

export function lossTone(lossPct?: number | null): LossTone {
  if (lossPct == null || !Number.isFinite(lossPct)) return 'neutral'
  if (lossPct >= 5) return 'err'
  if (lossPct >= 0.05) return 'warn'
  return 'ok'
}

export function formatLossPct(lossPct?: number | null): string {
  if (lossPct == null || !Number.isFinite(lossPct)) return '—'
  if (lossPct < 0.05) return '0.0%'
  if (lossPct >= 99.95) return '100%'
  return `${lossPct.toFixed(1)}%`
}

export type HeartbeatBucket = {
  status: 'empty' | 'ok' | 'warn' | 'err'
  avgLoss: number | null
  maxLoss: number | null
  startMs: number
  endMs: number
}

const RANGE_MS: Record<Range, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
}

/**
 * Splits historical netquality points into `buckets` (default 24) equal time
 * slices across the selected range window, reflecting actual historical packet
 * loss per bucket instead of synthetic decorative bars.
 */
export function buildHistoryHeartbeat(
  points: readonly NetqualityHistoryPoint[],
  range: Range,
  buckets = 24,
  nowMs?: number,
): HeartbeatBucket[] {
  const span = RANGE_MS[range] ?? RANGE_MS['1h']
  let end = nowMs ?? Date.now()
  if (points.length > 0 && nowMs == null) {
    let latestPt = 0
    for (const p of points) {
      const t = +new Date(p.ts)
      if (Number.isFinite(t) && t > latestPt) latestPt = t
    }
    if (latestPt > end) end = latestPt
  }
  const start = end - span
  const step = span / buckets

  const sums = new Array<number>(buckets).fill(0)
  const counts = new Array<number>(buckets).fill(0)
  const maxes = new Array<number>(buckets).fill(-1)

  for (const p of points) {
    const t = +new Date(p.ts)
    if (!Number.isFinite(t) || t < start || t > end) continue
    const loss = p.loss_pct
    if (loss == null || !Number.isFinite(loss)) continue
    let idx = Math.floor((t - start) / step)
    if (idx < 0) idx = 0
    if (idx >= buckets) idx = buckets - 1
    sums[idx] += loss
    counts[idx] += 1
    if (loss > maxes[idx]) maxes[idx] = loss
  }

  const out: HeartbeatBucket[] = []
  for (let i = 0; i < buckets; i++) {
    const startMs = start + i * step
    const endMs = startMs + step
    if (counts[i] === 0) {
      out.push({ status: 'empty', avgLoss: null, maxLoss: null, startMs, endMs })
      continue
    }
    const avgLoss = sums[i] / counts[i]
    const maxLoss = maxes[i]
    const status: HeartbeatBucket['status'] =
      maxLoss >= 15 || avgLoss >= 5
        ? 'err'
        : avgLoss >= 0.05 || maxLoss >= 5
          ? 'warn'
          : 'ok'
    out.push({ status, avgLoss, maxLoss, startMs, endMs })
  }
  return out
}

type Props = {
  series: NetqualitySeries[]
  focusedISP?: NetqualityISPSummary['isp'] | null
  height?: number
  latencyLabel?: string
  lossLabel?: string
  timeoutLabel?: string
  pulseHintLabel?: string
}

function formatAxisTime(ms: number, showDate: boolean): string {
  const d = new Date(ms)
  if (showDate) {
    return (
      d.toLocaleDateString([], { month: 'numeric', day: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    )
  }
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatTooltipTime(ms: number, showDate: boolean): string {
  const d = new Date(ms)
  if (showDate) {
    return (
      d.toLocaleDateString([], { month: 'short', day: 'numeric' }) +
      ' ' +
      d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    )
  }
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

type NormalizedPoint = {
  ts: string
  ms: number
  rtt: number | null
  loss: number | null
}

type NormalizedSeries = {
  isp: NetqualityISPSummary['isp']
  name: string
  color: string
  points: NormalizedPoint[]
}

export function NetqualityChart({
  series,
  focusedISP = null,
  height = 172,
  latencyLabel = 'Latency',
  lossLabel = 'Loss',
  timeoutLabel = 'Timeout',
  pulseHintLabel = 'Loss spikes',
}: Props) {
  const uid = useId().replace(/:/g, '')
  const containerRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [hoverX, setHoverX] = useState<number | null>(null)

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

  const visibleSeries = useMemo<NormalizedSeries[]>(() => {
    const filtered =
      focusedISP != null
        ? series.filter((s) => s.isp === focusedISP)
        : series
    const source = filtered.length > 0 ? filtered : series
    return source.map((s) => ({
      isp: s.isp,
      name: s.name,
      color: s.color,
      points: s.points
        .map((p) => {
          const ms = +new Date(p.ts)
          const rtt =
            p.rtt_avg_ms != null && Number.isFinite(p.rtt_avg_ms)
              ? p.rtt_avg_ms
              : null
          const loss =
            p.loss_pct != null && Number.isFinite(p.loss_pct)
              ? Math.min(100, Math.max(0, p.loss_pct))
              : null
          return { ts: p.ts, ms, rtt, loss }
        })
        .filter((p) => Number.isFinite(p.ms))
        .sort((a, b) => a.ms - b.ms),
    }))
  }, [series, focusedISP])

  const isDualAxis = focusedISP != null && visibleSeries.length === 1

  const { rttMax, tMin, tSpan, totalPoints, anyLoss } = useMemo(() => {
    let maxR = 0
    let tmn = Infinity
    let tmx = -Infinity
    let count = 0
    let hasLoss = false
    for (const s of visibleSeries) {
      for (const p of s.points) {
        count += 1
        if (p.ms < tmn) tmn = p.ms
        if (p.ms > tmx) tmx = p.ms
        if (p.rtt != null && p.rtt > maxR) maxR = p.rtt
        if (p.loss != null && p.loss >= 0.05) hasLoss = true
      }
    }
    const niceRttMax = maxR > 0 ? Math.max(20, Math.ceil((maxR * 1.12) / 10) * 10) : 100
    if (!Number.isFinite(tmn)) {
      tmn = 0
      tmx = 1
    }
    return {
      rttMax: niceRttMax,
      tMin: tmn,
      tMax: tmx,
      tSpan: tmx - tmn || 1,
      totalPoints: count,
      anyLoss: hasLoss,
    }
  }, [visibleSeries])

  const pad = { l: 50, r: isDualAxis ? 42 : 12, t: 10, b: 22 }
  const innerW = Math.max(0, width - pad.l - pad.r)
  const innerH = height - pad.t - pad.b
  const baseY = pad.t + innerH
  const showDate = tSpan > 20 * 3600 * 1000

  const xOf = (ms: number) => pad.l + ((ms - tMin) / tSpan) * innerW
  const yRtt = (v: number) => pad.t + (1 - Math.min(rttMax, Math.max(0, v)) / rttMax) * innerH
  const yLossFull = (v: number) => pad.t + (1 - Math.min(100, Math.max(0, v)) / 100) * innerH

  const yTicks = useMemo(() => {
    const n = 4
    return [...Array(n + 1)].map((_, i) => (rttMax * i) / n)
  }, [rttMax])

  const xTicks = useMemo(() => {
    const n = showDate ? 3 : 4
    return [...Array(n + 1)].map((_, i) => tMin + (tSpan * i) / n)
  }, [tMin, tSpan, showDate])

  // Loss pulse bars:
  // - In focused dual-axis mode: exact bars mapped to the full right 0–100% axis.
  // - In multi-ISP overview mode: aggregate max loss per timestamp bucket as
  //   subtle translucent pulse markers rising up to 35% of chart height so
  //   multi-line RTT curves stay clean and readable.
  const lossBars = useMemo(() => {
    if (innerW <= 0) return []
    const byMs = new Map<number, number>()
    for (const s of visibleSeries) {
      for (const p of s.points) {
        if (p.loss == null || p.loss < 0.05) continue
        const prev = byMs.get(p.ms) ?? 0
        if (p.loss > prev) byMs.set(p.ms, p.loss)
      }
    }
    const entries = [...byMs.entries()].sort((a, b) => a[0] - b[0])
    if (entries.length === 0) return []

    // Estimate point spacing so bars never overlap heavily on dense 24h series.
    const maxCount = Math.max(...visibleSeries.map((s) => s.points.length), 1)
    const barW = Math.min(10, Math.max(2.5, (innerW / Math.max(maxCount, 24)) * 0.62))

    return entries.map(([ms, loss]) => {
      const cx = xOf(ms)
      const ratio = Math.min(1, Math.max(0, loss / 100))
      const maxH = isDualAxis ? innerH : innerH * 0.34
      const h = Math.max(3, ratio * maxH)
      return {
        ms,
        loss,
        cx,
        x: Math.max(pad.l, Math.min(width - pad.r - barW, cx - barW / 2)),
        y: baseY - h,
        w: barW,
        h,
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleSeries, innerW, innerH, baseY, isDualAxis, tMin, tSpan, width])

  const { linePaths, areaPaths, singleDots } = useMemo(() => {
    const lp: (string | null)[] = []
    const ap: (string | null)[] = []
    const sd: Array<{ cx: number; cy: number }[]> = []

    for (const s of visibleSeries) {
      const segs: { ms: number; rtt: number }[][] = []
      let cur: { ms: number; rtt: number }[] = []
      for (const p of s.points) {
        if (p.rtt == null) {
          if (cur.length > 0) {
            segs.push(cur)
            cur = []
          }
        } else {
          cur.push({ ms: p.ms, rtt: p.rtt })
        }
      }
      if (cur.length > 0) segs.push(cur)

      const lineParts: string[] = []
      const areaParts: string[] = []
      const dots: { cx: number; cy: number }[] = []
      for (const seg of segs) {
        if (seg.length === 1) {
          dots.push({ cx: xOf(seg[0].ms), cy: yRtt(seg[0].rtt) })
          continue
        }
        const segLine = seg
          .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(p.ms).toFixed(1)} ${yRtt(p.rtt).toFixed(1)}`)
          .join(' ')
        const firstX = xOf(seg[0].ms).toFixed(1)
        const lastX = xOf(seg[seg.length - 1].ms).toFixed(1)
        lineParts.push(segLine)
        areaParts.push(`${segLine} L ${lastX} ${baseY.toFixed(1)} L ${firstX} ${baseY.toFixed(1)} Z`)
      }
      lp.push(lineParts.length > 0 ? lineParts.join(' ') : null)
      ap.push(areaParts.length > 0 ? areaParts.join(' ') : null)
      sd.push(dots)
    }
    return { linePaths: lp, areaPaths: ap, singleDots: sd }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleSeries, width, height, rttMax, tMin, tSpan, isDualAxis])

  const closest = useMemo(() => {
    if (hoverX == null || innerW <= 0) return null
    const targetMs = tMin + ((hoverX - pad.l) / innerW) * tSpan
    // Keep nearby points within a generous tolerance so a 100%-loss outage point
    // (rtt=null, loss=100) still surfaces alongside other ISPs at the hovered slot.
    return visibleSeries.map((s) => {
      let best: NormalizedPoint | null = null
      let bestDt = Infinity
      for (const p of s.points) {
        const dt = Math.abs(p.ms - targetMs)
        if (dt < bestDt) {
          bestDt = dt
          best = p
        }
      }
      return {
        isp: s.isp,
        name: s.name,
        color: s.color,
        point: best,
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoverX, visibleSeries, innerW, tMin, tSpan, isDualAxis])

  const hasData = totalPoints >= 1
  const hoverMs = closest?.find((c) => c.point != null)?.point?.ms ?? null
  const snapX = hoverMs != null ? xOf(hoverMs) : hoverX
  const tooltipLeft = snapX != null && width > 0 && snapX > width * 0.56

  const updateHover = (clientX: number, el: SVGSVGElement) => {
    const rect = el.getBoundingClientRect()
    const raw = clientX - rect.left
    if (raw < pad.l || raw > width - pad.r) {
      setHoverX(null)
      return
    }
    setHoverX(raw)
  }

  const focusedSeries = isDualAxis ? visibleSeries[0] : null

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
            {focusedSeries && (
              <linearGradient id={`${uid}-focus-grad`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={focusedSeries.color} stopOpacity={0.24} />
                <stop offset="100%" stopColor={focusedSeries.color} stopOpacity={0.0} />
              </linearGradient>
            )}
          </defs>

          {/* Horizontal grid + left RTT axis */}
          {yTicks.map((v, i) => (
            <g key={`y${i}`}>
              <line
                x1={pad.l}
                x2={width - pad.r}
                y1={yRtt(v)}
                y2={yRtt(v)}
                stroke="hsl(var(--border))"
                strokeDasharray={i === 0 ? undefined : '2 3'}
              />
              {hasData && (
                <text
                  x={pad.l - 6}
                  y={yRtt(v) + 3}
                  fontSize={9.5}
                  textAnchor="end"
                  fill={isDualAxis && focusedSeries ? focusedSeries.color : 'hsl(var(--muted-foreground))'}
                  opacity={isDualAxis ? 0.9 : 1}
                  className="font-mono"
                >
                  {`${v.toFixed(0)}ms`}
                </text>
              )}
            </g>
          ))}

          {/* Right Packet Loss axis (dual-axis focused mode only) */}
          {isDualAxis &&
            hasData &&
            [0, 50, 100].map((v) => (
              <text
                key={`yr${v}`}
                x={width - pad.r + 6}
                y={yLossFull(v) + 3}
                fontSize={9.5}
                textAnchor="start"
                fill="hsl(var(--err))"
                opacity={0.9}
                className="font-mono"
              >
                {`${v}%`}
              </text>
            ))}

          {/* X-axis time ticks */}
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

          {/* Packet loss bars (subtle bottom pulses in all-ISP mode; full 0–100% bars in focused dual-axis mode) */}
          {lossBars.map((b) => {
            const isHot = hoverMs != null && Math.abs(b.ms - hoverMs) < 1000
            const fill =
              isDualAxis || b.loss >= 5
                ? 'hsl(var(--err))'
                : 'hsl(var(--warn))'
            const opacity = isDualAxis
              ? isHot
                ? 0.78
                : 0.48
              : isHot
                ? 0.62
                : 0.34
            return (
              <rect
                key={`loss-${b.ms}`}
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                rx={1.5}
                fill={fill}
                opacity={opacity}
              />
            )
          })}

          {/* Focused area fill */}
          {isDualAxis && areaPaths[0] && (
            <path d={areaPaths[0]} fill={`url(#${uid}-focus-grad)`} />
          )}

          {/* RTT lines */}
          {visibleSeries.map((s, idx) => {
            const d = linePaths[idx]
            return (
              <g key={`series-${s.isp}`}>
                {d && (
                  <path
                    d={d}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={isDualAxis ? 2.1 : 1.75}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {singleDots[idx].map((dot, di) => (
                  <circle key={di} cx={dot.cx} cy={dot.cy} r={2.5} fill={s.color} />
                ))}
              </g>
            )
          })}

          {/* Hover crosshair & active point dots */}
          {snapX != null && hoverX != null && hasData && (
            <>
              <line
                x1={snapX}
                x2={snapX}
                y1={pad.t}
                y2={baseY}
                stroke="hsl(var(--muted-foreground))"
                strokeDasharray="2 2"
                opacity={0.75}
              />
              {closest?.map((cp) => {
                if (!cp.point) return null
                const px = xOf(cp.point.ms)
                return (
                  <g key={`active-${cp.isp}`}>
                    {cp.point.rtt != null && (
                      <circle
                        cx={px}
                        cy={yRtt(cp.point.rtt)}
                        r={3.5}
                        fill={cp.color}
                        stroke="hsl(var(--bg-elev))"
                        strokeWidth={1.6}
                      />
                    )}
                    {isDualAxis && cp.point.loss != null && cp.point.loss >= 0.05 && (
                      <circle
                        cx={px}
                        cy={yLossFull(cp.point.loss)}
                        r={3.5}
                        fill="hsl(var(--err))"
                        stroke="hsl(var(--bg-elev))"
                        strokeWidth={1.6}
                      />
                    )}
                  </g>
                )
              })}
            </>
          )}
        </svg>
      )}

      {width > 0 && !hasData && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center font-mono text-2xs text-fg-dim">
          —
        </div>
      )}

      {/* Unified Tooltip (RTT + Packet Loss) */}
      {closest && hoverX != null && hasData && hoverMs != null && (
        <div
          className={cn(
            'pointer-events-none absolute top-2 rounded-lg border border-strong/80 bg-popover/95 backdrop-blur px-2.5 py-2 text-2xs font-mono shadow-md min-w-[186px]',
            tooltipLeft ? 'left-14' : isDualAxis ? 'right-12' : 'right-3',
          )}
        >
          <div className="flex items-center justify-between gap-3 text-fg-dim mb-1 border-b border-border/60 pb-1">
            <span>{formatTooltipTime(hoverMs, showDate)}</span>
            {isDualAxis && focusedSeries ? (
              <span style={{ color: focusedSeries.color }} className="font-semibold">
                {focusedSeries.name}
              </span>
            ) : anyLoss ? (
              <span className="text-err/90">{pulseHintLabel}</span>
            ) : null}
          </div>

          {isDualAxis && closest[0]?.point ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: closest[0].color }}
                  />
                  {latencyLabel}
                </span>
                <span
                  className={cn(
                    'font-semibold tabular-nums',
                    closest[0].point.rtt == null ? 'text-err' : 'text-foreground',
                  )}
                >
                  {closest[0].point.rtt != null
                    ? `${closest[0].point.rtt.toFixed(1)} ms`
                    : timeoutLabel}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <span className="h-1.5 w-1.5 rounded-full shrink-0 bg-err" />
                  {lossLabel}
                </span>
                <span
                  className={cn(
                    'font-semibold tabular-nums',
                    lossTone(closest[0].point.loss) === 'err' && 'text-err',
                    lossTone(closest[0].point.loss) === 'warn' && 'text-warn',
                    lossTone(closest[0].point.loss) === 'ok' && 'text-ok',
                  )}
                >
                  {formatLossPct(closest[0].point.loss)}
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              {closest.map((cp) => {
                if (!cp.point) return null
                const tone = lossTone(cp.point.loss)
                const isTimeout = cp.point.rtt == null && (cp.point.loss ?? 0) >= 99.9
                return (
                  <div key={cp.isp} className="grid grid-cols-[auto_1fr_auto] items-center gap-2.5">
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                      <span
                        className="h-1.5 w-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: cp.color }}
                      />
                      {cp.name}
                    </span>
                    <span
                      className={cn(
                        'text-right font-semibold tabular-nums',
                        isTimeout ? 'text-err' : 'text-foreground',
                      )}
                    >
                      {cp.point.rtt != null
                        ? `${cp.point.rtt.toFixed(1)} ms`
                        : isTimeout
                          ? timeoutLabel
                          : '—'}
                    </span>
                    <span
                      className={cn(
                        'text-right font-semibold tabular-nums min-w-[38px]',
                        tone === 'err' && 'text-err',
                        tone === 'warn' && 'text-warn',
                        tone === 'ok' && 'text-ok',
                        tone === 'neutral' && 'text-fg-dim',
                      )}
                    >
                      {formatLossPct(cp.point.loss)}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
