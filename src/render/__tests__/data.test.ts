import { describe, expect, it } from 'vitest'

import { FIXTURE_SERVERS, fixtureHistory } from '../../../test/fixtures.ts'
import { HISTORY_RANGES } from '../../../src/shared/types.ts'
import { historyResponseToRows } from '../glyphscape/lib/cfsmApi.ts'
import { liveServerToServer } from '../glyphscape/lib/live.ts'
import { cfsmWindows } from '../glyphscape/lib/format.ts'
import { requestedLang } from '../server-impl.tsx'

describe('frontend data adapters', () => {
  it('passes the API ping, loss and latency windows through to the theme server shape', () => {
    const server = liveServerToServer(FIXTURE_SERVERS[0]!)
    expect(server.ping_ct).toBe(FIXTURE_SERVERS[0]!.ping_ct)
    expect(server.loss_ct).toBe(FIXTURE_SERVERS[0]!.loss_ct)
    expect(server.ping).toEqual(FIXTURE_SERVERS[0]!.ping)
    expect(server.loss).toEqual(FIXTURE_SERVERS[0]!.loss)
  })

  it('maps flattened history disk fields to the theme row shape', () => {
    const history = fixtureHistory('node', 1, 300_000)
    const rows = historyResponseToRows(history)
    expect(rows).toHaveLength(history.points.length)
    expect(rows[0]?.timestamp).toBe(history.points[0]?.ts)
    expect(rows[0]?.disk?.read_bps).toBe(history.points[0]?.disk_read_bps)
  })

  it('offers every shared history range', () => {
    expect(cfsmWindows(false).map((range) => range.hours)).toEqual(HISTORY_RANGES.map((range) => range.hours))
    expect(cfsmWindows(true).map((range) => range.hours)).toEqual(HISTORY_RANGES.map((range) => range.hours))
  })

  it('resolves explicit and accepted languages for server rendering', () => {
    expect(requestedLang(new Request('https://example.test/?lang=en'), 'zh')).toBe('en')
    expect(requestedLang(new Request('https://example.test/', { headers: { 'accept-language': 'zh-TW,zh;q=0.9' } }), 'auto')).toBe('zh-TW')
  })
})
