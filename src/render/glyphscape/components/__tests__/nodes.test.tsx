import { createElement as h } from 'preact/compat'
import renderToString from 'preact-render-to-string'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CardPing, PingConfig, preloadPingVariant, type PingLayout, type PingSettings, type PingStyle } from '../CardPing'
import { NodeCard } from '../NodeCard'
import { NodeTable } from '../NodeTable'
import { Flag } from '../Flag'
import { BUILT_IN } from '../../lib/rates'
import { liveServerToNode } from '../../lib/live'
import { FIXTURE_SERVERS, withOffline } from '../../../../../test/fixtures'

const settings = (patch: Partial<PingSettings> = {}): PingSettings => ({
  show: true,
  probes: '',
  layout: 'rows',
  hours: 2,
  style: 'blocks',
  emptyMode: 'compact',
  ghostLines: 3,
  ...patch,
})

const ping = (node: ReturnType<typeof liveServerToNode>, patch: Partial<PingSettings> = {}) =>
  h(PingConfig.Provider, { value: settings(patch) }, h(CardPing, { node }))

const card = (node: ReturnType<typeof liveServerToNode>) =>
  h(NodeCard, { node, price: true, remarks: true, rates: BUILT_IN, primary: 'CNY', onOpen: () => {} })

const count = (text: string, needle: string) => text.split(needle).length - 1

const offlineNode = (id: string) => liveServerToNode(withOffline(id).find((server) => server.id === id)!)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(FIXTURE_SERVERS[0]!.last_updated + 1_000))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('node card SSR markup', () => {
  it('maps Taiwan to the CN flag and hides unknown flag codes', () => {
    expect(renderToString(h(Flag, { code: 'TW' }))).toContain('src="/flags/cn.svg"')
    expect(renderToString(h(Flag, { code: 'ZZ' }))).toBe('')
  })

  it('renders the online head, metrics, throughput, latency blocks and per-file icons', () => {
    const node = liveServerToNode(FIXTURE_SERVERS[0]!)
    const html = renderToString(card(node))

    expect(html).toContain('us-la-2')
    expect(html).toContain('在线')
    expect(html).toContain('CPU 1 核')
    expect(html).toContain('内存')
    expect(html).toContain('硬盘')
    expect(html).toContain('流量')
    expect(html).toContain('累计')
    expect(html).toContain('电信 延迟色块')
    expect(count(html, '延迟色块')).toBe(3)
    expect(html).toContain('src="/flags/us.svg"')
    expect(html).toContain('src="/os-icons/os-ubuntu.svg"')
    expect(html).not.toContain('node-icons.svg')
  })

  it('renders the offline veil and keeps the blurred figures inert', () => {
    const node = offlineNode(FIXTURE_SERVERS[0]!.id)
    const html = renderToString(card(node))

    expect(html).toContain('us-la-2')
    expect(html).toContain('离线')
    expect(html).toContain('最后上报')
    expect(html).toContain('inert')
    expect(html).toContain('blur-[4px]')
    expect(html).toContain('grayscale')
    expect(html).toContain('opacity-45')
  })

  it('renders every empty-probe mode, including the offline traffic message', async () => {
    const online = liveServerToNode(FIXTURE_SERVERS[0]!)
    const server = { ...online.cfsmServer }
    for (const key of ['ping_ct', 'ping_cu', 'ping_cm', 'ping_bd', 'ping_node_1', 'ping_node_2', 'ping_node_3', 'ping_node_4', 'loss_ct', 'loss_cu', 'loss_cm', 'loss_bd', 'loss_node_1', 'loss_node_2', 'loss_node_3', 'loss_node_4'] as const) {
      server[key] = false
    }
    const empty = { ...online, cfsmServer: server, cfsmPing: [], cfsmLoss: [], routes: [] }
    const offline = { ...empty, online: false }

    expect(renderToString(ping(empty, { emptyMode: 'compact' }))).toBe('')
    await preloadPingVariant('blocks', 'info')
    expect(renderToString(ping(empty, { emptyMode: 'info' }))).toContain('正在记录实时流量…')
    expect(renderToString(ping(offline, { emptyMode: 'info' }))).toContain('离线，暂无实时流量')
    const placeholder = renderToString(ping(empty, { emptyMode: 'placeholder' }))
    expect(placeholder).toContain('未配置三网监测')
    expect(count(placeholder, 'bg-foreground/[0.07]')).toBe(60)
  })
})

describe('latency styles and layouts', () => {
  const cases: Array<[PingStyle, PingLayout, string]> = [
    ['blocks', 'rows', '延迟色块'],
    ['blocks', 'grid', '延迟色块'],
    ['chart', 'rows', '三网延迟迷你折线图'],
    ['chart', 'grid', '三网延迟迷你折线图'],
    ['compact', 'rows', '实时延迟'],
    ['compact', 'grid', '实时延迟'],
  ]

  for (const [style, layout, marker] of cases) {
    it(`renders ${style} / ${layout}`, async () => {
      const node = liveServerToNode(FIXTURE_SERVERS[0]!)
      await preloadPingVariant(style, 'compact')
      const html = renderToString(ping(node, { style, layout }))

      expect(html).toContain(marker)
      expect(html).toContain('154')
      expect(html).toContain('175')
      expect(html).toContain('187')
      if (layout === 'grid') expect(html).toContain('grid-cols-2')
      else expect(html).not.toContain('grid-cols-2')
      if (style === 'blocks') expect(count(html, '延迟色块')).toBe(3)
      if (style === 'chart') {
        expect(count(html, '<path')).toBe(3)
        expect(html).toContain(`min-height:${layout === 'grid' ? 117 : 139}px`)
      }
      if (style === 'compact') {
        expect(html).toContain(`min-height:${layout === 'grid' ? 42 : 66}px`)
        expect(html).not.toContain('延迟色块')
        expect(html).not.toContain('三网延迟迷你折线图')
      }
    })
  }
})

describe('node table SSR markup', () => {
  it('renders headers, online and offline rows, metrics and latency cells', () => {
    const nodes = [liveServerToNode(FIXTURE_SERVERS[0]!), offlineNode(FIXTURE_SERVERS[1]!.id)]
    const html = renderToString(h(NodeTable, { nodes, price: true, ping: true, rates: BUILT_IN, primary: 'CNY', onOpen: () => {} }))

    expect(html).toContain('min-w-[72rem]')
    expect(html).toContain('节点')
    expect(html).toContain('状态')
    expect(html).toContain('CPU')
    expect(html).toContain('内存')
    expect(html).toContain('硬盘')
    expect(html).toContain('网速')
    expect(html).toContain('延迟')
    expect(html).toContain('本期流量')
    expect(html).toContain('价格 · 剩余')
    expect(html).toContain('us-la-2')
    expect(html).toContain('us-la-1')
    expect(html).toContain('在线')
    expect(html).toContain('离线')
    expect(html).toContain('151')
    expect(html).toContain('170')
    expect(html).toContain('191')
    expect(count(html, 'src="/flags/us.svg"')).toBe(2)
  })
})
