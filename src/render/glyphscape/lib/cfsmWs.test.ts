// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FIXTURE_SERVERS } from '../../../../test/fixtures.ts'
import { CfsmWsManager } from './cfsmWs.ts'

class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: FakeWebSocket[] = []
  readyState = FakeWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number; wasClean: boolean }) => void) | null = null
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

  close(code = 1000) {
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({ code, wasClean: code === 1000 })
  }

  message(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

const managers: CfsmWsManager[] = []

function startManager() {
  const callbacks = {
    onBatchFlush: vi.fn(),
    onTimeoutReached: vi.fn(),
    onVisibilityRestored: vi.fn(),
    onStatusChange: vi.fn()
  }
  const manager = new CfsmWsManager(callbacks)
  managers.push(manager)
  manager.start([{ baseUrl: '', scope: 'all', ids: ['node'] }])
  callbacks.onStatusChange.mockClear()
  return { manager, callbacks, socket: FakeWebSocket.instances[0]! }
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeWebSocket.instances = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})

afterEach(() => {
  for (const manager of managers.splice(0)) manager.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('browser WebSocket recovery', () => {
  it('replaces a closed socket still held by the manager on visibility restore', () => {
    const { socket } = startManager()
    socket.open()
    socket.readyState = FakeWebSocket.CLOSED
    document.dispatchEvent(new Event('visibilitychange'))
    expect(FakeWebSocket.instances).toHaveLength(2)
    const replacement = FakeWebSocket.instances[1]!
    replacement.open()
    expect(replacement.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'subscribe', scope: 'all', ids: ['node'] })
  })

  it('resubscribes an open socket and restores active reporting', () => {
    const { socket } = startManager()
    socket.open()
    const subscriptions = () => socket.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === 'subscribe').length
    const before = subscriptions()
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: false })
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(subscriptions()).toBeGreaterThan(before)
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'activity', active: true })
  })

  it('applies a buffered push on the next animation frame, not on a poll interval', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'] })
    const { socket, callbacks } = startManager()
    socket.open()
    const now = Date.now()
    socket.message({ type: 'batchUpdate', ts: now, updates: [{ serverId: 'node', samples: [{ ts: now, data: { cpu: 42 } }] }] })
    vi.advanceTimersByTime(20)
    expect(callbacks.onBatchFlush).toHaveBeenCalledTimes(1)
    expect(callbacks.onBatchFlush.mock.calls[0]![1].get('node')).toMatchObject({ cpu: 42 })
  })

  it('does not let stale snapshots, samples or presence overwrite newer agent state', () => {
    const now = Date.now()
    const { socket, callbacks } = startManager()
    socket.open()
    const fresh = { ...FIXTURE_SERVERS[0]!, id: 'node', cpu: 55, last_updated: now, last_seen_ts: now, is_online: true }
    socket.message({ type: 'snapshot', ts: now, servers: [fresh] })
    vi.advanceTimersByTime(1000)
    expect(callbacks.onBatchFlush).toHaveBeenCalledTimes(1)
    const merged = callbacks.onBatchFlush.mock.calls[0]![1].get('node')
    expect(merged).toMatchObject({ cpu: 55, last_seen_ts: now, is_online: true })

    socket.message({ type: 'snapshot', ts: now, servers: [{ ...fresh, cpu: 0, last_seen_ts: now - 1, is_online: false }] })
    socket.message({ type: 'snapshot', ts: now, servers: [{ ...fresh, cpu: 0, last_seen_ts: 0, is_online: false }] })
    socket.message({ type: 'presence', ts: now, servers: [{ id: 'node', online: false, lastSeenTs: now - 1 }] })
    socket.message({ type: 'batchUpdate', ts: now, updates: [{ serverId: 'node', samples: [{ ts: now - 1, data: { cpu: 0, last_seen_ts: now - 1, is_online: false } }] }] })
    vi.advanceTimersByTime(1000)
    expect(callbacks.onBatchFlush).toHaveBeenCalledTimes(1)
  })

  it('reconnects after an unclean close without publishing node offline state', () => {
    const { socket, callbacks } = startManager()
    socket.open()
    socket.close(1006)
    expect(callbacks.onStatusChange).toHaveBeenLastCalledWith(false)
    expect(callbacks.onBatchFlush).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2000)
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('does not reconnect a healthy idle socket before its ping is answered', () => {
    const { socket } = startManager()
    socket.open()
    vi.advanceTimersByTime(15_000)
    expect(socket.sent.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'ping', ts: expect.any(Number) })
    socket.message({ type: 'pong', ts: Date.now() })
    vi.advanceTimersByTime(30_000)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('closes on pagehide and reconnects on persisted pageshow', () => {
    const { socket } = startManager()
    socket.open()
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
    expect(FakeWebSocket.instances).toHaveLength(1)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('recovers on pageshow even when persisted is false', () => {
    const { socket } = startManager()
    socket.open()
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }))
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('uses the heartbeat as a watchdog when a restore event is missed', () => {
    const { socket } = startManager()
    socket.open()
    window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
    vi.advanceTimersByTime(15_000)
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('recovers from Chrome freeze and resume', () => {
    const { socket } = startManager()
    socket.open()
    document.dispatchEvent(new Event('freeze'))
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED)
    document.dispatchEvent(new Event('resume'))
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('coalesces simultaneous recovery events and reconciles once more after three seconds', () => {
    const { socket, callbacks } = startManager()
    socket.open()
    callbacks.onVisibilityRestored.mockClear()
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(callbacks.onVisibilityRestored).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(3000)
    expect(callbacks.onVisibilityRestored).toHaveBeenCalledTimes(2)
  })
})
