// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import render from 'preact-render-to-string'
import { hydrateRoot } from 'preact/compat/client'

import { AdminApp } from './AdminApp.tsx'
import { ADMIN_DEMO_STATES } from './fixtures.ts'

describe('admin hydration', () => {
  it('does not put the API secret in the console DOM before reveal', async () => {
    const state = { ...ADMIN_DEMO_STATES.servers!, lang: 'en' as const, apiSecret: undefined }
    const html = render(<AdminApp state={state} />)
    document.body.innerHTML = `<div id="root">${html}</div>`
    const root = document.getElementById('root')!
    hydrateRoot(root, <AdminApp state={state} />)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(document.body.textContent).not.toContain('demo-secret')
    expect(document.querySelector('pre')?.textContent).toContain("-secret='••••••••'")
    expect(document.body.textContent).toContain('Reveal secret')
  })
})
