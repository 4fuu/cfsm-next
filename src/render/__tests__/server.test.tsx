import { createElement } from 'preact'
import { describe, expect, it, vi } from 'vitest'

import { FIXTURE_SERVERS } from '../../../test/fixtures.ts'
import type { SiteConfig } from '../glyphscape/types/cfsm.ts'
import { renderStatusPage } from '../server-impl.tsx'

vi.mock('lucide-react', () => ({
  SlidersHorizontal: (props: Record<string, unknown>) => createElement('svg', props),
}))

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
    expect(root).not.toContain('h-72')
  })
})
