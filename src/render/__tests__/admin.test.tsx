import { describe, expect, it } from 'vitest'

import { FIXTURE_SERVERS } from '../../../test/fixtures.ts'
import { buildAdminPageState } from '../admin-state-impl.ts'
import { renderAdminPage } from '../admin-server-impl.tsx'

const settings = {
  site_title: 'Admin title',
  username: 'admin',
  turnstile_enabled: 'false',
  turnstile_site_key: '',
  theme_options: {},
  turnstile_secret_key: 'never-inline-this',
  cloudflare_token: 'never-inline-this-either',
}

describe('admin server rendering', () => {
  it('renders the login without private settings or an API secret', async () => {
    const state = buildAdminPageState({
      settings,
      servers: [],
      authenticated: false,
      expired: false,
      lang: 'en',
      host: 'status.example.test',
      now: 1,
      version: 'test',
    })
    const html = await renderAdminPage(state, '')
    expect(html).toContain('Admin title')
    expect(html).toContain('type="password"')
    expect(html).not.toContain('never-inline-this')
    expect(html).not.toContain('apiSecret')
  })

  it('masks the API secret in authenticated HTML and hydration state', async () => {
    const state = buildAdminPageState({
      settings,
      servers: [FIXTURE_SERVERS[0]!],
      authenticated: true,
      expired: false,
      lang: 'en',
      host: 'status.example.test',
      now: 1,
      apiSecret: 'authenticated-only-secret',
      version: 'test',
    })
    const html = await renderAdminPage(state, '')
    expect(html).not.toContain('authenticated-only-secret')
    expect(html).toContain("-secret='••••••••'")
    expect(html).toContain('Reveal secret')
    expect(html).toContain('/assets/admin.js')
  })
})
