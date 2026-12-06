import { describe, expect, it } from 'vitest'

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

  it('includes the API secret only in authenticated HTML', async () => {
    const state = buildAdminPageState({
      settings,
      servers: [],
      authenticated: true,
      expired: false,
      lang: 'en',
      host: 'status.example.test',
      now: 1,
      apiSecret: 'authenticated-only-secret',
      version: 'test',
    })
    const html = await renderAdminPage(state, '')
    expect(html).toContain('authenticated-only-secret')
    expect(html).toContain('/assets/admin.js')
  })
})
