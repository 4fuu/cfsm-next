import { authCookie, checkAuth, generateToken, hasAppPassword, unauthorizedResponse, validateCredentials, verifyTurnstileToken } from './auth.ts';
import { hashPassword } from './crypto.ts';
import { SERVER_COLUMNS, listServers, serverFromRow } from './history.ts';
import type { StoredServer } from './history.ts';
import { APPEARANCE_FIELDS, SITE_FIELDS, loadSettings, normalizeSettings, sanitizeAdminSettings, saveSettings, saveSiteOptions, saveThemeOptions, validateAppPassword } from './settings.ts';
import type { SettingsValues } from './ingest.ts';
import { sendTestNotification } from './notify.ts';
import { purgePageCache } from './cache.ts';
import type { Env } from './index.ts';
import type { LiveServer, ThemeOptions } from './shared/types.ts';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function flag(value: unknown): string {
  return value === true || value === 1 || value === '1' || value === 'true' ? '1' : '0';
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function error(message: string, code: number): Response {
  return Response.json({ error: message, code }, { status: code, headers: { 'cache-control': 'no-store' } });
}

function success(data: Record<string, unknown>, status = 200): Response {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

async function batchStatements(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += 50) {
    await db.batch(statements.slice(offset, offset + 50));
  }
}

/** Removes a server and everything it owns: the row, its history chunks and its checkpoint. */
function historyDeleteStatements(db: D1Database, ids: readonly string[]): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (const id of ids) {
    statements.push(db.prepare('DELETE FROM servers WHERE id = ?').bind(id));
    statements.push(db.prepare('DELETE FROM checkpoints WHERE server_id = ?').bind(id));
    statements.push(db.prepare('DELETE FROM sample_chunks WHERE server_id = ?').bind(id));
    statements.push(db.prepare('DELETE FROM rollup_chunks WHERE server_id = ?').bind(id));
  }
  return statements;
}

async function hubServers(env: Env): Promise<LiveServer[]> {
  const id = env.HUB.idFromName('global');
  const response = await env.HUB.get(id).fetch(new Request('https://hub/state'));
  if (!response.ok) throw new Error('Hub state unavailable');
  const data = await response.json<{ servers: LiveServer[] }>();
  return data.servers;
}

async function reloadHub(env: Env): Promise<void> {
  try {
    const id = env.HUB.idFromName('global');
    await env.HUB.get(id).fetch(new Request('https://hub/reload', { method: 'POST' }));
  } catch (cause) {
    console.warn('[admin] Hub reload failed', cause instanceof Error ? cause.message : String(cause));
  }
}

async function invalidatePages(): Promise<void> {
  try { await purgePageCache(); } catch (cause) { console.warn('[admin] page cache purge failed', cause instanceof Error ? cause.message : String(cause)); }
}

function sessionSecret(env: Env, settings: SettingsValues): string {
  const configured = String(settings.jwt_secret ?? '');
  return configured.length >= 32 ? configured : env.API_SECRET;
}

function normalizeServerInput(data: Record<string, unknown>, existing?: StoredServer): StoredServer {
  const base = existing ?? serverFromRow({ id: crypto.randomUUID(), timestamp: Date.now() });
  const name = text(data.name, existing ? existing.name : 'New Server').trim();
  if (!name || name.length > 100) throw new Error('invalidServerName');
  const collect = Number(data.collect_interval ?? base.collect_interval);
  const report = Number(data.report_interval ?? base.report_interval);
  const wss = Number(data.wss_report_interval ?? base.wss_report_interval);
  const reset = Number(data.reset_day ?? base.reset_day);
  if (![0, 1, 2, 5, 10].includes(collect)) throw new Error('invalid collect_interval');
  if (![30, 60, 120, 180].includes(report)) throw new Error('invalid report_interval');
  if (!Number.isInteger(wss) || wss < 1 || wss > 5) throw new Error('invalid wss_report_interval');
  if (!Number.isInteger(reset) || reset < 0 || reset > 31) throw new Error('invalid reset_day');
  const connectionMode = text(data.connection_mode ?? base.connection_mode, 'auto') === 'http' ? 'http' : 'auto';
  const pingMode = text(data.ping_mode ?? base.ping_mode, 'tcp') === 'icmp' ? 'icmp' : 'tcp';
  const rx = data.rx_correction === undefined ? base.rx_correction : numberOrNull(data.rx_correction);
  const tx = data.tx_correction === undefined ? base.tx_correction : numberOrNull(data.tx_correction);
  if ((rx !== null && (rx < 0 || rx > 1_000_000)) || (tx !== null && (tx < 0 || tx > 1_000_000))) throw new Error('invalidTrafficCorrection');
  return {
    ...base,
    name,
    server_group: text(data.server_group, existing?.server_group ?? 'Default'),
    region: text(data.region, existing?.region ?? '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16),
    tags: text(data.tags, existing?.tags ?? ''),
    note: text(data.note, existing?.note ?? '').slice(0, 500),
    price: text(data.price, existing?.price ?? ''),
    billing_cycle: text(data.billing_cycle, existing?.billing_cycle ?? 'month'),
    auto_renewal: flag(data.auto_renewal ?? base.auto_renewal),
    currency: text(data.currency, existing?.currency ?? '¥'),
    expire_date: text(data.expire_date, existing?.expire_date ?? ''),
    traffic_limit: text(data.traffic_limit, existing?.traffic_limit ?? ''),
    traffic_calc_type: text(data.traffic_calc_type, existing?.traffic_calc_type ?? 'total'),
    traffic_alert_percent: data.traffic_alert_percent === undefined ? base.traffic_alert_percent : numberOrNull(data.traffic_alert_percent),
    interface: text(data.interface, existing?.interface ?? '').slice(0, 255),
    reset_day: reset,
    collect_interval: collect,
    report_interval: report,
    wss_report_interval: wss,
    connection_mode: connectionMode,
    ping_mode: pingMode,
    auto_update: flag(data.auto_update ?? base.auto_update),
    custom_ct: text(data.custom_ct, existing?.custom_ct ?? ''),
    custom_cu: text(data.custom_cu, existing?.custom_cu ?? ''),
    custom_cm: text(data.custom_cm, existing?.custom_cm ?? ''),
    custom_bd: text(data.custom_bd, existing?.custom_bd ?? ''),
    node_1: text(data.node_1, existing?.node_1 ?? ''),
    node_2: text(data.node_2, existing?.node_2 ?? ''),
    node_3: text(data.node_3, existing?.node_3 ?? ''),
    node_4: text(data.node_4, existing?.node_4 ?? ''),
    rx_correction: rx,
    tx_correction: tx,
    offline_notify_disabled: flag(data.offline_notify_disabled ?? base.offline_notify_disabled),
    is_hidden: flag(data.is_hidden ?? base.is_hidden),
  };
}

function insertServer(db: D1Database, server: StoredServer): D1PreparedStatement {
  const columns = SERVER_COLUMNS.filter(column => column !== 'last_sample_ts' && column !== 'last_seen_ts');
  const values = columns.map(column => server[column as keyof StoredServer] as string | number | null);
  return db.prepare(`INSERT OR IGNORE INTO servers (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).bind(...values);
}

function updateServer(db: D1Database, server: StoredServer): D1PreparedStatement {
  const columns = SERVER_COLUMNS.filter(column => column !== 'id' && column !== 'last_sample_ts' && column !== 'last_seen_ts');
  return db.prepare(`UPDATE servers SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ?`)
    .bind(...columns.map(column => server[column as keyof StoredServer] as string | number | null), server.id);
}

const EXPORT_EXCLUDED = new Set(['username', 'password', 'jwt_secret', 'turnstile_enabled', 'turnstile_login_enabled', 'turnstile_site_key', 'turnstile_secret_key', 'ua', 'app_password', 'resource_alert_rules', 'csp_static', 'csp_api', 'servers_optimized']);

function exportableSettings(settings: SettingsValues): { site: SettingsValues; appearance: SettingsValues } {
  const site: SettingsValues = {};
  const appearance: SettingsValues = {};
  for (const field of SITE_FIELDS) if (!EXPORT_EXCLUDED.has(field) && settings[field] !== undefined) site[field] = settings[field];
  for (const field of APPEARANCE_FIELDS) if (!EXPORT_EXCLUDED.has(field) && settings[field] !== undefined) appearance[field] = settings[field];
  return { site, appearance };
}

async function saveTheme(data: Record<string, unknown>, env: Env): Promise<Response> {
  const themeOptions = data.theme_options ?? (isObject(data.settings) ? data.settings.theme_options : undefined);
  if (!isObject(themeOptions)) return error('invalidThemeOptionsFormat', 400);
  await saveThemeOptions(env.DB, themeOptions as ThemeOptions);
  await reloadHub(env);
  await invalidatePages();
  return success({ success: true, theme_options: themeOptions, message: 'updateSuccess' });
}

async function login(request: Request, data: Record<string, unknown>, env: Env, settings: SettingsValues): Promise<Response> {
  const username = text(data.username);
  const password = text(data.password);
  if (!username || !password) return error('missingCredentials', 400);
  const turnstileRequired = settings.turnstile_enabled === 'true' || settings.turnstile_login_enabled === 'true';
  if (turnstileRequired && !hasAppPassword(request, settings)) {
    const verified = await verifyTurnstileToken(request.headers.get('X-Turnstile-Token'), String(settings.turnstile_secret_key ?? ''));
    if (!verified) return error('verificationFailed', 403);
  }
  const result = await validateCredentials(username, password, env, settings);
  if (!result.valid) return error('invalidCredentials', 401);
  if (result.needsRehash) await saveSiteOptions(env.DB, { password: await hashPassword(password) });
  const token = await generateToken(sessionSecret(env, settings));
  const response = success({ success: true, token, message: 'loginSuccessful' });
  response.headers.set('set-cookie', authCookie(request, token));
  return response;
}

async function d1Usage(data: Record<string, unknown>, env: Env, settings: SettingsValues): Promise<Response> {
  const token = text(Object.prototype.hasOwnProperty.call(data, 'cloudflare_token') ? data.cloudflare_token : settings.cloudflare_token || env.CF_WORKERS_TOKEN).trim();
  const account = text(Object.prototype.hasOwnProperty.call(data, 'cloudflare_account_id') ? data.cloudflare_account_id : settings.cloudflare_account_id || env.CF_ACCOUNT_ID).trim();
  if (!token) return error('cloudflareTokenRequired', 400);
  if (!account) return error('cloudflareAccountIdRequired', 400);
  const query = `query Usage($accountTag: String!, $start: Date!, $end: Date!, $startTime: Time!, $endTime: Time!) {
    viewer { accounts(filter: {accountTag: $accountTag}) {
      d1AnalyticsAdaptiveGroups(limit: 10000, filter: {date_geq: $start, date_leq: $end}) { sum { rowsRead rowsWritten } }
      workersInvocationsAdaptive(limit: 10000, filter: {datetime_geq: $startTime, datetime_leq: $endTime}) { sum { requests } }
      durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: {date_geq: $start, date_leq: $end}) { sum { requests } }
      durableObjectsPeriodicGroups(limit: 10000, filter: {date_geq: $start, date_leq: $end}) { sum { duration inboundWebsocketMsgCount outboundWebsocketMsgCount } }
    } }
  }`;
  async function range(start: number, end: number): Promise<Record<string, number | boolean>> {
    const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { accountTag: account, start: new Date(start).toISOString().slice(0, 10), end: new Date(end).toISOString().slice(0, 10), startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString() } }),
    });
    const result = await response.json<{ data?: { viewer?: { accounts?: Array<Record<string, unknown>> } }; errors?: Array<{ message: string }> }>();
    if (!response.ok || result.errors?.length) throw new Error(result.errors?.[0]?.message ?? `Cloudflare returned ${response.status}`);
    const usage = result.data?.viewer?.accounts?.[0] ?? {};
    const d1 = (usage.d1AnalyticsAdaptiveGroups ?? []) as Array<{ sum?: { rowsRead?: number; rowsWritten?: number } }>;
    const workers = (usage.workersInvocationsAdaptive ?? []) as Array<{ sum?: { requests?: number } }>;
    const objects = (usage.durableObjectsInvocationsAdaptiveGroups ?? []) as Array<{ sum?: { requests?: number } }>;
    const periodic = (usage.durableObjectsPeriodicGroups ?? []) as Array<{ sum?: { duration?: number; inboundWebsocketMsgCount?: number; outboundWebsocketMsgCount?: number } }>;
    const rowsRead = d1.reduce((sum, row) => sum + Number(row.sum?.rowsRead ?? 0), 0);
    const rowsWritten = d1.reduce((sum, row) => sum + Number(row.sum?.rowsWritten ?? 0), 0);
    const workersRequests = workers.reduce((sum, row) => sum + Number(row.sum?.requests ?? 0), 0);
    const rawRequests = objects.reduce((sum, row) => sum + Number(row.sum?.requests ?? 0), 0);
    const inbound = periodic.reduce((sum, row) => sum + Number(row.sum?.inboundWebsocketMsgCount ?? 0), 0);
    const outbound = periodic.reduce((sum, row) => sum + Number(row.sum?.outboundWebsocketMsgCount ?? 0), 0);
    const duration = periodic.reduce((sum, row) => sum + Number(row.sum?.duration ?? 0), 0);
    return { rowsRead, rowsWritten, workersRequests, durableObjectsRequests: rawRequests + Math.ceil(inbound / 20), durableObjectsHttpRequests: rawRequests, durableObjectsHibernationWakeups: 0, durableObjectsInboundWebSocketMessages: inbound, durableObjectsOutboundWebSocketMessages: outbound, durableObjectsRawRequests: rawRequests, durableObjectsRequestsEstimated: true, durableObjectsRequestBillingRatio: 20, durableObjectsDuration: duration };
  }
  try {
    const today = new Date();
    const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const [todayUsage, yesterdayUsage] = await Promise.all([range(start, start + 86_400_000 - 1), range(start - 86_400_000, start - 1)]);
    return success({ success: true, usage: { today: todayUsage, yesterday: yesterdayUsage }, message: 'd1UsageQueried' });
  } catch (cause) {
    return error(cause instanceof Error ? cause.message : String(cause), 400);
  }
}

export async function handleAdminAPI(request: Request, env: Env): Promise<Response> {
  let data: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!isObject(parsed)) return error('invalidBody', 400);
    data = parsed;
  } catch {
    return error('invalidBody', 400);
  }
  const action = text(data.action);
  const settings = await loadSettings(env.DB);
  if (action === 'login') return login(request, data, env, settings);
  if (action === 'logout') {
    const response = success({ success: true });
    response.headers.set('set-cookie', 'cfsm_auth=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax');
    return response;
  }
  if (!await checkAuth(request, env, settings)) return unauthorizedResponse();
  try {
    if (action === 'get_settings') return success({ success: true, settings: sanitizeAdminSettings(settings), api_secret: env.API_SECRET });
    if (action === 'save_theme_options') return saveTheme(data, env);
    if (action === 'list') {
      const servers = await hubServers(env);
      const online = servers.filter(server => server.is_online);
      return success({ success: true, servers, stats: { total: servers.length, online: online.length, offline: servers.length - online.length, total_cpu: online.reduce((sum, server) => sum + Number(server.cpu || 0), 0), total_net_in: online.reduce((sum, server) => sum + Number(server.net_in_speed || 0), 0), total_net_out: online.reduce((sum, server) => sum + Number(server.net_out_speed || 0), 0), avg_cpu: online.length > 0 ? (online.reduce((sum, server) => sum + Number(server.cpu || 0), 0) / online.length).toFixed(2) : 0 } });
    }
    if (action === 'd1_usage') return d1Usage(data, env, settings);
    if (action === 'send_test_notification') {
      const testSettings = { ...settings };
      for (const key of ['tg_bot_token', 'tg_chat_id', 'notification_webhook_enabled', 'notification_webhook_url', 'notification_webhook_method', 'notification_webhook_format', 'notification_webhook_headers', 'notification_webhook_body', 'notification_template', 'notification_timezone', 'notification_language', 'expire_notification_time']) {
        if (data[key] !== undefined) testSettings[key] = data[key];
      }
      const result = await sendTestNotification(normalizeSettings(testSettings), env);
      return result ? error(`testNotificationFailed: ${result}`, 400) : success({ success: true, message: 'testNotificationSent' });
    }
    if (action === 'save_settings') {
      if (!isObject(data.settings)) return error('invalidSettings', 400);
      const updates = data.settings;
      if (!String(settings.password || '').trim() && !String(updates.password || '').trim()) return error('passwordRequired', 400);
      if ((updates.turnstile_enabled === 'true' || updates.turnstile_enabled === true || updates.turnstile_login_enabled === 'true' || updates.turnstile_login_enabled === true) && (!String(updates.turnstile_site_key || settings.turnstile_site_key || '').trim() || !String(updates.turnstile_secret_key || settings.turnstile_secret_key || '').trim())) return error('turnstileKeysRequired', 400);
      if (updates.password !== undefined && String(updates.password).trim()) {
        // A session alone must not be enough to take the account over: the current password is checked again.
        const current = text(data.current_password);
        if (!current) return error('currentPasswordRequired', 400);
        const result = await validateCredentials(String(settings.username || 'admin'), current, env, settings);
        if (!result.valid) return error('currentPasswordWrong', 400);
      }
      if (updates.app_password !== undefined) {
        const checked = validateAppPassword(updates.app_password);
        if (!checked.valid) return error('invalidAppPassword', 400);
        updates.app_password = checked.value;
      }
      if (updates.password !== undefined && String(updates.password).trim()) updates.password = await hashPassword(String(updates.password));
      else delete updates.password;
      await saveSettings(env.DB, updates);
      await reloadHub(env);
      await invalidatePages();
      return success({ success: true, message: 'updateSuccess' });
    }
    if (action === 'add') {
      const server = normalizeServerInput({ ...data, id: crypto.randomUUID(), timestamp: Date.now() });
      await batchStatements(env.DB, [insertServer(env.DB, server)]);
      await reloadHub(env);
      await invalidatePages();
      return success({ success: true, id: server.id, message: 'serverAdded' });
    }
    if (action === 'edit') {
      if (!isUuid(data.id)) return error('invalidServerId', 400);
      const rows = await env.DB.prepare('SELECT * FROM servers WHERE id = ?').bind(data.id).first<Record<string, unknown>>();
      if (!rows) return error('Server not found', 404);
      const server = normalizeServerInput(data, serverFromRow(rows));
      await batchStatements(env.DB, [updateServer(env.DB, server)]);
      await reloadHub(env);
      await invalidatePages();
      return success({ success: true, message: 'serverUpdated' });
    }
    if (action === 'delete') {
      if (!isUuid(data.id)) return error('invalidServerId', 400);
      await batchStatements(env.DB, historyDeleteStatements(env.DB, [data.id]));
      await reloadHub(env);
      await invalidatePages();
      return success({ success: true, message: 'serverDeleted' });
    }
    if (action === 'batch_delete') {
      if (!Array.isArray(data.ids) || data.ids.length === 0) return error('selectServersToDelete', 400);
      if (!data.ids.every(isUuid)) return error('invalidServerIdInList', 400);
      await batchStatements(env.DB, historyDeleteStatements(env.DB, data.ids));
      await reloadHub(env);
      await invalidatePages();
      return success({ success: true, message: 'batchDeleted' });
    }
    if (action === 'save_order') {
      if (!Array.isArray(data.orders) || data.orders.length === 0) return error('missingSortData', 400);
      if (!data.orders.every(isUuid)) return error('invalidSortId', 400);
      await batchStatements(env.DB, data.orders.map((id, index) => env.DB.prepare('UPDATE servers SET sort_order = ? WHERE id = ?').bind(index, id)));
      await reloadHub(env);
      await invalidatePages();
      return success({ success: true, message: 'sortOrderSaved' });
    }
    if (action === 'export_servers') {
      const rows = await env.DB.prepare('SELECT * FROM servers ORDER BY sort_order ASC, id ASC').all<Record<string, unknown>>();
      return success({ success: true, servers: rows.results ?? [], settings: exportableSettings(settings), message: 'serversExported' });
    }
    if (action === 'import_servers') {
      const importServers = Array.isArray(data.servers) ? data.servers : [];
      const importSettings = isObject(data.settings) ? data.settings : null;
      if (importServers.length === 0 && !importSettings) return error('noServersToImport', 400);
      const existing = new Set((await listServers(env.DB)).map(server => server.id));
      const statements: D1PreparedStatement[] = [];
      const skippedIds: string[] = [];
      for (const item of importServers) {
        if (!isObject(item) || !isUuid(item.id) || existing.has(item.id)) {
          skippedIds.push(isObject(item) ? text(item.id, '(invalid)') : '(invalid)');
          continue;
        }
        existing.add(item.id);
        statements.push(insertServer(env.DB, normalizeServerInput(item, serverFromRow({ ...item, id: item.id, timestamp: Number(item.timestamp) || Date.now() }))));
      }
      if (statements.length > 0) await batchStatements(env.DB, statements);
      if (importSettings) {
        const updates: SettingsValues = {};
        for (const field of SITE_FIELDS) if (!EXPORT_EXCLUDED.has(field) && isObject(importSettings.site) && importSettings.site[field] !== undefined) updates[field] = importSettings.site[field];
        for (const field of APPEARANCE_FIELDS) if (!EXPORT_EXCLUDED.has(field) && isObject(importSettings.appearance) && importSettings.appearance[field] !== undefined) updates[field] = importSettings.appearance[field];
        if (Object.keys(updates).length > 0) await saveSettings(env.DB, updates);
      }
      if (statements.length > 0) await reloadHub(env);
      await invalidatePages();
      return success({ success: true, imported: statements.length, skipped: skippedIds.length, skippedIds, message: statements.length > 0 ? 'serversImported' : 'noServersImported' });
    }
    return error('Unknown action', 400);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return error(message || 'Action failed', 400);
  }
}

export async function handleThemeOptions(request: Request, env: Env): Promise<Response> {
  let data: unknown;
  try { data = await request.json(); } catch { return error('invalidBody', 400); }
  if (!isObject(data)) return error('invalidThemeOptionsFormat', 400);
  const settings = await loadSettings(env.DB);
  if (!await checkAuth(request, env, settings)) return unauthorizedResponse();
  return saveTheme(data, env);
}
