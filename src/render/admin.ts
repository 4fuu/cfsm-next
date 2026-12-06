import type { LiveServer, SiteConfig } from '../shared/types.ts';
import { formatAge, type Language } from '../shared/format.ts';
import { t } from '../shared/i18n.ts';
import { escapeAttribute, escapeHtml } from './html.ts';
import { renderLayout } from './layout.ts';

export interface AdminSettings {
  site_title?: string;
  is_public?: string | boolean;
  display_mode?: string;
  preferred_theme?: string;
  default_language?: string;
  long_history_points?: string | number;
  username?: string;
  password?: string;
  custom_ct_name?: string;
  custom_cu_name?: string;
  custom_cm_name?: string;
  custom_bd_name?: string;
  notification_webhook_enabled?: string | boolean;
  notification_webhook_url?: string;
  notification_webhook_method?: string;
  notification_webhook_format?: string;
  notification_webhook_headers?: string;
  notification_webhook_body?: string;
  notification_template?: string;
  notification_language?: string;
  notification_timezone?: string;
  expire_reminder?: string | boolean;
  expire_notification_time?: string | number;
  resource_alert_rules?: string;
  traffic_alert_threshold?: string | number;
  [key: string]: unknown;
}

export type AdminView = 'servers' | 'add' | 'edit' | 'settings' | 'notifications';

export interface AdminLoginOptions {
  config: SiteConfig;
  error?: string;
}

export interface AdminConsoleOptions {
  config: SiteConfig;
  servers: LiveServer[];
  settings: AdminSettings;
  error?: string;
  message?: string;
  notice?: { tone: 'success' | 'error'; message: string };
  view?: AdminView;
  editServerId?: string;
  confirmDeleteId?: string;
  fieldErrors?: Record<string, string>;
  now?: number;
}

function valueOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

function text(language: Language, zh: string, en: string): string {
  return language === 'zh' ? zh : en;
}

function field(name: string, label: string, value: unknown, type = 'text', error?: string, help?: string): string {
  const id = `field-${name}`;
  const description = [error ? `${id}-error` : '', help ? `${id}-help` : ''].filter(Boolean).join(' ');
  return `<div class="field${error ? ' has-error' : ''}"><label for="${id}">${escapeHtml(label)}</label><input id="${id}" name="${escapeAttribute(name)}" type="${type}" value="${escapeAttribute(valueOf(value))}"${error ? ' aria-invalid="true"' : ''}${description ? ` aria-describedby="${description}"` : ''}>${help ? `<span class="field-help" id="${id}-help">${escapeHtml(help)}</span>` : ''}${error ? `<span class="field-error" id="${id}-error">${escapeHtml(error)}</span>` : ''}</div>`;
}

function selectField(name: string, label: string, value: unknown, choices: Array<{ value: string; label: string }>, error?: string): string {
  const id = `field-${name}`;
  const current = valueOf(value);
  return `<div class="field${error ? ' has-error' : ''}"><label for="${id}">${escapeHtml(label)}</label><select id="${id}" name="${escapeAttribute(name)}"${error ? ' aria-invalid="true" aria-describedby="${id}-error"' : ''}>${choices.map((choice) => `<option value="${escapeAttribute(choice.value)}"${current === choice.value ? ' selected' : ''}>${escapeHtml(choice.label)}</option>`).join('')}</select>${error ? `<span class="field-error" id="${id}-error">${escapeHtml(error)}</span>` : ''}</div>`;
}

function textareaField(name: string, label: string, value: unknown, error?: string): string {
  const id = `field-${name}`;
  return `<div class="field${error ? ' has-error' : ''}"><label for="${id}">${escapeHtml(label)}</label><textarea id="${id}" name="${escapeAttribute(name)}"${error ? ' aria-invalid="true" aria-describedby="${id}-error"' : ''}>${escapeHtml(valueOf(value))}</textarea>${error ? `<span class="field-error" id="${id}-error">${escapeHtml(error)}</span>` : ''}</div>`;
}

function booleanChoices(language: Language): Array<{ value: string; label: string }> {
  return [
    { value: 'true', label: text(language, '是', 'Yes') },
    { value: 'false', label: text(language, '否', 'No') },
  ];
}

function formActions(language: Language, label: string, cancel = '/admin?view=servers'): string {
  return `<div class="form-actions"><button class="primary" type="submit">${escapeHtml(label)}</button><a class="quiet" href="${escapeAttribute(cancel)}">${escapeHtml(text(language, '取消', 'Cancel'))}</a></div>`;
}

export function renderAdminLogin(options: AdminLoginOptions): string {
  const language = options.config.default_language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
  const turnstile = options.config.turnstile_login_enabled && options.config.turnstile_site_key
    ? `<div class="field"><div class="cf-turnstile" data-sitekey="${escapeAttribute(options.config.turnstile_site_key)}"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script></div>`
    : '';
  const main = `<section class="login-wrap"><div class="card login-card"><p class="eyebrow">${escapeHtml(options.config.site_title)}</p><h1>${escapeHtml(t(language, 'admin'))}</h1><p>${escapeHtml(t(language, 'login'))}</p>${options.error ? `<div class="notice error" role="alert">${escapeHtml(options.error)}</div>` : ''}<form class="admin-form" method="post" action="/admin/api" data-admin-form><input type="hidden" name="action" value="login">${field('username', t(language, 'username'), '')}${field('password', t(language, 'password'), '', 'password')}${turnstile}${formActions(language, t(language, 'login'), '/')}</form></div></section>`;
  return renderLayout({ title: `${t(language, 'admin')} · ${options.config.site_title}`, config: options.config, language, main, live: false, admin: true, island: 'admin' });
}

function serverForm(server: LiveServer | null, language: Language, errors: Record<string, string>): string {
  const editing = server !== null;
  const value = (name: keyof LiveServer) => server?.[name];
  const error = (name: string) => errors[name];
  return `<form class="admin-form" method="post" action="/admin/api" data-admin-form><input type="hidden" name="action" value="${editing ? 'edit' : 'add'}">${editing ? `<input type="hidden" name="id" value="${escapeAttribute(server.id)}">` : ''}${field('name', t(language, 'node'), value('name') ?? '', 'text', error('name'))}${field('server_group', t(language, 'regions'), value('server_group') ?? '', 'text', error('server_group'))}${field('region', t(language, 'regions'), value('region') ?? '', 'text', error('region'), text(language, '两位地区代码，例如 US、HK、CN', 'Two-letter region code such as US, HK, or CN'))}${field('interface', 'Interface', value('interface') ?? '', 'text', error('interface'))}${editing ? `${field('tags', 'Tags', value('tags') ?? '')}${field('note', 'Note', value('note') ?? '')}${field('price', 'Price', value('price') ?? '')}${field('currency', 'Currency', value('currency') ?? '')}${selectField('billing_cycle', 'Billing cycle', value('billing_cycle') ?? 'month', [{ value: 'month', label: 'Monthly' }, { value: 'year', label: 'Yearly' }, { value: 'once', label: 'One-time' }])}${selectField('auto_renewal', 'Auto renewal', value('auto_renewal') ?? '0', [{ value: '1', label: 'Yes' }, { value: '0', label: 'No' }])}${field('expire_date', t(language, 'expiry'), value('expire_date') ?? '', 'date')}${field('traffic_limit', 'Traffic limit', value('traffic_limit') ?? '')}${selectField('traffic_calc_type', 'Traffic calculation', value('traffic_calc_type') ?? 'total', [{ value: 'total', label: 'Total' }, { value: 'monthly', label: 'Monthly' }])}${field('reset_day', 'Reset day', value('reset_day') ?? 1, 'number')}${selectField('collect_interval', 'Collect interval', value('collect_interval') ?? 0, [{ value: '0', label: 'Auto' }, { value: '1', label: '1m' }, { value: '2', label: '2m' }, { value: '5', label: '5m' }, { value: '10', label: '10m' }])}${selectField('report_interval', 'Report interval', value('report_interval') ?? 60, [{ value: '30', label: '30s' }, { value: '60', label: '60s' }, { value: '120', label: '120s' }, { value: '180', label: '180s' }])}${selectField('wss_report_interval', 'WS report interval', value('wss_report_interval') ?? 2, [{ value: '1', label: '1s' }, { value: '2', label: '2s' }, { value: '5', label: '5s' }])}${selectField('connection_mode', 'Connection mode', value('connection_mode') ?? 'auto', [{ value: 'auto', label: 'Auto' }, { value: 'http', label: 'HTTP' }, { value: 'wss', label: 'WSS' }])}${selectField('ping_mode', 'Ping mode', value('ping_mode') ?? 'tcp', [{ value: 'tcp', label: 'TCP' }, { value: 'icmp', label: 'ICMP' }])}${field('custom_ct', 'CT', value('custom_ct') ?? '')}${field('custom_cu', 'CU', value('custom_cu') ?? '')}${field('custom_cm', 'CM', value('custom_cm') ?? '')}${field('custom_bd', 'BGP', value('custom_bd') ?? '')}${selectField('offline_notify_disabled', 'Disable offline notification', value('offline_notify_disabled') ?? '0', [{ value: '0', label: 'No' }, { value: '1', label: 'Yes' }])}${selectField('is_hidden', 'Hidden', value('is_hidden') ?? '0', [{ value: '0', label: 'No' }, { value: '1', label: 'Yes' }])}` : ''}${formActions(language, editing ? t(language, 'save') : t(language, 'addServer'), editing ? '/admin?view=servers' : '/admin?view=servers')}</form>`;
}

function serverTable(servers: LiveServer[], language: Language, now: number): string {
  if (!servers.length) return `<div class="card empty-state"><div><h3>${escapeHtml(t(language, 'noNodes'))}</h3><p>${escapeHtml(t(language, 'noNodesBody'))}</p></div></div>`;
  return `<div class="card table-card"><div class="table-wrap"><table class="data-table admin-table"><thead><tr><th>${escapeHtml(t(language, 'node'))}</th><th>${escapeHtml(t(language, 'currentState'))}</th><th>${escapeHtml(t(language, 'regions'))}</th><th>${escapeHtml(t(language, 'system'))}</th><th>${escapeHtml(t(language, 'lastSeen'))}</th><th>${escapeHtml(text(language, '操作', 'Actions'))}</th></tr></thead><tbody>${servers.map((server) => `<tr><td data-label="${escapeHtml(t(language, 'node'))}"><strong>${escapeHtml(server.name)}</strong></td><td data-label="${escapeHtml(t(language, 'currentState'))}"><span class="status ${server.is_online ? 'online' : 'offline'}">${escapeHtml(t(language, server.is_online ? 'online' : 'offline'))}</span></td><td data-label="${escapeHtml(t(language, 'regions'))}">${escapeHtml(server.region)} · ${escapeHtml(server.server_group)}</td><td data-label="${escapeHtml(t(language, 'system'))}">${escapeHtml(server.os)}</td><td data-label="${escapeHtml(t(language, 'lastSeen'))}">${escapeHtml(formatAge(server.last_seen_ts, now, language))}</td><td data-label="${escapeHtml(text(language, '操作', 'Actions'))}" class="row-actions"><a class="quiet" href="/admin?view=edit&amp;id=${encodeURIComponent(server.id)}">${escapeHtml(t(language, 'editServer'))}</a><form method="post" action="/admin/api" data-admin-form data-confirm="${escapeAttribute(t(language, 'deleteConfirm'))}"><input type="hidden" name="action" value="delete"><input type="hidden" name="id" value="${escapeAttribute(server.id)}"><button class="quiet danger" type="submit">${escapeHtml(t(language, 'deleteServer'))}</button></form></td></tr>`).join('')}</tbody></table></div></div>`;
}

function settingsForm(options: AdminConsoleOptions, language: Language): string {
  const settings = options.settings;
  const errors = options.fieldErrors ?? {};
  return `<form class="admin-form" method="post" action="/admin/api" data-admin-form data-settings-form><input type="hidden" name="action" value="save_settings">${field('site_title', 'Site title', settings.site_title ?? options.config.site_title, 'text', errors.site_title)}${selectField('is_public', 'Public site', valueOf(settings.is_public ?? options.config.is_public), booleanChoices(language))}${selectField('display_mode', 'Display mode', settings.display_mode ?? 'cards', [{ value: 'cards', label: t(language, 'cards') }, { value: 'table', label: t(language, 'table') }])}${selectField('preferred_theme', 'Theme', settings.preferred_theme ?? options.config.preferred_theme, [{ value: 'auto', label: 'Auto' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }])}${selectField('default_language', 'Language', settings.default_language ?? options.config.default_language, [{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }])}${field('long_history_points', 'History points', settings.long_history_points ?? options.config.long_history_points, 'number', errors.long_history_points)}${field('username', t(language, 'username'), settings.username, 'text', errors.username)}${field('password', t(language, 'password'), '', 'password', errors.password, text(language, '留空则保持当前密码', 'Leave blank to keep the current password'))}${field('custom_ct_name', 'CT name', settings.custom_ct_name)}${field('custom_cu_name', 'CU name', settings.custom_cu_name)}${field('custom_cm_name', 'CM name', settings.custom_cm_name)}${field('custom_bd_name', 'BGP name', settings.custom_bd_name)}${formActions(language, t(language, 'save'), '/admin?view=settings')}</form>`;
}

function notificationForm(options: AdminConsoleOptions, language: Language): string {
  const settings = options.settings;
  const errors = options.fieldErrors ?? {};
  return `<form class="admin-form" method="post" action="/admin/api" data-admin-form data-settings-form><input type="hidden" name="action" value="save_settings">${selectField('notification_webhook_enabled', 'Webhook enabled', valueOf(settings.notification_webhook_enabled ?? false), booleanChoices(language))}${field('notification_webhook_url', 'Webhook URL', settings.notification_webhook_url, 'url', errors.notification_webhook_url)}${selectField('notification_webhook_method', 'Method', settings.notification_webhook_method ?? 'POST', [{ value: 'POST', label: 'POST' }, { value: 'GET', label: 'GET' }])}${selectField('notification_webhook_format', 'Format', settings.notification_webhook_format ?? 'json', [{ value: 'json', label: 'JSON' }, { value: 'form', label: 'Form' }, { value: 'text', label: 'Text' }])}${textareaField('notification_webhook_headers', 'Headers', settings.notification_webhook_headers)}${textareaField('notification_webhook_body', 'Body', settings.notification_webhook_body ?? '{\n  "title": "{{emoji}} {{event}}",\n  "content": "{{notification}}"\n}')}${textareaField('notification_template', 'Template', settings.notification_template)}${field('notification_language', 'Language', settings.notification_language ?? 'zh')}${field('notification_timezone', 'Timezone', settings.notification_timezone ?? 'UTC')}${selectField('expire_reminder', 'Expiry reminder', valueOf(settings.expire_reminder ?? false), booleanChoices(language))}${field('expire_notification_time', 'Notification hour', settings.expire_notification_time ?? 12, 'number')}${textareaField('resource_alert_rules', 'Resource alert rules', settings.resource_alert_rules)}${field('traffic_alert_threshold', 'Traffic alert threshold', settings.traffic_alert_threshold ?? 0, 'number')}${formActions(language, t(language, 'save'), '/admin?view=notifications')}</form><form class="form-actions" method="post" action="/admin/api" data-admin-form><input type="hidden" name="action" value="send_test_notification"><button class="quiet" type="submit">${escapeHtml(text(language, '发送测试通知', 'Send test notification'))}</button></form>`;
}

function adminNav(view: AdminView, language: Language): string {
  const items: Array<[AdminView, string]> = [
    ['servers', t(language, 'servers')],
    ['add', t(language, 'addServer')],
    ['settings', t(language, 'settings')],
    ['notifications', t(language, 'notifications')],
  ];
  return `<nav class="admin-nav" aria-label="${escapeHtml(t(language, 'admin'))}">${items.map(([key, label]) => `<a href="/admin?view=${key}"${view === key ? ' aria-current="page"' : ''}>${escapeHtml(label)}</a>`).join('')}</nav>`;
}

export function renderAdminConsole(options: AdminConsoleOptions): string {
  const language = options.config.default_language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
  const now = options.now ?? Date.now();
  const view = options.view ?? 'servers';
  const errors = options.fieldErrors ?? {};
  const notice = options.notice ?? (options.error ? { tone: 'error' as const, message: options.error } : options.message ? { tone: 'success' as const, message: options.message } : null);
  const selected = options.servers.find((server) => server.id === options.editServerId) ?? options.servers[0];
  let panel = '';
  if (view === 'add') panel = `<section class="card"><div class="section-head"><h2>${escapeHtml(t(language, 'addServer'))}</h2></div>${serverForm(null, language, errors)}</section>`;
  else if (view === 'edit') panel = selected ? `<section class="card"><div class="section-head"><h2>${escapeHtml(t(language, 'editServer'))} · ${escapeHtml(selected.name)}</h2></div>${serverForm(selected, language, errors)}</section>` : `<div class="card empty-state"><div><h3>${escapeHtml(t(language, 'noNodes'))}</h3></div></div>`;
  else if (view === 'settings') panel = `<section class="card"><div class="section-head"><h2>${escapeHtml(t(language, 'settings'))}</h2></div>${settingsForm(options, language)}</section>`;
  else if (view === 'notifications') panel = `<section class="card"><div class="section-head"><h2>${escapeHtml(t(language, 'notifications'))}</h2></div>${notificationForm(options, language)}</section>`;
  else panel = `<section class="card"><div class="section-head"><h2>${escapeHtml(t(language, 'servers'))}</h2><a class="primary" href="/admin?view=add">${escapeHtml(t(language, 'addServer'))}</a></div><div class="group">${serverTable(options.servers, language, now)}</div></section>`;
  const confirmation = options.confirmDeleteId && options.servers.some((server) => server.id === options.confirmDeleteId)
    ? `<section class="card confirm-card"><h2>${escapeHtml(t(language, 'deleteServer'))}</h2><p>${escapeHtml(t(language, 'deleteConfirm'))}</p><div class="form-actions"><form method="post" action="/admin/api" data-admin-form><input type="hidden" name="action" value="delete"><input type="hidden" name="id" value="${escapeAttribute(options.confirmDeleteId)}"><button class="primary" type="submit">${escapeHtml(t(language, 'deleteServer'))}</button></form><a class="quiet" href="/admin?view=servers">${escapeHtml(text(language, '取消', 'Cancel'))}</a></div></section>`
    : '';
  const main = `<section class="admin-hero"><div class="section-head"><div><p class="eyebrow">${escapeHtml(options.config.site_title)}</p><h1>${escapeHtml(t(language, 'admin'))}</h1></div><form method="post" action="/admin/api" data-admin-form><input type="hidden" name="action" value="logout"><button class="quiet" type="submit">${escapeHtml(t(language, 'logout'))}</button></form></div>${notice ? `<div class="notice ${notice.tone}" role="${notice.tone === 'error' ? 'alert' : 'status'}">${escapeHtml(notice.message)}</div>` : ''}<div class="admin-layout group"><aside class="admin-rail card">${adminNav(view, language)}</aside><div class="admin-content">${confirmation}${panel}</div></div></section>`;
  return renderLayout({ title: `${t(language, 'admin')} · ${options.config.site_title}`, config: options.config, language, main, live: false, admin: true, island: 'admin' });
}
