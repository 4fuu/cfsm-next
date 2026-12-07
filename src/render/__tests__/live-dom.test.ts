// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG } from '../../../test/fixtures.ts'
import type { HydrationState } from '../document.tsx'
import { startLiveUpdates } from '../live-dom.ts'

class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: FakeWebSocket[] = []
  readyState = FakeWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  sent: string[] = []

  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.()
  }

  message(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

describe('live DOM updates', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', clearTimeout)
    document.body.innerHTML = '<div id="root"><div data-node="node"><span data-live="status-word"></span><span data-live="cpu"></span><span data-live="load"></span><span data-live="net-rx"></span></div><span data-live="hero-online"></span></div><script id="cfsm-initial" type="application/json"></script>'
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('applies snapshots, incremental samples and presence without full hydration', async () => {
    const now = Date.now()
    const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now)
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: now, is_online: true }
    const state: HydrationState = { config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now, lang: 'zh' }
    const controller = startLiveUpdates(state)
    const socket = FakeWebSocket.instances[0]!
    expect(socket).toBeDefined()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    socket.open()
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: true })
    const subscriptions = () => socket.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === 'subscribe').length
    const initialSubscriptions = subscriptions()
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: false })
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: true })
    expect(subscriptions()).toBeGreaterThan(initialSubscriptions)
    expect(document.querySelector('[data-live="load"]')?.textContent).toBe('负载 0.24 0.14 0.10')
    expect(document.querySelector('[data-live="cpu"]')?.textContent).toBe('2.5 %')

    socket.message({ type: 'batchUpdate', updates: [{ serverId: 'node', samples: [{ ts: now, data: { cpu: 42, net_in_speed: 2_097_152, is_online: true } }] }] })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(document.querySelector('[data-live="cpu"]')?.textContent).toBe('42 %')
    expect(document.querySelector('[data-live="net-rx"]')?.textContent).toBe('2.0 MB/s')

    dateNow.mockReturnValue(now + 600_000)
    socket.message({ type: 'presence', servers: [{ id: 'node', online: false, lastSeenTs: now }] })
    expect(document.querySelector('[data-live="status-word"]')?.textContent).toBe('离线')
    expect(document.querySelector('[data-node]')?.getAttribute('data-stale')).toBe('true')
    controller.close()
  })

  it('ignores stale offline snapshots, samples and presence', () => {
    const now = Date.now()
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: now, is_online: true }
    const controller = startLiveUpdates({ config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now, lang: 'zh' })
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    socket.message({ type: 'snapshot', ts: now, servers: [server] })
    socket.message({ type: 'snapshot', ts: now, servers: [{ ...server, cpu: 0, last_seen_ts: 0, is_online: false }] })
    socket.message({ type: 'batchUpdate', updates: [{ serverId: 'node', samples: [{ ts: now - 1, data: { cpu: 0, last_seen_ts: now - 1, is_online: false } }] }] })
    socket.message({ type: 'presence', ts: now, servers: [{ id: 'node', online: false, lastSeenTs: now - 1 }] })
    expect(controller.servers()[0]?.last_seen_ts).toBe(now)
    expect(controller.servers()[0]?.cpu).toBe(server.cpu)
    expect(document.querySelector('[data-live="status-word"]')?.textContent).toBe('在线')
    controller.close()
  })

  it('replaces a closed socket and resubscribes when the page becomes visible', () => {
    const now = Date.now()
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: now, is_online: true }
    const controller = startLiveUpdates({ config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now, lang: 'zh' })
    const first = FakeWebSocket.instances[0]!
    first.open()
    first.readyState = FakeWebSocket.CLOSED
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(FakeWebSocket.instances).toHaveLength(2)
    const second = FakeWebSocket.instances[1]!
    second.open()
    expect(second.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'subscribe', scope: 'all', ids: ['node'] })
    expect(second.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: true })
    visibility.mockRestore()
    controller.close()
  })

  it('closes on pagehide and reconnects on a persisted pageshow', () => {
    const now = Date.now()
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: now, is_online: true }
    const controller = startLiveUpdates({ config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now, lang: 'zh' })
    const first = FakeWebSocket.instances[0]!
    first.open()
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    expect(first.readyState).toBe(FakeWebSocket.CLOSED)
    expect(FakeWebSocket.instances).toHaveLength(1)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    expect(FakeWebSocket.instances).toHaveLength(2)
    controller.close()
  })

  it('recovers from Chrome freeze and resume without marking nodes offline', () => {
    const now = Date.now()
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: now, is_online: true }
    const controller = startLiveUpdates({ config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now, lang: 'zh' })
    const first = FakeWebSocket.instances[0]!
    first.open()
    document.dispatchEvent(new Event('freeze'))
    expect(first.readyState).toBe(FakeWebSocket.CLOSED)
    expect(document.querySelector('[data-live="status-word"]')?.textContent).toBe('在线')
    document.dispatchEvent(new Event('resume'))
    expect(FakeWebSocket.instances).toHaveLength(2)
    controller.close()
  })

  it('uses the heartbeat as a watchdog when a restore event is missed', () => {
    vi.useFakeTimers()
    const now = Date.now()
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: now, is_online: true }
    const controller = startLiveUpdates({ config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now, lang: 'zh' })
    const first = FakeWebSocket.instances[0]!
    first.open()
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    expect(first.readyState).toBe(FakeWebSocket.CLOSED)
    vi.advanceTimersByTime(5000)
    expect(FakeWebSocket.instances).toHaveLength(2)
    controller.close()
  })

  it('reconnects after a heartbeat timeout without changing node health', () => {
    vi.useFakeTimers()
    const now = Date.now()
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: now, is_online: true }
    const controller = startLiveUpdates({ config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now, lang: 'zh' })
    const first = FakeWebSocket.instances[0]!
    first.open()
    vi.advanceTimersByTime(16_000)
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(document.querySelector('[data-live="status-word"]')?.textContent).toBe('在线')
    controller.close()
  })
})
