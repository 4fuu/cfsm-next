// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG } from '../../../test/fixtures.ts'
import type { HydrationState } from '../document.tsx'
import { startLiveUpdates } from '../live-dom.ts'

class FakeWebSocket {
  static OPEN = 1
  static CLOSED = 3
  static instances: FakeWebSocket[] = []
  readyState = 0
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
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('applies snapshots, incremental samples and presence without full hydration', async () => {
    const server = { ...FIXTURE_SERVERS[0]!, id: 'node', last_seen_ts: Date.now(), is_online: true }
    const state: HydrationState = { config: FIXTURE_SITE_CONFIG, servers: [server], route: { id: null, tab: 'resources' }, now: Date.now(), lang: 'zh' }
    const controller = startLiveUpdates(state)
    const socket = FakeWebSocket.instances[0]!
    expect(socket).toBeDefined()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    socket.open()
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: true })
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: false })
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: true })
    expect(document.querySelector('[data-live="load"]')?.textContent).toBe('负载 0.24 0.14 0.10')
    expect(document.querySelector('[data-live="cpu"]')?.textContent).toBe('2.5 %')

    socket.message({ type: 'batchUpdate', updates: [{ serverId: 'node', samples: [{ ts: Date.now(), data: { cpu: 42, net_in_speed: 2_097_152, is_online: true } }] }] })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(document.querySelector('[data-live="cpu"]')?.textContent).toBe('42 %')
    expect(document.querySelector('[data-live="net-rx"]')?.textContent).toBe('2.0 MB/s')

    socket.message({ type: 'presence', servers: [{ id: 'node', online: false, lastSeenTs: Date.now() - 600_000 }] })
    expect(document.querySelector('[data-live="status-word"]')?.textContent).toBe('离线')
    expect(document.querySelector('[data-node]')?.getAttribute('data-stale')).toBe('true')
    controller.close()
  })
})
