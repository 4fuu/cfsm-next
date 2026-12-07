import { describe, expect, it } from 'vitest'
import render from 'preact-render-to-string'

import { AdminApp } from './AdminApp.tsx'
import { ADMIN_DEMO_STATES } from './fixtures.ts'
import { t } from './i18n.ts'
import type { Lang } from './types.ts'

function markup(name: string, lang: Lang = 'en'): string {
  const state = ADMIN_DEMO_STATES[name]
  if (!state) throw new Error(`Missing demo state ${name}`)
  return render(<AdminApp state={{ ...state, lang }} />)
}

describe('admin server rendering', () => {
  it('renders login without browser globals', () => {
    const html = markup('login')
    expect(html).toContain('name="username"')
    expect(html).toContain('name="password"')
    expect(html).toContain('type="password"')
    expect(html).toContain('Admin')
    expect(html).not.toContain('<html')
  })

  it('renders wrong password and session-expired errors', () => {
    const wrong = markup('wrong-password')
    expect(wrong).toContain('role="alert"')
    expect(wrong).toContain('Wrong username or password.')
    const expired = markup('session-expired')
    expect(expired).toContain('Session expired')
    expect(expired).toContain('name="password"')
  })

  it('renders forbidden', () => {
    const html = markup('forbidden')
    expect(html).toContain('Access denied')
    expect(html).toContain('role="alert"')
  })

  it('renders the server table and the full update URL', () => {
    const html = markup('servers')
    expect(html).toContain('<table')
    expect(html).toContain('Hong Kong 01')
    expect(html).toContain('Singapore 02')
    expect(html).toContain("-url='https://status.example.com/update'")
    expect(html).toContain("-secret='••••••••'")
    expect(html).not.toContain('demo-secret')
    expect(html).toContain('Reveal secret')
    expect(html).toContain('Online')
    expect(html).toContain('Offline')
  })

  it('renders the empty server state', () => {
    const html = markup('empty')
    expect(html).toContain('No servers yet')
    expect(html).toContain('Add the first server')
  })

  it('renders the add form on its first view and the edit form with its install command', () => {
    const add = markup('add')
    expect(add).toContain('Add server')
    expect(add).toContain('name="name"')
    expect(add).toContain('role="tablist"')
    expect(add).toContain('id="tab-agent"')
    expect(add).toContain('aria-controls="panel-agent"')
    expect(add).not.toContain('name="collect_interval"')
    const edit = markup('edit')
    expect(edit).toContain('Edit server · Hong Kong 01')
    expect(edit).toContain('value="Hong Kong 01"')
    expect(edit).toContain("-url='https://status.example.com/update'")
    expect(edit).toContain("-secret='••••••••'")
    expect(edit).not.toContain('demo-secret')
  })

  it('renders a field validation error beside its input', () => {
    const html = markup('field-error')
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain('aria-describedby="field-name-error"')
    expect(html).toContain('Name is required and must be 100 characters or fewer.')
  })

  it('renders settings saved and save failed', () => {
    const saved = markup('settings-saved')
    expect(saved).toContain('role="status"')
    expect(saved).toContain('Settings saved.')
    expect(saved).toContain('name="site_title"')
    const failed = markup('save-failed')
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('Could not save.')
  })

  it('gives a switch to what is on or off and a radio group to what has a few choices', () => {
    const html = markup('settings-saved')
    expect(html).toContain('name="is_public" type="button" role="switch" aria-checked="true"')
    expect(html).toContain('name="default_language"')
    expect(html).toContain('role="radiogroup"')
    expect(html).not.toContain('<select id="field-is_public"')
    expect(html).toContain('disabled')
    expect(markup('usage')).toContain('No unsaved changes')
  })

  it('renders the notification channels, with the webhook fields only when it is on', () => {
    const sent = markup('notification-sent')
    expect(sent).toContain('role="status"')
    expect(sent).toContain('Test notification sent.')
    expect(sent).toContain('name="notification_webhook_url"')
    expect(sent).toContain('name="tg_bot_token" type="password"')
    const failed = markup('notification-failed')
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('Test notification failed.')
    expect(failed).toContain('Webhook returned 500')
    const off = markup('notifications')
    expect(off).toContain('Enable webhook')
    expect(off).not.toContain('name="notification_webhook_url"')
  })

  it('renders import and export with a preview of what is not there yet', () => {
    const html = markup('transfer')
    expect(html).toContain('Export')
    expect(html).toContain('2 servers right now.')
    expect(html).toContain('Nothing to import yet.')
    expect(html).toContain('disabled')
  })

  it('renders the usage page without a result', () => {
    const html = markup('usage')
    expect(html).toContain('Cloudflare Account ID')
    expect(html).toContain('No usage queried yet.')
  })

  it('renders the destructive confirmation as a modal dialog', () => {
    const html = markup('destructive-confirmation')
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('Delete server?')
    expect(html).toContain('Singapore 02')
    expect(html).toContain('Delete permanently')
  })

  it('renders every state in all three locales without missing labels', () => {
    for (const lang of ['zh', 'zh-TW', 'en'] as const) {
      for (const name of Object.keys(ADMIN_DEMO_STATES)) {
        const html = markup(name, lang)
        expect(html, `${name}/${lang}`).not.toContain('undefined')
        expect(html, `${name}/${lang}`).toContain(t(lang, 'admin'))
      }
    }
    expect(t('zh', 'admin')).toBe('管理后台')
    expect(t('zh-TW', 'admin')).toBe('管理後台')
    expect(t('en', 'admin')).toBe('Admin')
  })

  it('is deterministic across server renders', () => {
    for (const name of Object.keys(ADMIN_DEMO_STATES)) {
      expect(markup(name)).toBe(markup(name))
    }
  })
})
