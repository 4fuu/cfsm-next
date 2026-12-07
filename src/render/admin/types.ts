import type { LiveServer } from '../../shared/types.ts'
import type { Lang } from '../glyphscape/lib/i18n.ts'

export type { Lang }

export type AdminAuthState = 'anonymous' | 'authenticated' | 'expired' | 'forbidden'
export type AdminSection = 'servers' | 'site' | 'notifications' | 'data' | 'usage'
export type AdminScreen = 'console' | 'server-form'

/** The theme's own options, as `glyphscape/lib/config.ts` reads them: booleans are booleans, choices are strings. */
export interface AdminThemeOptions {
  notice?: string
  footer?: string
  color_mode?: string
  show_summary?: boolean
  show_globe?: boolean
  show_toolbar?: boolean
  show_groups?: boolean
  show_price?: boolean
  show_cost?: boolean
  primary_currency?: string
  live_rates?: boolean
  show_ping?: boolean
  ping_probes?: string
  ping_style?: string
  empty_ping_mode?: string
  ping_layout?: string
  hero_peak?: string
  pond?: boolean
  scene?: string
  pond_feed?: boolean
  pond_fish?: string
  [key: string]: unknown
}

/** One resource alert rule, as `src/notify.ts` reads it. */
export interface AdminResourceRule {
  id: string
  name?: string
  metric: string
  threshold: number
  servers?: string[]
  intervalMinutes?: number
  mode?: string
  [key: string]: unknown
}

export interface AdminSettings {
  site_title?: string
  favicon?: string
  is_public?: string | boolean
  display_mode?: string
  preferred_theme?: string
  default_language?: string
  long_history_points?: string | number
  history_retention_days?: string | number
  history_max_mb?: string | number
  username?: string
  password?: string
  password_configured?: boolean
  app_password?: string
  app_password_configured?: boolean
  custom_ct?: string
  custom_cu?: string
  custom_cm?: string
  custom_bd?: string
  node_1?: string
  node_2?: string
  node_3?: string
  node_4?: string
  custom_ct_name?: string
  custom_cu_name?: string
  custom_cm_name?: string
  custom_bd_name?: string
  node_1_name?: string
  node_2_name?: string
  node_3_name?: string
  node_4_name?: string
  tg_notify?: string | number
  tg_bot_token?: string
  tg_chat_id?: string
  notification_webhook_enabled?: string | boolean
  notification_webhook_url?: string
  notification_webhook_method?: string
  notification_webhook_format?: string
  notification_webhook_headers?: string
  notification_webhook_body?: string
  notification_template?: string
  notification_language?: string
  notification_timezone?: string
  expire_reminder?: string | boolean
  expire_notification_time?: string | number
  resource_alert_rules?: unknown
  traffic_alert_threshold?: string | number
  show_price?: string | boolean
  show_tf?: string | boolean
  turnstile_enabled?: string | boolean
  turnstile_login_enabled?: string | boolean
  turnstile_site_key?: string
  turnstile_secret_key?: string
  cloudflare_account_id?: string
  cloudflare_token?: string
  frontend_ws_timeout_minutes?: string | number
  wss_report_enabled?: string | boolean
  wss_report_hours?: unknown
  theme_options?: AdminThemeOptions
  [key: string]: unknown
}

export interface ServerDraft {
  id?: string
  name: string
  server_group: string
  region: string
  tags: string
  note: string
  price: string
  billing_cycle: string
  auto_renewal: boolean
  currency: string
  expire_date: string
  traffic_limit: string
  traffic_calc_type: string
  traffic_alert_percent: string
  interface: string
  reset_day: number
  collect_interval: number
  report_interval: number
  wss_report_interval: number
  connection_mode: string
  ping_mode: string
  auto_update: boolean
  custom_ct: string
  custom_cu: string
  custom_cm: string
  custom_bd: string
  node_1: string
  node_2: string
  node_3: string
  node_4: string
  rx_correction: string
  tx_correction: string
  offline_notify_disabled: boolean
  is_hidden: boolean
}

export interface AdminNotice {
  kind: 'success' | 'error'
  message: string
  detail?: string
}

export interface SettingsPageProps {
  lang: Lang
  settings: AdminSettings
  /** The settings as last loaded or saved; a page marks what differs from it. */
  baseline: AdminSettings
  errors: Record<string, string>
  pending: boolean
  notice: AdminNotice | null
  dirtyCount: number
  onChange: (settings: AdminSettings) => void
  onSave: () => void
  onDiscard: () => void
}

export interface AdminConfirmation {
  ids: string[]
  names: string[]
}

export interface UsageNumbers {
  rowsRead: number
  rowsWritten: number
  workersRequests: number
  durableObjectsRequests: number
  durableObjectsHttpRequests: number
  durableObjectsHibernationWakeups: number
  durableObjectsInboundWebSocketMessages: number
  durableObjectsOutboundWebSocketMessages: number
  durableObjectsRawRequests: number
  durableObjectsRequestsEstimated: boolean
  durableObjectsRequestBillingRatio: number
  durableObjectsDuration: number
}

export interface AdminUsage {
  today: UsageNumbers
  yesterday: UsageNumbers
}

export interface AdminPageState {
  lang: Lang
  siteTitle: string
  host: string
  version?: string
  footer?: string
  logoUrl?: string
  now?: number
  auth: AdminAuthState
  section: AdminSection
  screen: AdminScreen
  servers: LiveServer[]
  settings: AdminSettings
  apiSecret?: string
  loginError?: string
  notice?: AdminNotice | null
  fieldErrors?: Record<string, string>
  editingId?: string | null
  draft?: ServerDraft | null
  confirmation?: AdminConfirmation | null
  selectedIds?: string[]
  pending?: string | null
  d1Usage?: AdminUsage | null
}

export interface AdminApiResponse extends Record<string, unknown> {
  success?: boolean
  message?: string
  error?: string
  code?: number
  servers?: LiveServer[]
  settings?: AdminSettings
  api_secret?: string
  id?: string
  imported?: number
  skipped?: number
  skippedIds?: string[]
  usage?: AdminUsage
  theme_options?: Record<string, unknown>
}

export function createAdminState(overrides: Partial<AdminPageState> = {}): AdminPageState {
  return {
    lang: 'zh',
    siteTitle: 'CF Server Monitor',
    host: 'status.example.com',
    auth: 'anonymous',
    section: 'servers',
    screen: 'console',
    servers: [],
    settings: {
      site_title: 'CF Server Monitor',
      is_public: 'true',
      display_mode: 'bar',
      preferred_theme: 'auto',
      default_language: 'auto',
      long_history_points: '120',
      history_retention_days: '30',
      history_max_mb: '500',
      username: 'admin',
      notification_webhook_enabled: 'false',
      notification_webhook_method: 'POST',
      notification_webhook_format: 'json',
      notification_language: 'auto',
      notification_timezone: 'UTC',
      expire_reminder: '0',
      expire_notification_time: '12',
      traffic_alert_threshold: '0',
      turnstile_enabled: 'false',
      turnstile_login_enabled: 'false',
      frontend_ws_timeout_minutes: '0',
      wss_report_enabled: 'true',
      wss_report_hours: Array.from({ length: 24 }, (_, hour) => hour),
      theme_options: {},
    },
    ...overrides,
  }
}

export function createServerDraft(server?: LiveServer): ServerDraft {
  return {
    ...(server ? { id: server.id } : {}),
    name: server?.name ?? '',
    server_group: server?.server_group ?? 'Default',
    region: server?.region ?? '',
    tags: server?.tags ?? '',
    note: server?.note ?? '',
    price: server?.price ?? '',
    billing_cycle: server?.billing_cycle ?? 'month',
    auto_renewal: server?.auto_renewal === '1',
    currency: server?.currency ?? '¥',
    expire_date: server?.expire_date ?? '',
    traffic_limit: server?.traffic_limit ?? '',
    traffic_calc_type: server?.traffic_calc_type ?? 'total',
    traffic_alert_percent: server?.traffic_alert_percent == null ? '' : String(server.traffic_alert_percent),
    interface: server?.interface ?? '',
    reset_day: server?.reset_day ?? 1,
    collect_interval: server?.collect_interval ?? 0,
    report_interval: server?.report_interval ?? 60,
    wss_report_interval: server?.wss_report_interval ?? 2,
    connection_mode: server?.connection_mode ?? 'auto',
    ping_mode: server?.ping_mode ?? 'tcp',
    auto_update: server?.auto_update === '1',
    custom_ct: server?.custom_ct ?? '',
    custom_cu: server?.custom_cu ?? '',
    custom_cm: server?.custom_cm ?? '',
    custom_bd: server?.custom_bd ?? '',
    node_1: server?.node_1 ?? '',
    node_2: server?.node_2 ?? '',
    node_3: server?.node_3 ?? '',
    node_4: server?.node_4 ?? '',
    rx_correction: server?.rx_correction == null ? '' : String(server.rx_correction),
    tx_correction: server?.tx_correction == null ? '' : String(server.tx_correction),
    offline_notify_disabled: server?.offline_notify_disabled === '1',
    is_hidden: server?.is_hidden === '1',
  }
}

export function serverPayload(draft: ServerDraft): Record<string, unknown> {
  return {
    ...draft,
    auto_renewal: draft.auto_renewal ? '1' : '0',
    auto_update: draft.auto_update ? '1' : '0',
    offline_notify_disabled: draft.offline_notify_disabled ? '1' : '0',
    is_hidden: draft.is_hidden ? '1' : '0',
    traffic_alert_percent: draft.traffic_alert_percent === '' ? null : Number(draft.traffic_alert_percent),
    rx_correction: draft.rx_correction === '' ? null : Number(draft.rx_correction),
    tx_correction: draft.tx_correction === '' ? null : Number(draft.tx_correction),
  }
}
