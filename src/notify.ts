import { DEFAULT_SETTINGS, loadSettings } from './settings.ts';
import type { SettingsValues } from './ingest.ts';
import { listServers } from './history.ts';
import type { StoredServer } from './history.ts';
import type { LiveServer } from './shared/types.ts';
import type { Env } from './index.ts';

export interface NotificationContext {
  event?: string;
  client?: string;
  clients?: string[];
  count?: number;
  message?: string;
  eventId?: string;
}

interface NotificationEnv {
  DB?: D1Database;
}

function renderTemplate(template: string, values: Record<string, unknown>, jsonString = false): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_, key: string) => {
    const value = values[key] ?? '';
    return jsonString ? JSON.stringify(String(value)).slice(1, -1) : String(value);
  });
}

function formatTime(settings: SettingsValues, now: number): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: String(settings.notification_timezone || 'UTC'), year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format(new Date(now));
  } catch {
    return new Date(now).toISOString();
  }
}

function parseHeaders(raw: string, values: Record<string, unknown>): Headers {
  const headers = new Headers();
  const rendered = renderTemplate(raw, values).trim();
  if (!rendered) return headers;
  if (rendered.startsWith('{')) {
    const parsed = JSON.parse(rendered) as Record<string, unknown>;
    for (const [key, value] of Object.entries(parsed)) {
      if (!/^(host|content-length)$/i.test(key)) headers.set(key, String(value ?? ''));
    }
    return headers;
  }
  for (const line of rendered.split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    if (!/^(host|content-length)$/i.test(key)) headers.set(key, line.slice(index + 1).trim());
  }
  return headers;
}

async function eventAlreadySent(db: D1Database | undefined, eventId: string | undefined): Promise<boolean> {
  if (!db || !eventId) return false;
  const row = await db.prepare('SELECT id FROM webhook_events WHERE id = ?').bind(eventId).first();
  return Boolean(row);
}

async function recordEvent(db: D1Database | undefined, eventId: string | undefined): Promise<void> {
  if (!db || !eventId) return;
  await db.prepare('INSERT OR IGNORE INTO webhook_events (id, created_at) VALUES (?, ?)').bind(eventId, Date.now()).run();
}

export async function sendNotification(settings: SettingsValues, message: string, context: NotificationContext = {}, env: NotificationEnv = {}): Promise<string | null> {
  const clients = context.clients?.length ? context.clients : context.client ? [context.client] : ['CF Server Monitor'];
  const values: Record<string, unknown> = {
    title: 'Cloudflare Server Monitor',
    event: context.event ?? 'Notification',
    emoji: '',
    client: clients.join(', '),
    clients: clients.join(', '),
    count: String(context.count ?? clients.length),
    message,
    notification: message,
    time: formatTime(settings, Date.now()),
  };
  const formatted = renderTemplate(String(settings.notification_template || DEFAULT_SETTINGS.notification_template), values) || message;
  values.notification = formatted;
  try {
    if (await eventAlreadySent(env.DB, context.eventId)) return null;
    if (settings.notification_webhook_enabled === 'true') {
      const method = String(settings.notification_webhook_method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
      const format = ['json', 'form', 'text'].includes(String(settings.notification_webhook_format)) ? String(settings.notification_webhook_format) : 'json';
      const url = new URL(renderTemplate(String(settings.notification_webhook_url || ''), values));
      const headers = parseHeaders(String(settings.notification_webhook_headers || ''), values);
      const rawBody = renderTemplate(String(settings.notification_webhook_body || DEFAULT_SETTINGS.notification_webhook_body), values, true);
      let body = rawBody;
      if (format === 'json') {
        let parsed: unknown;
        try { parsed = JSON.parse(rawBody); } catch { parsed = { title: values.title, content: values.notification }; }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = { title: values.title, content: values.notification };
        const object = parsed as Record<string, unknown>;
        object.title = object.title ?? values.title;
        object.content = object.content ?? values.notification;
        body = JSON.stringify(object);
      } else if (format === 'form') {
        try {
          const parsed = JSON.parse(rawBody) as Record<string, unknown>;
          body = new URLSearchParams(Object.entries(parsed).map(([key, value]) => [key, String(value ?? '')])).toString();
        } catch { body = new URLSearchParams({ title: String(values.title), content: String(values.notification) }).toString(); }
      }
      if (method === 'GET') {
        for (const [key, value] of new URLSearchParams(body)) url.searchParams.set(key, value);
      } else if (!headers.has('content-type')) {
        headers.set('content-type', format === 'json' ? 'application/json' : format === 'form' ? 'application/x-www-form-urlencoded' : 'text/plain; charset=utf-8');
      }
      const response = await fetch(url, { method, headers, ...(method === 'GET' ? {} : { body }), signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return `Webhook returned ${response.status}`;
      await recordEvent(env.DB, context.eventId);
      return null;
    }
    const token = String(settings.tg_bot_token || '').trim();
    const chatId = String(settings.tg_chat_id || '').trim();
    if (token && chatId) {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text: formatted }), signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return `Telegram returned ${response.status}`;
      await recordEvent(env.DB, context.eventId);
      return null;
    }
    return 'No notification target configured';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function readSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

async function writeSetting(db: D1Database, key: string, value: string): Promise<void> {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}

function parseSetting<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

async function hubServers(env: Env): Promise<Map<string, LiveServer>> {
  try {
    const id = env.HUB.idFromName('global');
    const response = await env.HUB.get(id).fetch(new Request('https://hub/notify'));
    if (!response.ok) return new Map();
    const data = await response.json<{ servers: LiveServer[] }>();
    return new Map(data.servers.map(server => [server.id, server]));
  } catch {
    return new Map();
  }
}

export async function checkOfflineNotifications(env: Env, settings: SettingsValues, servers: StoredServer[], live: Map<string, LiveServer>, now = Date.now()): Promise<void> {
  const notifyMinutes = Number(settings.tg_notify || 0);
  if (notifyMinutes <= 0) return;
  const raw = await readSetting(env.DB, 'alert_state');
  const state = parseSetting<Record<string, boolean>>(raw, {});
  const offline: StoredServer[] = [];
  const recovered: StoredServer[] = [];
  for (const server of servers) {
    if (server.offline_notify_disabled === '1') continue;
    const lastSeen = live.get(server.id)?.last_seen_ts ?? server.last_seen_ts;
    const threshold = Math.max(notifyMinutes * 60_000, 6 * 60_000, server.report_interval * 3000);
    const isOffline = !lastSeen || now - lastSeen > threshold;
    if (isOffline && !state[server.id]) {
      state[server.id] = true;
      offline.push(server);
    } else if (!isOffline && state[server.id]) {
      delete state[server.id];
      recovered.push(server);
    }
  }
  if (offline.length > 0 || recovered.length > 0) await writeSetting(env.DB, 'alert_state', JSON.stringify(state));
  if (offline.length > 0) await sendNotification(settings, offline.map(server => `${server.name}: offline`).join('\n'), { event: 'Servers offline', clients: offline.map(server => server.name), count: offline.length, eventId: `offline:${offline.map(server => server.id).sort().join(',')}:${Math.floor(now / 3_600_000)}` }, env);
  if (recovered.length > 0) await sendNotification(settings, recovered.map(server => `${server.name}: recovered`).join('\n'), { event: 'Servers recovered', clients: recovered.map(server => server.name), count: recovered.length, eventId: `recovered:${recovered.map(server => server.id).sort().join(',')}:${Math.floor(now / 3_600_000)}` }, env);
}

interface ResourceRule {
  id: string;
  name?: string;
  metric: string;
  threshold: number;
  servers?: string[];
  intervalMinutes?: number;
  mode?: string;
}

function resourceValue(rule: ResourceRule, server: StoredServer, live: LiveServer | undefined): number {
  const current = live;
  if (!current) return 0;
  switch (rule.metric) {
    case 'cpu': return Number(current.cpu) || 0;
    case 'ram': return current.ram_total > 0 ? Number(current.ram_used) / current.ram_total * 100 : 0;
    case 'disk': return current.disk_total > 0 ? Number(current.disk_used) / current.disk_total * 100 : 0;
    case 'netIn': return Number(current.net_in_speed) || 0;
    case 'netOut': return Number(current.net_out_speed) || 0;
    case 'tcpConn': return Number(current.tcp_conn) || 0;
    case 'udpConn': return Number(current.udp_conn) || 0;
    default: return 0;
  }
}

function resourceThreshold(rule: ResourceRule): number {
  if (rule.metric === 'netIn' || rule.metric === 'netOut') return Number(rule.threshold) * 1_000_000 / 8;
  return Number(rule.threshold);
}

export async function checkResourceNotifications(env: Env, settings: SettingsValues, servers: StoredServer[], live: Map<string, LiveServer>, now = Date.now()): Promise<void> {
  const rules = Array.isArray(settings.resource_alert_rules) ? settings.resource_alert_rules as ResourceRule[] : [];
  if (rules.length === 0) return;
  const raw = await readSetting(env.DB, 'resource_alert_state');
  const state = parseSetting<Record<string, { status: string; lastSent: number }>>(raw, {});
  let changed = false;
  for (const rule of rules) {
    const targets = rule.servers?.length ? servers.filter(server => rule.servers?.includes(server.id)) : servers;
    for (const server of targets) {
      const key = `${rule.id}:${server.id}`;
      const value = resourceValue(rule, server, live.get(server.id));
      const threshold = resourceThreshold(rule);
      const active = value >= threshold;
      const previous = state[key];
      if (active && previous?.status !== 'active') {
        state[key] = { status: 'active', lastSent: now };
        changed = true;
        await sendNotification(settings, `${server.name}: ${rule.name || rule.metric} ${value.toFixed(2)} >= ${threshold.toFixed(2)}`, { event: 'Resource alert', clients: [server.name], eventId: `resource:${key}:${now}` }, env);
      } else if (active && previous?.status === 'active' && rule.mode === 'continuous' && now - previous.lastSent >= Math.max(5, Number(rule.intervalMinutes) || 5) * 60_000) {
        previous.lastSent = now;
        changed = true;
        await sendNotification(settings, `${server.name}: ${rule.name || rule.metric} ${value.toFixed(2)} >= ${threshold.toFixed(2)}`, { event: 'Resource alert', clients: [server.name], eventId: `resource:${key}:${now}` }, env);
      } else if (!active && previous?.status === 'active') {
        state[key] = { status: 'recovered', lastSent: now };
        changed = true;
        await sendNotification(settings, `${server.name}: ${rule.name || rule.metric} recovered`, { event: 'Resource recovered', clients: [server.name], eventId: `resource-recovered:${key}:${now}` }, env);
      }
    }
  }
  if (changed) await writeSetting(env.DB, 'resource_alert_state', JSON.stringify(state));
}

function trafficLimitBytes(value: string): number {
  const match = String(value || '').trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(TB|GB|MB|KB|B)?$/i);
  if (!match) return 0;
  const units: Record<string, number> = { B: 1, KB: 1000, MB: 1_000_000, GB: 1_000_000_000, TB: 1_000_000_000_000 };
  return Number(match[1]) * (units[(match[2] || 'GB').toUpperCase()] ?? 0);
}

export async function checkTrafficNotifications(env: Env, settings: SettingsValues, servers: StoredServer[], live: Map<string, LiveServer>, now = Date.now()): Promise<void> {
  const globalThreshold = Number(settings.traffic_alert_threshold || 0);
  if (globalThreshold <= 0 && servers.every(server => server.traffic_alert_percent === null)) return;
  for (const server of servers) {
    const limit = trafficLimitBytes(server.traffic_limit);
    if (limit <= 0) continue;
    const threshold = server.traffic_alert_percent ?? globalThreshold;
    if (threshold <= 0) continue;
    const current = live.get(server.id);
    const used = server.traffic_calc_type === 'monthly'
      ? Number(current?.net_rx_monthly ?? 0) + Number(current?.net_tx_monthly ?? 0)
      : Number(current?.net_rx ?? 0) + Number(current?.net_tx ?? 0);
    const percent = used / limit * 100;
    let state: { u: number; th: number; lim: number } | null = null;
    try { state = server.traffic_alert_state ? JSON.parse(server.traffic_alert_state) as { u: number; th: number; lim: number } : null; } catch { state = null; }
    if (state && used < state.u * 0.5) {
      await env.DB.prepare('UPDATE servers SET traffic_alert_state = NULL WHERE id = ?').bind(server.id).run();
      continue;
    }
    if (state && state.th === threshold && state.lim === limit) continue;
    if (percent < threshold) continue;
    const error = await sendNotification(settings, `${server.name}: traffic ${percent.toFixed(1)}% (${(used / 1_000_000_000).toFixed(1)} GB / ${(limit / 1_000_000_000).toFixed(1)} GB)`, { event: 'Traffic alert', clients: [server.name], eventId: `traffic:${server.id}:${Math.floor(used / limit * 100)}:${threshold}` }, env);
    if (error) continue;
    await env.DB.prepare('UPDATE servers SET traffic_alert_state = ? WHERE id = ?').bind(JSON.stringify({ u: used, th: threshold, lim: limit }), server.id).run();
  }
}

function zonedDateSerial(timestamp: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return Math.floor(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)) / 86_400_000);
}

function dateSerial(value: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return Number.NaN;
  return Math.floor(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000);
}

export async function checkExpiryNotifications(env: Env, settings: SettingsValues, servers: StoredServer[], now = Date.now()): Promise<void> {
  const reminderDays = Number(settings.expire_reminder || 0);
  if (reminderDays <= 0) return;
  const timezone = String(settings.notification_timezone || 'UTC');
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hour12: false }).format(new Date(now)));
  if (hour !== Number(settings.expire_notification_time || 12)) return;
  const today = zonedDateSerial(now, timezone);
  const stateKey = String(today);
  if (await readSetting(env.DB, 'expire_notification_state') === stateKey) return;
  const expiring = servers.filter(server => {
    if (server.auto_renewal === '1' || !server.expire_date) return false;
    const days = dateSerial(server.expire_date) - today;
    return Number.isFinite(days) && days >= 0 && days <= reminderDays;
  });
  if (expiring.length === 0) return;
  const error = await sendNotification(settings, expiring.map(server => `${server.name}: expires ${server.expire_date}`).join('\n'), { event: 'Expiry reminder', clients: expiring.map(server => server.name), count: expiring.length, eventId: `expiry:${stateKey}:${expiring.map(server => server.id).sort().join(',')}` }, env);
  if (!error) await writeSetting(env.DB, 'expire_notification_state', stateKey);
}

export async function runNotificationChecks(env: Env, now = Date.now()): Promise<void> {
  const settings = await loadSettings(env.DB);
  const offlineEnabled = Number(settings.tg_notify || 0) > 0;
  const resourceEnabled = Array.isArray(settings.resource_alert_rules) && settings.resource_alert_rules.length > 0;
  const expiryEnabled = Number(settings.expire_reminder || 0) > 0;
  const trafficEnabled = Number(settings.traffic_alert_threshold || 0) > 0 || await hasTrafficAlertTargets(env.DB);
  if (!offlineEnabled && !resourceEnabled && !expiryEnabled && !trafficEnabled) return;

  const servers = await listServers(env.DB);
  const live = offlineEnabled || resourceEnabled || trafficEnabled ? await hubServers(env) : new Map<string, LiveServer>();
  const checks = [
    () => checkOfflineNotifications(env, settings, servers, live, now),
    () => checkResourceNotifications(env, settings, servers, live, now),
    () => checkTrafficNotifications(env, settings, servers, live, now),
    () => checkExpiryNotifications(env, settings, servers, now),
  ];
  for (const check of checks) {
    try { await check(); } catch (error) { console.warn('[notify] check failed', error instanceof Error ? error.message : String(error)); }
  }
  try { await cleanupWebhookEvents(env.DB, now); } catch (error) { console.warn('[notify] webhook cleanup failed', error instanceof Error ? error.message : String(error)); }
}

async function hasTrafficAlertTargets(db: D1Database): Promise<boolean> {
  const row = await db.prepare('SELECT 1 AS present FROM servers WHERE traffic_alert_percent IS NOT NULL LIMIT 1').first<{ present: number }>();
  return Boolean(row);
}

async function cleanupWebhookEvents(db: D1Database, now: number): Promise<void> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind('webhook_events_cleanup_at').first<{ value: string }>();
  const last = Number(row?.value ?? 0);
  if (now - last < 24 * 3_600_000) return;
  await db.prepare('DELETE FROM webhook_events WHERE created_at < ?').bind(now - 7 * 24 * 3_600_000).run();
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind('webhook_events_cleanup_at', String(now)).run();
}

export async function sendTestNotification(settings: SettingsValues, env: Env): Promise<string | null> {
  return sendNotification(settings, 'This is a test notification from CF Server Monitor.', { event: 'Test notification', clients: ['CF Server Monitor'], count: 1, eventId: `test:${Date.now()}` }, env);
}
