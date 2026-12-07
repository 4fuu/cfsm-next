import { describe, expect, it } from 'vitest'

import { sanitizeConfig } from '../glyphscape/lib/config.ts'
import { previewImport } from './DataTransfer.tsx'
import { DEMO_SERVERS } from './fixtures.ts'
import { changedCount, fieldChanged, formatTrafficLimit, newRule, parseTrafficLimit, probeSelection, readRules, readTheme, settingsPayload, validateSettings, withoutSecrets } from './settings.ts'
import type { AdminSettings, AdminThemeOptions } from './types.ts'

const base: AdminSettings = {
  site_title: 'Demo',
  is_public: 'true',
  history_retention_days: '30',
  app_password_configured: true,
  password_configured: true,
  theme_options: { show_globe: true },
}

describe('admin settings model', () => {
  it('starts every theme option at the theme\'s own default', () => {
    expect(readTheme({})).toEqual(sanitizeConfig({}))
  })

  it('reads a stored theme option of the right type and falls back for the rest', () => {
    const theme = readTheme({ theme_options: { show_globe: false, show_cost: 'false', color_mode: 'dark', notice: 7 } as unknown as AdminThemeOptions })
    expect(theme.show_globe).toBe(false)
    expect(theme.show_cost).toBe(true)
    expect(theme.color_mode).toBe('dark')
    expect(theme.notice).toBe('')
  })

  it('sends only what changed, and never a secret nobody touched', () => {
    const current: AdminSettings = { ...base, site_title: 'New', theme_options: { show_globe: false, color_mode: 'auto' } }
    expect(settingsPayload(current, base)).toEqual({ site_title: 'New', theme_options: { show_globe: false, color_mode: 'auto' } })
    expect(settingsPayload(base, base)).toEqual({})
  })

  it('counts each changed theme option on its own', () => {
    const current: AdminSettings = { ...base, is_public: 'false', theme_options: { show_globe: false, color_mode: 'dark' } }
    expect(validateSettings(current, base)).toEqual({})
    expect(settingsPayload(current, base)).toEqual({ is_public: 'false', theme_options: { show_globe: false, color_mode: 'dark' } })
    expect(changedCount(current, base)).toBe(3)
    expect(fieldChanged(current, base, 'theme_options.show_globe')).toBe(true)
    expect(fieldChanged(current, base, 'theme_options.color_mode')).toBe(true)
    expect(fieldChanged(current, base, 'theme_options.show_cost')).toBe(false)
    expect(fieldChanged(current, base, 'site_title')).toBe(false)
  })

  it('drops the secrets from what the console keeps', () => {
    expect(withoutSecrets({ ...base, password: 'x', app_password: 'y', current_password: 'z' })).toEqual(base)
  })

  it('checks the changed numbers against the range the Worker accepts', () => {
    const current: AdminSettings = { ...base, history_retention_days: '0', site_title: '  ', theme_options: { show_globe: true } }
    expect(validateSettings(current, base)).toEqual({ history_retention_days: 'invalidRetentionDays', site_title: 'siteTitleRequired' })
    expect(validateSettings({ ...base, history_retention_days: '4000' }, base)).toEqual({ history_retention_days: 'invalidRetentionDays' })
    expect(validateSettings(base, base)).toEqual({})
  })

  it('needs the Turnstile keys and the current password with the settings they belong to', () => {
    const turnstile = validateSettings({ ...base, turnstile_enabled: 'true' }, base)
    expect(turnstile).toEqual({ turnstile_site_key: 'turnstileKeysRequired', turnstile_secret_key: 'turnstileKeysRequired' })
    expect(validateSettings({ ...base, password: 'new-password' }, base)).toEqual({ current_password: 'currentPasswordRequired' })
  })

  it('reads rules of any stored shape into the fields the editor shows', () => {
    expect(readRules('[{"metric":"ram","threshold":"80","servers":["a",2],"mode":"continuous"}]')).toEqual([
      { id: 'rule-1', name: '', metric: 'ram', threshold: 80, servers: ['a'], mode: 'continuous', intervalMinutes: 5 },
    ])
    expect(readRules('not json')).toEqual([])
    expect(readRules(undefined)).toEqual([])
    expect(newRule([]).id).not.toBe(newRule([newRule([])]).id)
  })

  it('flags a rule the notifier could not act on', () => {
    const rule = { ...newRule([]), metric: 'gpu', threshold: 0 }
    expect(validateSettings({ ...base, resource_alert_rules: [rule] }, base)).toEqual({ 'resource_alert_rules.rule-1': 'invalidRuleMetric' })
  })

  it('matches a stored probe list by key or by the name the status page shows', () => {
    const names = { ct: 'CT', cu: '联通', node_1: 'Node 1' }
    expect(probeSelection('cu, CT, node_1, ct', names)).toEqual(['cu', 'ct', 'node_1'])
    expect(probeSelection('', names)).toEqual([])
  })

  it('splits a traffic limit into the amount and unit the form shows', () => {
    expect(parseTrafficLimit('1000 GB')).toEqual({ amount: '1000', unit: 'GB' })
    expect(parseTrafficLimit('1.5tb')).toEqual({ amount: '1.5', unit: 'TB' })
    expect(parseTrafficLimit('500')).toEqual({ amount: '500', unit: 'GB' })
    expect(parseTrafficLimit('')).toEqual({ amount: '', unit: 'GB' })
    expect(formatTrafficLimit('1000', 'GB')).toBe('1000 GB')
    expect(formatTrafficLimit('', 'GB')).toBe('')
  })

  it('previews an import before anything is written', () => {
    const fresh = { id: '33333333-3333-4333-8333-333333333333', name: 'Tokyo' }
    expect(previewImport('', DEMO_SERVERS)).toEqual({ ok: false, message: 'importEmpty' })
    expect(previewImport('{', DEMO_SERVERS)).toEqual({ ok: false, message: 'importInvalidJson' })
    expect(previewImport('{}', DEMO_SERVERS)).toEqual({ ok: false, message: 'noServersToImport' })
    expect(previewImport(JSON.stringify({ servers: [fresh, { id: DEMO_SERVERS[0]!.id }, { name: 'no id' }] }), DEMO_SERVERS)).toEqual({ ok: true, total: 3, fresh: 1, settings: false })
    expect(previewImport(JSON.stringify({ servers: [fresh], settings: { site: {} } }), DEMO_SERVERS)).toEqual({ ok: true, total: 1, fresh: 1, settings: true })
  })
})
