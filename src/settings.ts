import type { SiteConfig, SysConfig, ThemeOptions } from './shared/types.ts';
import type { SettingsValues } from './ingest.ts';
import { DEFAULT_NOTIFICATION_TEMPLATE, DEFAULT_NOTIFICATION_WEBHOOK_BODY } from './shared/notify.ts';

export const SITE_FIELDS = [
  'auto_discovery', 'is_public', 'show_price', 'show_expire', 'show_tf', 'show_three_net_details',
  'wss_report_enabled', 'wss_report_hours', 'frontend_ws_timeout_minutes', 'long_history_points',
  'history_retention_days', 'history_max_mb',
  'tg_notify', 'tg_bot_token', 'tg_chat_id', 'notification_timezone', 'notification_language',
  'expire_notification_time', 'notification_webhook_enabled', 'notification_webhook_url',
  'notification_webhook_method', 'notification_webhook_format', 'notification_webhook_headers',
  'notification_webhook_body', 'notification_template', 'turnstile_enabled', 'turnstile_login_enabled',
  'turnstile_site_key', 'turnstile_secret_key', 'jwt_secret', 'username', 'password',
  'cloudflare_account_id', 'cloudflare_token', 'custom_ct', 'custom_cu', 'custom_cm', 'custom_bd',
  'node_1', 'node_2', 'node_3', 'node_4', 'custom_ct_name', 'custom_cu_name', 'custom_cm_name',
  'custom_bd_name', 'node_1_name', 'node_2_name', 'node_3_name', 'node_4_name', 'expire_reminder',
  'resource_alert_rules', 'traffic_alert_threshold', 'theme_url', 'servers_optimized', 'ua', 'app_password',
] as const;

export const APPEARANCE_FIELDS = [
  'site_title', 'custom_bg', 'custom_bg_mobile', 'favicon', 'custom_head', 'custom_script',
  'csp_static', 'csp_api', 'display_mode', 'preferred_theme', 'default_language', 'theme_options',
] as const;

export const DEFAULT_HISTORY_RETENTION_DAYS = 30;
export const DEFAULT_HISTORY_MAX_MB = 500;
export { DEFAULT_NOTIFICATION_TEMPLATE, DEFAULT_NOTIFICATION_WEBHOOK_BODY };

export const DEFAULT_SETTINGS: SettingsValues = {
  site_title: 'CF Server Monitor',
  custom_bg: '',
  custom_bg_mobile: '',
  favicon: '',
  custom_head: '',
  custom_script: '',
  csp_static: '',
  csp_api: '',
  display_mode: 'bar',
  preferred_theme: 'auto',
  default_language: 'auto',
  theme_options: {},
  auto_discovery: 'false',
  is_public: 'true',
  show_price: 'true',
  show_expire: 'true',
  show_tf: 'true',
  show_three_net_details: 'true',
  wss_report_enabled: 'true',
  wss_report_hours: Array.from({ length: 24 }, (_, hour) => hour),
  frontend_ws_timeout_minutes: '0',
  long_history_points: '120',
  history_retention_days: String(DEFAULT_HISTORY_RETENTION_DAYS),
  history_max_mb: String(DEFAULT_HISTORY_MAX_MB),
  tg_notify: '0',
  tg_bot_token: '',
  tg_chat_id: '',
  notification_timezone: 'UTC',
  notification_language: 'auto',
  expire_notification_time: '12',
  notification_webhook_enabled: 'false',
  notification_webhook_url: '',
  notification_webhook_method: 'POST',
  notification_webhook_format: 'json',
  notification_webhook_headers: '',
  notification_webhook_body: DEFAULT_NOTIFICATION_WEBHOOK_BODY,
  notification_template: DEFAULT_NOTIFICATION_TEMPLATE,
  turnstile_enabled: 'false',
  turnstile_login_enabled: 'false',
  turnstile_site_key: '',
  turnstile_secret_key: '',
  jwt_secret: '',
  username: 'admin',
  password: '',
  cloudflare_account_id: '',
  cloudflare_token: '',
  custom_ct: 'gd-ct-dualstack.ip.zstaticcdn.com',
  custom_cu: 'gd-cu-dualstack.ip.zstaticcdn.com',
  custom_cm: 'gd-cm-dualstack.ip.zstaticcdn.com',
  custom_bd: '',
  node_1: '',
  node_2: '',
  node_3: '',
  node_4: '',
  custom_ct_name: '电信',
  custom_cu_name: '联通',
  custom_cm_name: '移动',
  custom_bd_name: 'BGP',
  node_1_name: 'Node 1',
  node_2_name: 'Node 2',
  node_3_name: 'Node 3',
  node_4_name: 'Node 4',
  expire_reminder: '0',
  resource_alert_rules: [],
  traffic_alert_threshold: '0',
  theme_url: '',
  servers_optimized: 'false',
  ua: 'cfsm',
  app_password: '',
  latency_window: { points: 20, hours: 2 },
};

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function boolString(value: unknown, fallback = false): string {
  if (value === true || value === 1 || value === '1' || value === 'true') return 'true';
  if (value === false || value === 0 || value === '0' || value === 'false') return 'false';
  return fallback ? 'true' : 'false';
}

function boundedInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

function normalizeHours(value: unknown): number[] {
  let source = parseJson(value);
  if (source === undefined && typeof value === 'string') source = value.split(',').map(item => item.trim()).filter(Boolean);
  if (!Array.isArray(source)) return Array.from({ length: 24 }, (_, hour) => hour);
  return Array.from(new Set(source.map(Number).filter(hour => Number.isInteger(hour) && hour >= 0 && hour <= 23))).sort((a, b) => a - b);
}

function normalizeResourceRules(value: unknown): unknown[] {
  const source = parseJson(value);
  return Array.isArray(source) ? source.slice(0, 20) : [];
}

function normalizeThemeOptions(value: unknown): ThemeOptions {
  const source = parseJson(value);
  return source !== null && typeof source === 'object' && !Array.isArray(source) ? source as ThemeOptions : {};
}

function normalizeLatencyWindow(value: unknown): { points: number; hours: number } {
  const source = parseJson(value);
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return { points: 20, hours: 2 };
  const record = source as Record<string, unknown>;
  return { points: boundedInt(record.points, 1, 100, 20), hours: boundedInt(record.hours, 1, 24, 2) };
}

function normalizeTimezone(value: unknown): string {
  const timezone = String(value ?? '').trim();
  if (!timezone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date(0));
    return timezone;
  } catch {
    return 'UTC';
  }
}

export function normalizeSettings(input: SettingsValues): SettingsValues {
  const result: SettingsValues = { ...DEFAULT_SETTINGS, ...input };
  for (const field of ['auto_discovery', 'is_public', 'show_price', 'show_expire', 'show_tf', 'show_three_net_details', 'wss_report_enabled', 'notification_webhook_enabled', 'turnstile_enabled', 'turnstile_login_enabled', 'servers_optimized']) {
    result[field] = boolString(result[field], DEFAULT_SETTINGS[field] === 'true');
  }
  result.wss_report_hours = normalizeHours(result.wss_report_hours);
  result.frontend_ws_timeout_minutes = String(boundedInt(result.frontend_ws_timeout_minutes, 0, 1440, 0));
  const points = Number(result.long_history_points);
  result.long_history_points = String([60, 120, 180, 240].includes(points) ? points : 120);
  result.history_retention_days = String(boundedInt(result.history_retention_days, 1, 3_650, DEFAULT_HISTORY_RETENTION_DAYS));
  result.history_max_mb = String(boundedInt(result.history_max_mb, 1, 10_240, DEFAULT_HISTORY_MAX_MB));
  result.tg_notify = String(boundedInt(result.tg_notify, 0, 30, 0));
  result.expire_reminder = String(boundedInt(result.expire_reminder, 0, 365, 0));
  result.expire_notification_time = String(boundedInt(result.expire_notification_time, 0, 23, 12));
  result.traffic_alert_threshold = String(boundedInt(result.traffic_alert_threshold, 0, 100, 0));
  result.notification_webhook_method = String(result.notification_webhook_method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
  result.notification_webhook_format = ['json', 'form', 'text'].includes(String(result.notification_webhook_format)) ? String(result.notification_webhook_format) : 'json';
  result.notification_webhook_body = String(result.notification_webhook_body || DEFAULT_NOTIFICATION_WEBHOOK_BODY).slice(0, 8000);
  result.notification_template = String(result.notification_template || DEFAULT_NOTIFICATION_TEMPLATE).slice(0, 4000);
  result.notification_timezone = normalizeTimezone(result.notification_timezone);
  result.resource_alert_rules = normalizeResourceRules(result.resource_alert_rules);
  result.theme_options = normalizeThemeOptions(result.theme_options);
  result.latency_window = normalizeLatencyWindow(result.latency_window);
  result.display_mode = ['bar', 'ring', 'table'].includes(String(result.display_mode)) ? String(result.display_mode) : 'bar';
  result.preferred_theme = ['auto', 'dark', 'light'].includes(String(result.preferred_theme)) ? String(result.preferred_theme) : 'auto';
  result.default_language = ['auto', 'zh', 'zh-TW', 'en'].includes(String(result.default_language)) ? String(result.default_language) : 'auto';
  result.app_password = String(result.app_password ?? '').trim();
  result.ua = String(result.ua ?? 'cfsm').trim().slice(0, 100) || 'cfsm';
  return result;
}

const SETTINGS_CACHE_MS = 30_000;
let settingsCache = new WeakMap<D1Database, { at: number; value: SettingsValues }>();

export function invalidateSettingsCache(db?: D1Database): void {
  if (db) settingsCache.delete(db);
  else settingsCache = new WeakMap();
}

export async function loadSettings(db: D1Database): Promise<SettingsValues> {
  const cached = settingsCache.get(db);
  if (cached && Date.now() - cached.at < SETTINGS_CACHE_MS) return cached.value;
  const rows = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const values: SettingsValues = {};
  for (const row of rows.results ?? []) {
    if ((SITE_FIELDS as readonly string[]).includes(row.key)) values[row.key] = row.value;
  }
  for (const key of ['site_options', 'appearance_options']) {
    const row = rows.results?.find(item => item.key === key);
    const parsed = parseJson(row?.value);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) Object.assign(values, parsed);
  }
  const value = normalizeSettings(values);
  settingsCache.set(db, { at: Date.now(), value });
  return value;
}

export async function saveSiteOptions(db: D1Database, updates: SettingsValues): Promise<void> {
  const current = await loadSettings(db);
  const merged: SettingsValues = { ...current };
  for (const field of SITE_FIELDS) if (updates[field] !== undefined) merged[field] = updates[field];
  const normalized = normalizeSettings(merged);
  const site: SettingsValues = {};
  for (const field of SITE_FIELDS) site[field] = normalized[field];
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind('site_options', JSON.stringify(site)).run();
  invalidateSettingsCache(db);
}

export async function saveAppearanceOptions(db: D1Database, updates: SettingsValues): Promise<void> {
  const current = await loadSettings(db);
  const merged: SettingsValues = { ...current, ...updates };
  if (updates.appearance_options !== null && typeof updates.appearance_options === 'object' && !Array.isArray(updates.appearance_options)) {
    Object.assign(merged, updates.appearance_options);
  }
  const normalized = normalizeSettings(merged);
  const appearance: SettingsValues = {};
  for (const field of APPEARANCE_FIELDS) appearance[field] = normalized[field];
  appearance.latency_window = normalized.latency_window;
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind('appearance_options', JSON.stringify(appearance)).run();
  invalidateSettingsCache(db);
}

export async function saveThemeOptions(db: D1Database, themeOptions: ThemeOptions): Promise<ThemeOptions> {
  const current = await loadSettings(db);
  await saveAppearanceOptions(db, { ...current, theme_options: themeOptions });
  return themeOptions;
}

export async function saveSettings(db: D1Database, updates: SettingsValues): Promise<SettingsValues> {
  const siteUpdates: SettingsValues = {};
  const appearanceUpdates: SettingsValues = {};
  for (const field of SITE_FIELDS) if (updates[field] !== undefined) siteUpdates[field] = updates[field];
  for (const field of APPEARANCE_FIELDS) if (updates[field] !== undefined) appearanceUpdates[field] = updates[field];
  if (updates.appearance_options !== null && typeof updates.appearance_options === 'object' && !Array.isArray(updates.appearance_options)) {
    Object.assign(appearanceUpdates, updates.appearance_options);
  }
  if (Object.keys(siteUpdates).length > 0) await saveSiteOptions(db, siteUpdates);
  if (Object.keys(appearanceUpdates).length > 0 || updates.latency_window !== undefined) {
    if (updates.latency_window !== undefined) appearanceUpdates.latency_window = updates.latency_window;
    await saveAppearanceOptions(db, appearanceUpdates);
  }
  return loadSettings(db);
}

/** What the console may read: no secret it does not need, and a flag for each one that is set. */
export function sanitizeAdminSettings(settings: SettingsValues): SettingsValues {
  const { jwt_secret: _jwtSecret, password, app_password, ...safe } = settings;
  return {
    ...safe,
    password_configured: Boolean(String(password ?? '').trim()),
    app_password_configured: Boolean(String(app_password ?? '').trim()),
  };
}

export function siteConfigFromSettings(settings: SettingsValues, authorized: boolean, verified: boolean, turnstileVerified: string | null): SiteConfig {
  return {
    version: 'cfsm-next/0.1.0',
    is_public: settings.is_public === 'true',
    authorization: authorized,
    turnstile_enabled: settings.turnstile_enabled === 'true',
    turnstile_login_enabled: settings.turnstile_login_enabled === 'true',
    turnstile_site_key: String(settings.turnstile_site_key ?? ''),
    custom_ct_name: String(settings.custom_ct_name ?? ''),
    custom_cu_name: String(settings.custom_cu_name ?? ''),
    custom_cm_name: String(settings.custom_cm_name ?? ''),
    custom_bd_name: String(settings.custom_bd_name ?? ''),
    node_1_name: String(settings.node_1_name ?? ''),
    node_2_name: String(settings.node_2_name ?? ''),
    node_3_name: String(settings.node_3_name ?? ''),
    node_4_name: String(settings.node_4_name ?? ''),
    site_title: String(settings.site_title ?? 'CF Server Monitor'),
    favicon: String(settings.favicon ?? ''),
    preferred_theme: String(settings.preferred_theme ?? 'auto'),
    default_language: String(settings.default_language ?? 'auto'),
    theme_options: settings.theme_options as ThemeOptions,
    verified,
    turnstile_verified: turnstileVerified,
    frontend_ws_timeout_minutes: Number(settings.frontend_ws_timeout_minutes ?? 0),
    long_history_points: Number(settings.long_history_points ?? 120),
    latency_window: settings.latency_window as { points: number; hours: number },
  };
}

export function sysConfigFromSettings(settings: SettingsValues): SysConfig {
  return {
    show_price: settings.show_price === 'true',
    show_expire: settings.show_expire === 'true',
    show_tf: settings.show_tf === 'true',
    show_three_net_details: settings.show_three_net_details === 'true',
    long_history_points: Number(settings.long_history_points ?? 120),
    custom_ct_name: String(settings.custom_ct_name ?? ''),
    custom_cu_name: String(settings.custom_cu_name ?? ''),
    custom_cm_name: String(settings.custom_cm_name ?? ''),
    custom_bd_name: String(settings.custom_bd_name ?? ''),
    node_1_name: String(settings.node_1_name ?? ''),
    node_2_name: String(settings.node_2_name ?? ''),
    node_3_name: String(settings.node_3_name ?? ''),
    node_4_name: String(settings.node_4_name ?? ''),
    display_mode: String(settings.display_mode ?? 'bar'),
    latency_window: settings.latency_window as { points: number; hours: number },
  };
}

export function validateAppPassword(value: unknown): { valid: boolean; value: string } {
  const raw = String(value ?? '').trim();
  if (!raw) return { valid: true, value: '' };
  return { valid: raw.length >= 16 && raw.length <= 32 && /^[\x21-\x7e]+$/.test(raw), value: raw };
}
