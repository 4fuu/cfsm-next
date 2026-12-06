import { createAdminState, createServerDraft, type AdminSection, type AdminScreen, type AdminSettings } from './admin/types.ts'
import type { Lang } from './glyphscape/lib/i18n.ts'
import type { LiveServer } from '../shared/types.ts'
import type { SettingsValues } from '../ingest.ts'

export interface AdminStateInput {
  settings: SettingsValues
  servers: LiveServer[]
  authenticated: boolean
  expired: boolean
  lang: Lang
  host: string
  now: number
  apiSecret?: string
  version: string
  section?: string | null
  screen?: string | null
  edit?: string | null
  error?: string | null
  notice?: string | null
  confirm?: string | null
  ids?: string | null
}

const SECTIONS: readonly AdminSection[] = ['servers', 'site', 'notifications', 'data', 'usage']
const PUBLIC_SETTINGS = new Set(['site_title', 'is_public', 'preferred_theme', 'default_language', 'username', 'turnstile_enabled', 'turnstile_login_enabled', 'turnstile_site_key', 'theme_options'])

export function buildAdminPageState(input: AdminStateInput): Record<string, unknown> {
  const section = SECTIONS.includes(input.section as AdminSection) ? input.section as AdminSection : 'servers'
  const screen: AdminScreen = input.screen === 'server-form' || input.edit ? 'server-form' : 'console'
  const editing = screen === 'server-form' ? input.servers.find((server) => server.id === input.edit) : undefined
  const settings = input.authenticated
    ? createAdminState().settings
    : Object.fromEntries(Object.entries(input.settings).filter(([key]) => PUBLIC_SETTINGS.has(key)))
  const safeSettings = input.authenticated ? { ...settings, ...input.settings } : settings
  const confirmationIds = (input.confirm ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  const selectedIds = (input.ids ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  const state = createAdminState({
    lang: input.lang,
    siteTitle: String(input.settings.site_title || 'CF Server Monitor'),
    host: input.host,
    version: input.version,
    footer: String((input.settings.theme_options as Record<string, unknown> | undefined)?.footer ?? ''),
    logoUrl: String(input.settings.favicon || '') || undefined,
    now: input.now,
    auth: input.authenticated ? 'authenticated' : input.expired ? 'expired' : 'anonymous',
    section,
    screen,
    servers: input.authenticated ? input.servers : [],
    settings: safeSettings as AdminSettings,
    apiSecret: input.authenticated ? input.apiSecret : undefined,
    loginError: input.error ?? undefined,
    notice: input.notice ? { kind: 'success', message: input.notice } : null,
    editingId: editing?.id ?? null,
    draft: screen === 'server-form' ? createServerDraft(editing) : null,
    confirmation: confirmationIds.length ? {
      ids: confirmationIds,
      names: confirmationIds.map((id) => input.servers.find((server) => server.id === id)?.name ?? id),
    } : null,
    selectedIds,
    pending: null,
    d1Usage: null,
  })
  return { ...state }
}
