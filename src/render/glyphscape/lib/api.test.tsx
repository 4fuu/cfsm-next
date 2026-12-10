// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG } from '../../../../test/fixtures.ts'
import { SPEED_BUCKET, SPEED_WINDOW, recordSpeedGap, sample, seedSpeedHistory, speedGaps, speedHistory, speedSegments, throughput, useCfsmNodes, type Node } from './api.ts'
import { fetchAllServers, fetchServerDetail, fetchSpeedWindow } from './cfsmApi.ts'
import { liveServerToNode, liveServerToServer } from './live.ts'

vi.mock('./cfsmApi.ts', () => ({
  fetchAllServers: vi.fn(),
  fetchSpeedWindow: vi.fn(),
  fetchServerDetail: vi.fn()
}))

let container: HTMLDivElement | null = null

beforeEach(() => {
  vi.stubGlobal('WebSocket', undefined)
  vi.mocked(fetchServerDetail).mockResolvedValue({ baseUrl: '', status: 200, data: undefined })
  vi.mocked(fetchSpeedWindow).mockResolvedValue({ baseUrl: '', status: 200, data: { servers: [] } })
})

afterEach(async () => {
  const mounted = container
  if (mounted) await act(async () => render(null, mounted))
  container = null
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('snapshot recovery', () => {
  it('keeps newer live state when a visibility refresh returns a stale offline snapshot', async () => {
    const now = Date.now()
    const fresh = { ...FIXTURE_SERVERS[0]!, id: 'node', last_updated: now, last_seen_ts: now, is_online: true }
    const stale = { ...fresh, cpu: 0, last_updated: now - 600_000, last_seen_ts: now - 600_000, is_online: false }
    const initialServers = [liveServerToServer(fresh)]
    const initialNodes = [liveServerToNode(fresh)]
    const props = {
      ready: true,
      sites: [],
      primaryConfig: FIXTURE_SITE_CONFIG,
      openNodeId: null,
      wsPausedByTimeout: false,
      onAuthError: vi.fn(),
      onTurnstileError: vi.fn(),
      onWsTimeout: vi.fn(),
      initialNodes,
      initialServers
    }
    const state: { current?: ReturnType<typeof useCfsmNodes> } = {}
    function Harness() {
      state.current = useCfsmNodes(props)
      return null
    }

    const host = document.createElement('div')
    container = host
    document.body.append(host)
    await act(async () => render(h(Harness, {}), host))
    expect(state.current?.nodes?.[0]?.online).toBe(true)

    vi.mocked(fetchAllServers).mockResolvedValue({
      perBase: [],
      servers: [{ ...liveServerToServer(stale), _apiBase: '' }]
    })
    await act(async () => {
      await state.current!.reloadNow()
    })

    expect(state.current?.nodes?.[0]?.online).toBe(true)
    expect(state.current?.nodes?.[0]?.last_seen).toBe(Math.floor(now / 1000))
    expect(state.current?.nodes?.[0]?.metrics?.cpu).toBe(fresh.cpu)
  })
})

describe('live pushes after a snapshot refresh', () => {
  it('keeps applying WS pushes when refreshed servers carry the absolute origin', async () => {
    class FakeWS {
      static OPEN = 1
      static CLOSED = 3
      static instances: FakeWS[] = []
      readyState = 0
      onopen: (() => void) | null = null
      onmessage: ((event: { data: string }) => void) | null = null
      onclose: ((event: { code: number }) => void) | null = null
      onerror: (() => void) | null = null
      sent: string[] = []
      constructor(public url: string) { FakeWS.instances.push(this) }
      open() { this.readyState = FakeWS.OPEN; this.onopen?.() }
      send(data: string) { this.sent.push(data) }
      close() { this.readyState = FakeWS.CLOSED; this.onclose?.({ code: 1000 }) }
      message(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }) }
    }
    vi.stubGlobal('WebSocket', FakeWS)
    const now = Date.now()
    const fresh = { ...FIXTURE_SERVERS[0]!, id: 'node', cpu: 10, last_updated: now, last_seen_ts: now, is_online: true }
    vi.mocked(fetchAllServers).mockResolvedValue({
      perBase: [],
      servers: [{ ...liveServerToServer(fresh), _apiBase: window.location.origin }]
    })
    const props = {
      ready: true,
      sites: [],
      primaryConfig: FIXTURE_SITE_CONFIG,
      openNodeId: null,
      wsPausedByTimeout: false,
      onAuthError: vi.fn(),
      onTurnstileError: vi.fn(),
      onWsTimeout: vi.fn(),
      initialNodes: [liveServerToNode(fresh)],
      initialServers: [liveServerToServer(fresh)]
    }
    const state: { current?: ReturnType<typeof useCfsmNodes> } = {}
    function Harness() {
      state.current = useCfsmNodes(props)
      return null
    }
    const host = document.createElement('div')
    container = host
    document.body.append(host)
    await act(async () => render(h(Harness, {}), host))
    const socket = FakeWS.instances[0]!
    socket.open()
    await act(async () => { await state.current!.reloadNow() })
    const live = FakeWS.instances[FakeWS.instances.length - 1]!
    live.open()
    live.message({ type: 'batchUpdate', ts: now + 1000, updates: [{ serverId: 'node', samples: [{ ts: now + 1000, data: { cpu: 77, last_seen_ts: now + 1000 } }] }] })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)) })
    expect(state.current?.nodes?.[0]?.metrics?.cpu).toBe(77)
  })
})

const speedNode = (id: string, rx: number, tx: number): Node => ({
  id,
  online: true,
  metrics: { net_rx: rx, net_tx: tx },
} as unknown as Node)

describe('speed window seeding', () => {
  beforeEach(() => {
    speedHistory.length = 0
    speedGaps.length = 0
  })

  it('sums servers per bucket instead of leaving one server per instant', () => {
    const now = Date.now()
    const minute = Math.floor(now / SPEED_BUCKET) * SPEED_BUCKET
    seedSpeedHistory([
      { id: 'a', points: [{ ts: minute - 120_000 + 1_000, rx: 10, tx: 1 }, { ts: minute - 60_000 + 1_000, rx: 20, tx: 2 }] },
      { id: 'b', points: [{ ts: minute - 120_000 + 2_000, rx: 100, tx: 10 }, { ts: minute - 60_000 + 2_000, rx: 200, tx: 20 }] },
    ], [], now)
    const line = throughput(['a', 'b'])
    expect(line).toHaveLength(2)
    expect(line[0]).toEqual({ at: minute - 120_000 + 2_000, rx: 110, tx: 11 })
    expect(line[1]).toEqual({ at: minute - 60_000 + 2_000, rx: 220, tx: 22 })
  })

  it('fills the minute before the first live sample and leaves the rest as live drew it', () => {
    const minute = Math.floor(Date.now() / SPEED_BUCKET) * SPEED_BUCKET
    const now = minute + 30_000
    sample([speedNode('a', 5, 5)], minute + 10_000)
    seedSpeedHistory([
      { id: 'a', points: [{ ts: minute + 5_000, rx: 9, tx: 9 }, { ts: minute + 20_000, rx: 999, tx: 999 }] },
      { id: 'b', points: [{ ts: minute - 60_000 + 5_000, rx: 7, tx: 7 }] },
    ], [], now)
    expect(speedHistory.find(entry => entry.at === minute + 5_000)?.speeds.get('a')).toEqual({ rx: 9, tx: 9 })
    expect(speedHistory.some(entry => entry.speeds.get('a')?.rx === 999)).toBe(false)
    expect(speedHistory.find(entry => entry.at === minute + 10_000)?.speeds.get('a')).toEqual({ rx: 5, tx: 5 })
    expect(speedHistory.find(entry => entry.at === minute - 60_000 + 5_000)?.speeds.get('b')).toEqual({ rx: 7, tx: 7 })
  })

  it('drops seeds older than the window and keeps the line ordered', () => {
    const now = Date.now()
    seedSpeedHistory([
      { id: 'a', points: [{ ts: now - SPEED_WINDOW - 60_000, rx: 1, tx: 1 }, { ts: now - 60_000, rx: 2, tx: 2 }] },
    ], [], now)
    sample([speedNode('a', 3, 3)], now)
    expect(speedHistory.map(entry => entry.at)).toEqual([now - 60_000, now])
  })

  it('seeds the window once from stored history after the hook mounts', async () => {
    speedHistory.length = 0
    speedGaps.length = 0
    const now = Date.now()
    const minute = Math.floor(now / SPEED_BUCKET) * SPEED_BUCKET
    const fresh = { ...FIXTURE_SERVERS[0]!, id: 'node', last_updated: now, last_seen_ts: now, is_online: true }
    vi.mocked(fetchSpeedWindow).mockResolvedValue({
      baseUrl: '',
      status: 200,
      data: {
        servers: [{
          id: 'node',
          points: [
            { ts: minute - 120_000, rx: 40, tx: 4 },
            { ts: minute - 60_000, rx: 80, tx: 8 },
          ],
          gaps: [{ from: minute - 110_000, to: minute - 70_000 }],
        }],
      },
    })
    const props = {
      ready: true,
      sites: [],
      primaryConfig: FIXTURE_SITE_CONFIG,
      openNodeId: null,
      wsPausedByTimeout: false,
      onAuthError: vi.fn(),
      onTurnstileError: vi.fn(),
      onWsTimeout: vi.fn(),
      initialNodes: [liveServerToNode(fresh)],
      initialServers: [liveServerToServer(fresh)],
    }
    const state: { current?: ReturnType<typeof useCfsmNodes> } = {}
    function Harness() {
      state.current = useCfsmNodes(props)
      return null
    }
    const host = document.createElement('div')
    container = host
    document.body.append(host)
    await act(async () => render(h(Harness, {}), host))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(vi.mocked(fetchSpeedWindow).mock.calls.length).toBe(1)
    expect(throughput(['node']).map(point => point.rx).slice(0, 2)).toEqual([40, 80])
    expect(speedGaps).toEqual([{ from: minute - 110_000, to: minute - 70_000 }])
  })
})

describe('speed gaps', () => {
  beforeEach(() => {
    speedHistory.length = 0
    speedGaps.length = 0
  })

  it('breaks the line at a recorded outage but not at normal cadence', () => {
    const now = Date.now()
    const history = [now - 240_000, now - 238_000, now - 60_000, now - 58_000].map(at => ({ at, rx: 1, tx: 1 }))
    recordSpeedGap(now - 238_000, now - 60_000)
    expect(speedSegments(history).map(run => run.length)).toEqual([2, 2])
    expect(speedSegments(history, [])).toHaveLength(1)
  })

  it('joins the live sample to a stored window whose last point is minutes old', () => {
    const minute = Math.floor(Date.now() / SPEED_BUCKET) * SPEED_BUCKET
    const now = minute + 30_000
    // The live feed is already here when the seed arrives; the server's gap
    // ends just before that sample because its query ran earlier.
    sample([speedNode('a', 99, 9)], now)
    const points = [0, 1, 2, 3].map((i) => ({ ts: minute - (5 - i) * SPEED_BUCKET, rx: 10 + i, tx: 1 }))
    seedSpeedHistory([{ id: 'a', points }], [{ from: minute - 90_000, to: now - 1_000 }], now)
    expect(speedSegments(throughput(['a'])).map((run) => run.length)).toEqual([5])
  })

  it('merges an outage that extends a previous one and trims with the window', () => {
    const now = Date.now()
    recordSpeedGap(now - 700_000, now - 650_000)
    recordSpeedGap(now - 660_000, now - 620_000)
    expect(speedGaps).toEqual([{ from: now - 700_000, to: now - 620_000 }])
    seedSpeedHistory([], [], now)
    expect(speedGaps).toHaveLength(0)
  })

  it('splits when a hole boundary lands seconds inside the neighbouring samples', () => {
    const now = Date.now()
    const minute = Math.floor(now / 60_000) * 60_000
    const history = [minute - 420_000, minute - 360_000, minute - 180_000, minute - 120_000].map(at => ({ at, rx: 1, tx: 1 }))
    recordSpeedGap(minute - 360_000 + 66_000, minute - 180_000 + 6_000)
    expect(speedSegments(history).map(run => run.length)).toEqual([2, 2])
  })

  it('does not break the line for a handshake-length disconnect', () => {
    const now = Date.now()
    recordSpeedGap(now - 2_000, now - 500)
    expect(speedGaps).toHaveLength(0)
    const history = [now - 60_000, now - 2_000, now].map(at => ({ at, rx: 1, tx: 1 }))
    expect(speedSegments(history)).toHaveLength(1)
  })

  it('keeps a stored hole seeded after a live outage was recorded', () => {
    const now = Date.now()
    recordSpeedGap(now - 40_000, now - 1_000)
    seedSpeedHistory([], [{ from: now - 300_000, to: now - 120_000 }], now)
    expect(speedGaps).toEqual([
      { from: now - 300_000, to: now - 120_000 },
      { from: now - 40_000, to: now - 1_000 },
    ])
    const history = [now - 360_000, now - 300_000, now - 120_000, now - 60_000, now].map(at => ({ at, rx: 1, tx: 1 }))
    expect(speedSegments(history).map(run => run.length)).toEqual([2, 2, 1])
  })

  it('clears a startup outage the stored seeds cover, but keeps holes and later outages', () => {
    const minute = Math.floor(Date.now() / SPEED_BUCKET) * SPEED_BUCKET
    const now = minute + 50_000
    sample([speedNode('a', 4, 4)], minute + 10_000)
    recordSpeedGap(minute - 90_000, minute - 50_000)
    // Covered by a seed point the live feed superseded: still proof of data.
    recordSpeedGap(minute + 11_000, minute + 45_000)
    seedSpeedHistory([
      { id: 'a', points: [minute - 300_000, minute - 120_000, minute - 60_000, minute + 20_000].map(ts => ({ ts, rx: 1, tx: 1 })) },
    ], [{ from: minute - 240_000, to: minute - 180_000 }], now)
    recordSpeedGap(minute + 55_000, minute + 90_000)
    expect(speedGaps).toEqual([
      { from: minute - 240_000, to: minute - 180_000 },
      { from: minute + 55_000, to: minute + 90_000 },
    ])
  })
})
