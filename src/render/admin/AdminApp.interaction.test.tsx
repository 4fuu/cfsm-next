// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'

import { AdminApp } from './AdminApp.tsx'
import { ADMIN_DEMO_STATES } from './fixtures.ts'
import type { AdminPageState, AdminSettings } from './types.ts'

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  readyState = 0
  constructor(public url: string) { FakeWebSocket.instances.push(this) }
  addEventListener() {}
  send() {}
  close() {}
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 20))

let requests: Array<Record<string, unknown>> = []
let stored: AdminSettings = {}

function reply(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

function open(name: string) {
  const container = document.createElement('div')
  document.body.append(container)
  const state = { ...ADMIN_DEMO_STATES[name]!, lang: 'en' as const }
  stored = { ...state.settings }
  render(<AdminApp state={state as AdminPageState} />, container)
  return container
}

const click = (element: Element | null) => element?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
const type = async (element: HTMLInputElement | null, value: string) => {
  if (!element) throw new Error('No input to type into')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}
const byText = (container: HTMLElement, selector: string, text: string) => [...container.querySelectorAll(selector)].find(element => element.textContent?.trim() === text) ?? null
const save = (container: HTMLElement) => byText(container, 'button', 'Save changes')
const bar = (container: HTMLElement) => container.querySelector('.sticky')?.textContent ?? ''

describe('admin console interaction', () => {
  beforeEach(() => {
    requests = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: { body?: string }) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      requests.push(payload)
      if (payload.action === 'save_settings') {
        stored = { ...stored, ...(payload.settings as AdminSettings) }
        return reply({ success: true })
      }
      if (payload.action === 'get_settings') return reply({ success: true, settings: stored })
      return reply({ success: true })
    }))
  })

  afterEach(() => {
    render(null, document.body.firstElementChild as Element)
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('saves only the setting that changed, and the page is clean again afterwards', async () => {
    const container = open('settings-saved')
    await settle()
    expect(save(container)?.hasAttribute('disabled')).toBe(true)
    click(container.querySelector('#field-is_public'))
    await settle()
    expect(bar(container)).toContain('1 unsaved change')
    expect(save(container)?.hasAttribute('disabled')).toBe(false)
    click(save(container))
    await settle()
    expect(requests[0]).toEqual({ action: 'save_settings', settings: { is_public: 'false' } })
    expect(requests[1]).toEqual({ action: 'get_settings' })
    expect(bar(container)).toContain('Settings saved.')
    expect(save(container)?.hasAttribute('disabled')).toBe(true)
    expect(container.querySelector('#field-is_public')?.getAttribute('aria-checked')).toBe('false')
  })

  it('asks before leaving with unsaved changes, and drops them when told to', async () => {
    const container = open('settings-saved')
    await settle()
    click(container.querySelector('#field-is_public'))
    await settle()
    click(byText(container, 'nav button', 'Servers'))
    await settle()
    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog?.textContent).toContain('Discard unsaved changes?')
    click(byText(container, '[role="dialog"] button', 'Discard and leave'))
    await settle()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    click(byText(container, 'nav button', 'Site settings'))
    await settle()
    expect(container.querySelector('#field-is_public')?.getAttribute('aria-checked')).toBe('true')
    expect(requests).toEqual([])
  })

  it('keeps the change when the reader stays', async () => {
    const container = open('settings-saved')
    await settle()
    click(container.querySelector('#field-is_public'))
    await settle()
    click(byText(container, 'nav button', 'Servers'))
    await settle()
    click(byText(container, '[role="dialog"] button', 'Cancel'))
    await settle()
    expect(container.querySelector('#field-is_public')?.getAttribute('aria-checked')).toBe('false')
    expect(bar(container)).toContain('1 unsaved change')
  })

  it('will not change the password without the current one', async () => {
    const container = open('settings-saved')
    await settle()
    click(container.querySelector('#tab-security'))
    await settle()
    await type(container.querySelector<HTMLInputElement>('#field-password'), 'a-new-password')
    await settle()
    expect(container.querySelector('#field-current_password')).not.toBeNull()
    await type(container.querySelector<HTMLInputElement>('#field-password_confirm'), 'another-password')
    click(save(container))
    await settle()
    expect(container.querySelector('#field-password_confirm')?.getAttribute('aria-invalid')).toBe('true')
    expect(requests).toEqual([])
    await type(container.querySelector<HTMLInputElement>('#field-password_confirm'), 'a-new-password')
    click(save(container))
    await settle()
    expect(container.querySelector('#field-current_password')?.getAttribute('aria-invalid')).toBe('true')
    expect(bar(container)).toContain('Could not save.')
    expect(requests).toEqual([])
    await type(container.querySelector<HTMLInputElement>('#field-current_password'), 'the-old-one')
    click(save(container))
    await settle()
    expect(requests[0]).toEqual({ action: 'save_settings', settings: { password: 'a-new-password' }, current_password: 'the-old-one' })
  })

  it('opens the tab that holds the field a failed save points at', async () => {
    const container = open('settings-saved')
    await settle()
    click(container.querySelector('#tab-data'))
    await settle()
    await type(container.querySelector<HTMLInputElement>('#field-history_retention_days'), '0')
    click(save(container))
    await settle()
    expect(container.querySelector('#field-history_retention_days')?.getAttribute('aria-invalid')).toBe('true')
    expect(requests).toEqual([])
    click(container.querySelector('#tab-general'))
    await settle()
    await type(container.querySelector<HTMLInputElement>('#field-site_title'), '  ')
    click(container.querySelector('#tab-data'))
    await settle()
    click(save(container))
    await settle()
    expect(container.querySelector('#field-site_title')?.getAttribute('aria-invalid')).toBe('true')
    expect(container.querySelector('#tab-general')?.getAttribute('aria-selected')).toBe('true')
  })

  it('saves resource alert rules as rules rather than as text', async () => {
    const container = open('notifications')
    await settle()
    click(container.querySelector('#tab-rules'))
    await settle()
    click(byText(container, 'button', 'Add rule'))
    await settle()
    expect(bar(container)).toContain('1 unsaved change')
    click(save(container))
    await settle()
    const saved = requests[0]?.settings as { resource_alert_rules: unknown }
    expect(saved.resource_alert_rules).toEqual([{ id: 'rule-1', name: '', metric: 'cpu', threshold: 90, servers: [], mode: 'once', intervalMinutes: 5 }])
  })
})
