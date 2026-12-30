// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest'
import { render } from '@testing-library/react'
import {
  NetqualityChart,
  buildHistoryHeartbeat,
  formatLossPct,
  lossTone,
  type NetqualitySeries,
} from './NetqualityChart'

beforeAll(() => {
  ;(window as unknown as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({
      width: 600,
      height: 172,
      top: 0,
      left: 0,
      right: 600,
      bottom: 172,
      x: 0,
      y: 0,
      toJSON: () => {},
    }) as DOMRect
})

describe('Netquality helpers', () => {
  it('classifies loss tones consistently with displayed precision', () => {
    expect(lossTone(null)).toBe('neutral')
    expect(lossTone(0)).toBe('ok')
    expect(lossTone(0.04)).toBe('ok')
    expect(lossTone(0.05)).toBe('warn')
    expect(lossTone(4.9)).toBe('warn')
    expect(lossTone(5)).toBe('err')
    expect(lossTone(100)).toBe('err')
  })

  it('formats loss percentages cleanly', () => {
    expect(formatLossPct(null)).toBe('—')
    expect(formatLossPct(0)).toBe('0.0%')
    expect(formatLossPct(0.02)).toBe('0.0%')
    expect(formatLossPct(2.44)).toBe('2.4%')
    expect(formatLossPct(100)).toBe('100%')
  })

  it('buckets historical loss points into 24 real time slots', () => {
    const now = Date.parse('2026-12-30T12:00:00Z')
    const buckets = buildHistoryHeartbeat(
      [
        // Early slot: 0% loss -> ok
        { ts: '2026-12-30T11:05:00Z', rtt_avg_ms: 40, loss_pct: 0 },
        // Mid slot: 2% loss -> warn
        { ts: '2026-12-30T11:30:00Z', rtt_avg_ms: 60, loss_pct: 2 },
        // Late slot: 100% loss outage -> err
        { ts: '2026-12-30T11:58:00Z', loss_pct: 100 },
      ],
      '1h',
      24,
      now,
    )
    expect(buckets).toHaveLength(24)
    expect(buckets.filter((b) => b.status === 'ok')).toHaveLength(1)
    expect(buckets.filter((b) => b.status === 'warn')).toHaveLength(1)
    expect(buckets.filter((b) => b.status === 'err')).toHaveLength(1)
    expect(buckets.filter((b) => b.status === 'empty')).toHaveLength(21)
  })
})

describe('NetqualityChart', () => {
  const sampleSeries: NetqualitySeries[] = [
    {
      isp: 'telecom',
      name: '电信',
      color: 'hsl(var(--chart-1))',
      points: [
        { ts: '2026-12-30T11:00:00Z', rtt_avg_ms: 38, loss_pct: 0 },
        { ts: '2026-12-30T11:30:00Z', rtt_avg_ms: 40, loss_pct: 0 },
      ],
    },
    {
      isp: 'unicom',
      name: '联通',
      color: 'hsl(var(--chart-2))',
      points: [
        { ts: '2026-12-30T11:00:00Z', rtt_avg_ms: 52, loss_pct: 0 },
        { ts: '2026-12-30T11:15:00Z', rtt_avg_ms: 72, loss_pct: 20 },
        { ts: '2026-12-30T11:30:00Z', loss_pct: 100 },
      ],
    },
  ]

  it('renders multi-ISP overview with packet-loss pulse bars', () => {
    const { container } = render(<NetqualityChart series={sampleSeries} focusedISP={null} />)
    // Pulse bars exist for the 2 timestamps with non-zero loss (20% and 100%)
    const rects = container.querySelectorAll('rect')
    expect(rects.length).toBe(2)
    // Right percentage axis is hidden in overview mode
    expect(container.textContent).not.toContain('100%')
  })

  it('renders single-ISP dual-axis view when focused', () => {
    const { container } = render(<NetqualityChart series={sampleSeries} focusedISP="unicom" />)
    // Right Y-axis ticks (0%, 50%, 100%) render in dual-axis focused mode
    expect(container.textContent).toContain('100%')
    expect(container.textContent).toContain('50%')
    expect(container.textContent).toContain('0%')
    // Loss bars render for the 2 loss points on unicom
    expect(container.querySelectorAll('rect').length).toBe(2)
  })
})
