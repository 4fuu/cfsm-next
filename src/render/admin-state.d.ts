import type { LiveServer } from '../shared/types.ts'
import type { SettingsValues } from '../ingest.ts'

export interface AdminStateInput {
  settings: SettingsValues
  servers: LiveServer[]
  authenticated: boolean
  expired: boolean
  lang: 'zh' | 'zh-TW' | 'en'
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

export function buildAdminPageState(input: AdminStateInput): Record<string, unknown>
