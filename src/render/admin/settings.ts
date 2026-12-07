import { t } from './i18n.ts'
import type { AdminResourceRule, AdminSettings, Lang } from './types.ts'

export function text(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

export function bool(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null || value === '') return fallback
  return value === true || value === 'true' || value === '1' || value === 1
}

/** The theme's own defaults, which `glyphscape/lib/config.ts` falls back to; a test holds the two equal. */
export const THEME_DEFAULTS = {
  notice: '',
  footer: '',
  color_mode: 'auto',
  show_summary: true,
  show_globe: true,
  show_toolbar: true,
  show_groups: true,
  show_price: true,
  show_cost: true,
  primary_currency: 'CNY',
  live_rates: true,
  show_ping: true,
  ping_probes: '',
  ping_style: 'blocks',
  empty_ping_mode: 'auto',
  ping_layout: 'rows',
  hero_peak: 'cpu',
  pond: false,
  scene: 'pond',
  pond_feed: true,
  pond_fish: 'auto',
} as const

export type ThemeKey = keyof typeof THEME_DEFAULTS
export type ThemeValues = { [K in ThemeKey]: (typeof THEME_DEFAULTS)[K] extends boolean ? boolean : string }

/** Every theme option with a value of the type the theme reads, the default where the stored one is of another type. */
export function readTheme(settings: AdminSettings): ThemeValues {
  const stored = settings.theme_options ?? {}
  const values: Record<string, string | boolean> = {}
  for (const [key, fallback] of Object.entries(THEME_DEFAULTS)) {
    const value = stored[key]
    values[key] = typeof value === typeof fallback ? (value as string | boolean) : fallback
  }
  return values as ThemeValues
}

export function writeTheme(settings: AdminSettings, patch: Partial<ThemeValues>): AdminSettings {
  return { ...settings, theme_options: { ...(settings.theme_options ?? {}), ...patch } }
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

/** The top-level settings keys whose value differs from the last saved one. */
export function changedKeys(current: AdminSettings, baseline: AdminSettings): string[] {
  const changed: string[] = []
  for (const key of new Set([...Object.keys(current), ...Object.keys(baseline)])) {
    if (key === 'password_configured' || key === 'app_password_configured' || key === 'current_password') continue
    if (!same(current[key], baseline[key])) changed.push(key)
  }
  return changed
}

/** Whether one field differs: a setting as `site_title`, a theme option as `theme_options.show_globe`. */
export function fieldChanged(current: AdminSettings, baseline: AdminSettings, field: string): boolean {
  const [key, inner] = field.split('.')
  if (!inner) return !same(current[key], baseline[key])
  const now = current[key]
  const was = baseline[key]
  return !same(isObject(now) ? now[inner] : undefined, isObject(was) ? was[inner] : undefined)
}

/** How many single settings differ, counting each theme option on its own. */
export function changedCount(current: AdminSettings, baseline: AdminSettings): number {
  let count = 0
  for (const key of changedKeys(current, baseline)) {
    if (key !== 'theme_options') {
      count += 1
      continue
    }
    const now = current.theme_options ?? {}
    const was = baseline.theme_options ?? {}
    for (const inner of new Set([...Object.keys(now), ...Object.keys(was)])) if (!same(now[inner], was[inner])) count += 1
  }
  return count
}

/** Only what changed: a field nobody touched is never sent, so a save cannot overwrite it or clear a secret. */
export function settingsPayload(current: AdminSettings, baseline: AdminSettings): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  for (const key of changedKeys(current, baseline)) payload[key] = current[key]
  return payload
}

export function withoutSecrets(settings: AdminSettings): AdminSettings {
  const next = { ...settings }
  delete next.password
  delete next.app_password
  delete next.current_password
  return next
}

function isInt(value: unknown, min: number, max: number): boolean {
  const number = Number(value)
  return Number.isInteger(number) && number >= min && number <= max
}

/** The settings that changed and are out of range, each with the message key that says so. */
export function validateSettings(current: AdminSettings, baseline: AdminSettings): Record<string, string> {
  const changed = new Set(changedKeys(current, baseline))
  const errors: Record<string, string> = {}
  const check = (key: string, message: string, valid: boolean) => { if (changed.has(key) && !valid) errors[key] = message }
  check('site_title', 'siteTitleRequired', text(current.site_title).trim().length > 0)
  check('history_retention_days', 'invalidRetentionDays', isInt(current.history_retention_days, 1, 3_650))
  check('history_max_mb', 'invalidHistoryMaxMb', isInt(current.history_max_mb, 1, 10_240))
  check('frontend_ws_timeout_minutes', 'invalidWsTimeout', isInt(current.frontend_ws_timeout_minutes, 0, 1_440))
  check('tg_notify', 'invalidOfflineDelay', isInt(current.tg_notify, 0, 30))
  check('expire_reminder', 'invalidExpiryReminder', isInt(current.expire_reminder, 0, 365))
  check('traffic_alert_threshold', 'invalidTrafficThreshold', isInt(current.traffic_alert_threshold, 0, 100))
  if (changed.has('password') && text(current.password) && !text(current.current_password).trim()) errors.current_password = 'currentPasswordRequired'
  const appPassword = text(current.app_password)
  if (changed.has('app_password') && appPassword && !/^[\x21-\x7e]{16,32}$/.test(appPassword)) errors.app_password = 'invalidAppPassword'
  const turnstileOn = bool(current.turnstile_enabled) || bool(current.turnstile_login_enabled)
  if (turnstileOn && (changed.has('turnstile_enabled') || changed.has('turnstile_login_enabled'))) {
    if (!text(current.turnstile_site_key).trim()) errors.turnstile_site_key = 'turnstileKeysRequired'
    if (!text(current.turnstile_secret_key).trim()) errors.turnstile_secret_key = 'turnstileKeysRequired'
  }
  if (bool(current.notification_webhook_enabled) && (changed.has('notification_webhook_enabled') || changed.has('notification_webhook_url'))) {
    if (!/^https?:\/\/\S+$/i.test(text(current.notification_webhook_url).trim())) errors.notification_webhook_url = 'invalidWebhookUrl'
  }
  if (changed.has('resource_alert_rules')) {
    for (const [id, message] of invalidRules(current.resource_alert_rules)) errors[`resource_alert_rules.${id}`] = message
  }
  return errors
}

export const PROBE_KEYS = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'] as const
export type ProbeKey = (typeof PROBE_KEYS)[number]

/** A probe's host field: `custom_ct`, `custom_bd`, `node_1`. */
export function probeHostKey(key: ProbeKey): string {
  return key.startsWith('node_') ? key : `custom_${key}`
}

/** The name the status page shows for a probe: the configured one, else the built-in. */
const CARRIER_LABEL = { ct: 'ct', cu: 'cu', cm: 'cm', bd: 'bgp' } as const

export function probeName(lang: Lang, key: ProbeKey, settings: AdminSettings): string {
  const name = text(settings[`${probeHostKey(key)}_name`]).trim()
  if (name) return name
  return key in CARRIER_LABEL ? t(lang, CARRIER_LABEL[key as keyof typeof CARRIER_LABEL]) : t(lang, 'nodeN', { n: key.slice(5) })
}

/**
 * Which probes a stored `ping_probes` list names, as keys: the theme matches a
 * term against a probe's key or its name, and so does this.
 */
export function probeSelection(value: string, names: Record<string, string>): string[] {
  const selected: string[] = []
  for (const term of value.split(/[,，\n]/).map(item => item.trim()).filter(Boolean)) {
    const key = PROBE_KEYS.find(candidate => candidate === term.toLowerCase() || names[candidate] === term || (names[candidate] ?? '').includes(term))
    if (key && !selected.includes(key)) selected.push(key)
  }
  return selected
}

export const TIMEZONES = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Taipei',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Singapore',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Moscow',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Australia/Sydney',
  'Pacific/Auckland',
] as const

export const RULE_METRICS = [
  { value: 'cpu', label: 'metricCpu', unit: '%' },
  { value: 'ram', label: 'metricRam', unit: '%' },
  { value: 'disk', label: 'metricDisk', unit: '%' },
  { value: 'netIn', label: 'metricNetIn', unit: 'Mbps' },
  { value: 'netOut', label: 'metricNetOut', unit: 'Mbps' },
  { value: 'tcpConn', label: 'metricTcp', unit: '' },
  { value: 'udpConn', label: 'metricUdp', unit: '' },
] as const

export const MAX_RULES = 20

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The stored rules, each with the fields the editor shows filled in. */
export function readRules(value: unknown): AdminResourceRule[] {
  let source: unknown = value
  if (typeof source === 'string') {
    try { source = JSON.parse(source) } catch { return [] }
  }
  if (!Array.isArray(source)) return []
  return source.filter(isObject).map((rule, index) => {
    const threshold = Number(rule.threshold)
    const interval = Number(rule.intervalMinutes)
    return {
      ...rule,
      id: typeof rule.id === 'string' && rule.id ? rule.id : `rule-${index + 1}`,
      name: typeof rule.name === 'string' ? rule.name : '',
      metric: typeof rule.metric === 'string' ? rule.metric : 'cpu',
      threshold: Number.isFinite(threshold) ? threshold : 0,
      servers: Array.isArray(rule.servers) ? rule.servers.filter((id): id is string => typeof id === 'string') : [],
      mode: rule.mode === 'continuous' ? 'continuous' : 'once',
      intervalMinutes: Number.isFinite(interval) && interval > 0 ? interval : 5,
    }
  })
}

function invalidRules(value: unknown): Array<[string, string]> {
  const invalid: Array<[string, string]> = []
  for (const rule of readRules(value)) {
    const known = RULE_METRICS.some(metric => metric.value === rule.metric)
    if (!known) invalid.push([rule.id, 'invalidRuleMetric'])
    else if (!Number.isFinite(rule.threshold) || rule.threshold <= 0) invalid.push([rule.id, 'invalidRuleThreshold'])
    else if (rule.mode === 'continuous' && (!Number.isInteger(rule.intervalMinutes) || (rule.intervalMinutes ?? 0) < 5)) invalid.push([rule.id, 'invalidRuleInterval'])
  }
  return invalid
}

/** A blank rule for the editor to fill in; the id only has to be unique among the others. */
export function newRule(existing: readonly AdminResourceRule[]): AdminResourceRule {
  let id = `rule-${existing.length + 1}`
  for (let n = existing.length + 1; existing.some(rule => rule.id === id); n += 1) id = `rule-${n}`
  return { id, name: '', metric: 'cpu', threshold: 90, servers: [], mode: 'once', intervalMinutes: 5 }
}

export const TRAFFIC_UNITS = ['MB', 'GB', 'TB'] as const

export function parseTrafficLimit(raw: string): { amount: string; unit: string } {
  const match = /^([\d.]+)\s*(TB|GB|MB|KB|B)?$/i.exec(raw.trim())
  if (!match) return { amount: '', unit: 'GB' }
  return { amount: match[1] ?? '', unit: (match[2] ?? 'GB').toUpperCase() }
}

export function formatTrafficLimit(amount: string, unit: string): string {
  const value = amount.trim()
  return value ? `${value} ${unit}` : ''
}

/** The symbols the theme maps to a currency, as the hub stores them. */
export const CURRENCIES = [
  ['¥', 'CNY'], ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥JPY', 'JPY'], ['HK$', 'HKD'],
  ['A$', 'AUD'], ['C$', 'CAD'], ['S$', 'SGD'], ['NZ$', 'NZD'], ['₣', 'CHF'], ['₩', 'KRW'],
  ['₹', 'INR'], ['฿', 'THB'], ['₫', 'VND'], ['₱', 'PHP'], ['Rp', 'IDR'], ['RM', 'MYR'],
  ['₺', 'TRY'], ['₪', 'ILS'], ['₽', 'RUB'], ['R$', 'BRL'], ['zł', 'PLN'], ['₴', 'UAH'],
  ['₸', 'KZT'], ['R', 'ZAR'], ['₦', 'NGN'], ['د.إ', 'AED'], ['﷼', 'SAR'], ['৳', 'BDT'],
  ['₨', 'PKR'], ['₮', 'MNT'], ['Q', 'GTQ'], ['NT$', 'TWD'],
] as const
