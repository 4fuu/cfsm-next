// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'

import type { LiveServer } from '../../shared/types.ts'
import { useLiveServers } from './live.ts'

class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: FakeWebSocket[] = []
  readyState = FakeWebSocket.CONNECTING
  sent: string[] = []
  private listeners = new Map<string, Array<() => void>>()

  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
    for (const listener of this.listeners.get('open') ?? []) listener()
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED
  }
}

function Console() {
  useLiveServers(true, [] as LiveServer[])
  return null
}

// Effects run after paint, so a render settles before its socket exists.
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

describe('admin live socket', () => {
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    document.body.innerHTML = '<div id="console"></div>'
  })

  afterEach(async () => {
    render(null, document.getElementById('console')!)
    await settle()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('reports the console tab becoming hidden and visible again', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    render(<Console />, document.getElementById('console')!)
    await settle()
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    const activity = () => socket.sent.map((frame) => JSON.parse(frame)).filter((frame) => frame.type === 'activity')
    expect(activity()).toEqual([{ type: 'activity', active: true }])
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(activity()).toEqual([{ type: 'activity', active: true }, { type: 'activity', active: false }])
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(activity()).toEqual([{ type: 'activity', active: true }, { type: 'activity', active: false }, { type: 'activity', active: true }])
  })

  it('stops reporting its visibility once the console unmounts', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const container = document.getElementById('console')!
    render(<Console />, container)
    await settle()
    const socket = FakeWebSocket.instances[0]!
    socket.open()
    render(null, container)
    await settle()
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(socket.sent.map((frame) => JSON.parse(frame))).toEqual([{ type: 'subscribe', scope: 'all' }, { type: 'activity', active: true }])
  })
})
