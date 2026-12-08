import { renderHook } from '@testing-library/react-native'
import { useWallLiveStore, useWallLiveConnection, useLiveNet } from '../wallLive'
import { useAuth } from '@/store/auth'

class FakeWS {
  static last: FakeWS | null = null
  url: string
  readyState = 1
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  close = jest.fn(() => { this.readyState = 3 })
  constructor(url: string) { this.url = url; FakeWS.last = this }
}

beforeEach(() => {
  useWallLiveStore.setState({ live: {}, connected: false })
  ;(global as unknown as { WebSocket: unknown }).WebSocket = FakeWS
  useAuth.setState({ status: 'signedIn', baseURL: 'https://h', token: 'T', admin: null, error: null })
})

test('setFrame updates one id; useLiveNet reads it', () => {
  useWallLiveStore.getState().setFrame(7, 100, 200)
  const { result } = renderHook(() => useLiveNet(7))
  expect(result.current).toEqual({ rx_bps: 100, tx_bps: 200 })
})

test('connection opens the public ws and writes frames', () => {
  renderHook(() => useWallLiveConnection())
  expect(FakeWS.last?.url).toBe('wss://h/api/public/net-live/ws')
  FakeWS.last?.onopen?.()
  expect(useWallLiveStore.getState().connected).toBe(true)
  FakeWS.last?.onmessage?.({
    data: JSON.stringify({ server_id: 3, rx_bps: 5, tx_bps: 6, cpu_pct: 42.5, mem_pct: 61, load_1: 0.75, tcp_conn: 18 }),
  })
  expect(useWallLiveStore.getState().live[3]).toEqual({
    rx_bps: 5, tx_bps: 6, cpu_pct: 42.5, mem_pct: 61, load_1: 0.75, tcp_conn: 18,
  })
})

test('reconnects after the socket drops', () => {
  jest.useFakeTimers()
  try {
    const { unmount } = renderHook(() => useWallLiveConnection())
    const first = FakeWS.last
    expect(first).toBeTruthy()
    first?.onclose?.()                          // socket drops
    expect(useWallLiveStore.getState().connected).toBe(false)
    jest.advanceTimersByTime(1000)              // backoff elapses → reopen
    expect(FakeWS.last).not.toBe(first)         // a fresh socket opened
    unmount()
  } finally {
    jest.useRealTimers()
  }
})
