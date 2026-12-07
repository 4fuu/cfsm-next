import { describe, expect, it } from 'vitest'

import { FIXTURE_SERVERS, fixtureHistory } from '../../../test/fixtures.ts'
import type { SiteConfig } from '../glyphscape/types/cfsm.ts'
import { renderStatusPage } from '../server-impl.tsx'

const config: SiteConfig = {
  version: '0.1.0',
  is_public: true,
  authorization: false,
  turnstile_enabled: false,
  turnstile_site_key: '',
  site_title: 'Glyphscape Monitor',
  default_language: 'zh',
  theme_options: { show_summary: true, show_globe: true, show_toolbar: true, show_groups: true, color_mode: 'light', pond: false },
  verified: false,
  turnstile_verified: null,
  frontend_ws_timeout_minutes: 0,
  long_history_points: 120,
  latency_window: { points: 20, hours: 2 },
}

function renderedRoot(html: string): string {
  const root = html.match(/<div id="root">([\s\S]*?)<\/div><script type="application\/json"/)
  if (!root) throw new Error('Rendered root not found')
  return root[1] ?? ''
}

describe('server-rendered status page', () => {
  it('puts every node card in the first HTML response', async () => {
    const html = await renderStatusPage({
      config,
      servers: FIXTURE_SERVERS,
      now: Math.max(...FIXTURE_SERVERS.map((server) => server.last_updated)),
      lang: 'zh',
      route: { id: null, tab: 'resources' },
      css: '',
    })
    const root = renderedRoot(html)
    for (const server of FIXTURE_SERVERS) expect(root).toContain(server.name)
    expect(root.match(/data-node=/g) ?? []).toHaveLength(FIXTURE_SERVERS.length)
    expect(root).toMatch(/9\.3(?:<\/span>)?<span[^>]*>MB\/s/)
    expect(root).toMatch(/7\.3(?:<\/span>)?<span[^>]*>MB\/s/)
    expect(root).toContain('grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4')
    expect(root).not.toContain('sm:grid-cols-3 xl:grid-cols-3')
    expect(root).not.toContain('h-72')
  })

  it('renders the empty fleet without skeletons', async () => {
    const html = await renderStatusPage({ config, servers: [], now: Date.now(), lang: 'zh', route: { id: null, tab: 'resources' }, css: '' })
    const root = renderedRoot(html)
    expect(root).toContain('还没有节点')
    expect(root).not.toContain('h-72')
  })

  it('renders an offline node as offline', async () => {
    const offline = { ...FIXTURE_SERVERS[0]!, is_online: false, last_seen_ts: Date.now() - 3_600_000 }
    const html = await renderStatusPage({ config, servers: [offline], now: Date.now(), lang: 'zh', route: { id: null, tab: 'resources' }, css: '' })
    const root = renderedRoot(html)
    expect(root).toContain('离线')
    expect(root).toContain(offline.name)
  })

  it('escapes untrusted names and titles', async () => {
    const dangerous = '<img src=x onerror=alert(1)>'
    const html = await renderStatusPage({
      config: { ...config, site_title: dangerous },
      servers: [{ ...FIXTURE_SERVERS[0]!, name: dangerous }],
      now: Date.now(),
      lang: 'zh',
      route: { id: null, tab: 'resources' },
      css: '',
    })
    expect(html).not.toContain(dangerous)
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('server-renders the selected latency variants instead of placeholders', async () => {
    for (const pingStyle of ['chart', 'compact'] as const) {
      const html = await renderStatusPage({
        config: { ...config, theme_options: { ...config.theme_options, ping_style: pingStyle, empty_ping_mode: 'info' } },
        servers: FIXTURE_SERVERS,
        now: Date.now(),
        lang: 'zh',
        route: { id: null, tab: 'resources' },
        css: '',
      })
      const root = renderedRoot(html)
      expect(root).not.toMatch(/<div class="min-w-0" style="min-height:[^"]*" aria-hidden="true">/)
      if (pingStyle === 'chart') expect(root).toContain('三网延迟迷你折线图')
      else expect(root).toContain('实时延迟')
    }
  })

  it('inlines the active locale so hydration needs no locale request', async () => {
    const html = await renderStatusPage({ config, servers: [], now: Date.now(), lang: 'en', route: { id: null, tab: 'resources' }, css: '' })
    expect(html).toContain('"locale":{"1 年":"1 year"')
  })

  it('preloads only the subset faces the locale needs', async () => {
    const zh = await renderStatusPage({ config, servers: [], now: Date.now(), lang: 'zh', route: { id: null, tab: 'resources' }, css: '' })
    expect(zh).toContain('href="/fonts/geist-mono-subset.woff2" as="font"')
    expect(zh).not.toContain('geist-sans-subset.woff2')
    const en = await renderStatusPage({ config, servers: [], now: Date.now(), lang: 'en', route: { id: null, tab: 'resources' }, css: '' })
    expect(en).toContain('href="/fonts/geist-sans-subset.woff2" as="font"')
    expect(en).toContain('rel="modulepreload" href="/assets/app.js"')
  })

  it('resolves the first-paint theme from the site default and exposes globe mount data', async () => {
    const html = await renderStatusPage({
      config: { ...config, theme_options: { ...config.theme_options, color_mode: 'dark' } },
      servers: FIXTURE_SERVERS,
      now: Date.now(),
      lang: 'zh',
      route: { id: null, tab: 'resources' },
      css: '',
    })
    expect(html).toContain('data-theme="dark"')
    expect(html).toContain('c=r.dataset.theme||"auto"')
    expect(html).not.toContain('glyphscape:mode')
    expect(html).toContain('id="globe-root"')
    expect(html).toContain('data-markers="[{&quot;code&quot;:&quot;US&quot;')
  })

  it('server-renders detail charts and every history range', async () => {
    const server = FIXTURE_SERVERS[0]!
    const html = await renderStatusPage({
      config,
      servers: [server],
      now: Date.now(),
      lang: 'zh',
      route: { id: server.id, tab: 'resources' },
      history: fixtureHistory(server.id, 1, 300_000),
      css: '',
    })
    const root = renderedRoot(html)
    expect(root).toContain(server.name)
    expect(root).toContain('node-charts')
    expect(root).toContain('5 分钟平均值')
    expect(root).toContain('>5y</button>')
    expect(root.match(/<svg/g)?.length ?? 0).toBeGreaterThanOrEqual(5)
    expect(html).toContain('/assets/detail.js')
  })
})
