// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG } from '../../../../test/fixtures.ts'
import { useCfsmNodes } from './api.ts'
import { fetchAllServers, fetchServerDetail } from './cfsmApi.ts'
import { liveServerToNode, liveServerToServer } from './live.ts'

vi.mock('./cfsmApi.ts', () => ({
  fetchAllServers: vi.fn(),
  fetchServerDetail: vi.fn()
}))

let container: HTMLDivElement | null = null

beforeEach(() => {
  vi.stubGlobal('WebSocket', undefined)
  vi.mocked(fetchServerDetail).mockResolvedValue({ baseUrl: '', status: 200, data: undefined })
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
