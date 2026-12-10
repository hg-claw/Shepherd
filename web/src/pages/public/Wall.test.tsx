import React from 'react'
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'
import i18n from '@/i18n'
import Wall from './Wall'
import { bps } from '@/lib/bytes'

// ── Fixtures ──────────────────────────────────────────────────────────────────

const serverA = {
  id: 1,
  alias: 'alpha',
  group: 'EU',
  country_code: 'DE',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  traffic_rx_bytes: 10 * 1024 * 1024 * 1024,
  traffic_tx_bytes: 5 * 1024 * 1024 * 1024,
  latest: {
    ts: new Date().toISOString(),
    cpu_pct: 45,
    mem_pct: 60,
    disks_pct: [30],
    net_rx_bps: 1_000_000,
    net_tx_bps: 500_000,
    load_1: 1.23,
    tcp_conn: 100,
  },
}

const serverB = {
  id: 2,
  alias: 'beta',
  group: 'US',
  country_code: 'US',
  online: false,
  platform: undefined,
  arch: undefined,
  traffic_rx_bytes: 0,
  traffic_tx_bytes: 0,
  latest: undefined,
}

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock('@/api/public', () => ({
  usePublicServers: () => ({
    isLoading: false,
    error: null,
    data: [serverA, serverB],
  }),
  usePublicTelemetry: () => ({
    isLoading: false,
    data: [],
  }),
  usePublicNetquality: () => ({
    isLoading: false,
    data: [],
  }),
}))

const liveMap: Record<
  number,
  {
    rx_bps: number
    tx_bps: number
    net_ifaces?: { name: string; rx_bps: number; tx_bps: number; rx_bytes?: number; tx_bytes?: number }[]
    cpu_pct?: number
    mem_pct?: number
    disks_pct?: number[]
    load_1?: number
    tcp_conn?: number
  }
> = {
  [serverA.id]: {
    rx_bps: 999_000,
    tx_bps: 111_000,
    net_ifaces: [
      { name: 'eth0', rx_bps: 800_000, tx_bps: 90_000, rx_bytes: 1024 * 1024 * 10, tx_bytes: 1024 * 1024 * 5 },
      { name: 'eth1', rx_bps: 199_000, tx_bps: 21_000, rx_bytes: 1024 * 1024 * 2, tx_bytes: 1024 * 1024 },
    ],
    cpu_pct: 77.7,
    mem_pct: 68.5,
  },
}

vi.mock('@/api/wallLive', () => ({
  useWallLiveConnection: () => {},
  useWallLiveStore: (sel: (s: { live: typeof liveMap }) => unknown) => sel({ live: liveMap }),
  useLiveNet: (id: number) => liveMap[id],
}))

vi.mock('@/components/LiveNetCell', () => ({
  LiveNetCell: ({
    id,
    fallbackRx,
    fallbackTx,
    children,
  }: {
    id: number
    fallbackRx: number
    fallbackTx: number
    children: (rx: number, tx: number) => React.ReactNode
  }) => {
    const entry = liveMap[id]
    const rx = entry?.rx_bps ?? fallbackRx
    const tx = entry?.tx_bps ?? fallbackTx
    return children(rx, tx)
  },
}))

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeAll(() => {
  if (!window.ResizeObserver) {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  // Silence missing i18n keys
  i18n.on('missingKey', () => {})
})

function renderPage() {
  const qc = new QueryClient()
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/" element={<Wall />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Wall — public probe dashboard', () => {
  it('renders "Server status" heading', () => {
    renderPage()
    expect(screen.getByText('Server status')).toBeTruthy()
  })

  it('summary strip shows correct Nodes (2) and Online (1) counts', () => {
    renderPage()
    // StatCard compact renders: outer div > [icon span, inner div > [label div, value div]]
    // Walk up two levels from the label div to reach the outer card div.

    // Nodes card: label is exactly "Nodes" (unique on the page).
    const nodesLabel = screen.getByText('Nodes')
    const nodesCard = nodesLabel.parentElement?.parentElement
    expect(nodesCard).toBeTruthy()
    // The card's text content contains the value "2" and the label "Nodes".
    expect(nodesCard!.textContent).toContain('Nodes')
    expect(nodesCard!.textContent).toContain('2')

    // Online/Offline summary stats: the summary strip is the second div child
    // of the page root. Find an element whose full textContent is exactly the
    // online label (no slashes / digits) so we avoid hitting the group header.
    // The StatCard label div is a leaf with only the label text.
    const onlineStatLabel = screen.getAllByText((content, element) => {
      if (!element) return false
      // Must be a leaf-ish element (no children with text) whose own text
      // matches "online" case-insensitively and has no digits.
      return (
        /^online$/i.test(content.trim()) &&
        element.children.length === 0
      )
    })[0]
    expect(onlineStatLabel).toBeTruthy()
    const onlineCard = onlineStatLabel.parentElement?.parentElement
    expect(onlineCard).toBeTruthy()
    expect(onlineCard!.textContent).toContain('1')
  })

  it('renders serverA alias and platform in list view', () => {
    renderPage()
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.getByText((content) => content.includes('linux'))).toBeTruthy()
  })

  it('shows live net value (bps(999000)) in list view — live overrides polled', () => {
    renderPage()
    const liveRx = bps(999_000)
    // The live map overrides net_rx_bps=1_000_000 with rx_bps=999_000.
    // The value appears in both the StatCard strip (Realtime) and the table row.
    const matches = screen.getAllByText((content) => content.includes(liveRx))
    expect(matches.length).toBeGreaterThan(0)
  })

  it('shows live CPU and MEM values — live overrides polled', () => {
    renderPage()
    // Polled serverA has cpu_pct=45, mem_pct=60; liveMap overrides to 77.7 -> 78% / 68.5 -> 69%
    expect(screen.getAllByText('78%').length).toBeGreaterThan(0)
    expect(screen.getAllByText('69%').length).toBeGreaterThan(0)
    expect(screen.queryByText('45%')).toBeNull()
  })

  it('group headers show X/Y online string', () => {
    renderPage()
    // EU group: 1 online / 1 total  → "1/1 online"
    expect(screen.getByText((content) => /1\/1/.test(content) && /online/.test(content))).toBeTruthy()
    // US group: 0 online / 1 total  → "0/1 online"
    expect(screen.getByText((content) => /0\/1/.test(content) && /online/.test(content))).toBeTruthy()
  })

  it('clicking the Grid toggle shows the grid container', () => {
    renderPage()
    // Find the Grid toggle button (contains LayoutGrid icon, label "Grid")
    const gridBtn = screen.getByText('Grid')
    fireEvent.click(gridBtn)
    // After switching to grid, WallServerCard renders the platform+arch line
    // "linux · amd64" is only visible in the grid card
    expect(screen.getByText('linux · amd64')).toBeTruthy()
  })

  it('filters servers when clicking a country chip', () => {
    renderPage()
    // Both alpha (DE) and beta (US) are initially present
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.getByText('beta')).toBeTruthy()
    // Click the DE country chip -> beta should disappear
    const deChip = screen.getByText('DE').closest('button')!
    fireEvent.click(deChip)
    expect(screen.getByText('alpha')).toBeTruthy()
    expect(screen.queryByText('beta')).toBeNull()
  })

  it('clicking a grid card directly opens the full detail modal', () => {
    renderPage()
    fireEvent.click(screen.getByText('Grid'))
    const card = screen.getByText('alpha').closest('[role="button"]')!
    fireEvent.click(card)
    // Detail modal renders the telemetry redaction notice, range switcher, and per-NIC section
    expect(screen.getByText('Operational')).toBeTruthy()
    expect(screen.getByText('24h')).toBeTruthy()
    expect(screen.getAllByText('eth0').length).toBeGreaterThan(0)
    expect(screen.getAllByText('eth1').length).toBeGreaterThan(0)
  })
})
