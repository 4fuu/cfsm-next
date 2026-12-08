import { Hub } from './hub.ts';
import { AUTH_COOKIE_NAME, authorizeDataRequest, checkAuth, hubViewerRequest } from './auth.ts';
import { handleAdminAPI, handleThemeOptions } from './admin.ts';
import { getServer, loadHistory } from './history.ts';
import { runNotificationChecks } from './notify.ts';
import { cachePage, isFreshPage, matchPage } from './cache.ts';
import { DEFAULT_SETTINGS, loadSettings, sanitizeAdminSettings, siteConfigFromSettings, sysConfigFromSettings } from './settings.ts';
import type { SettingsValues } from './ingest.ts';
import { DEFAULT_HISTORY_HOURS, HISTORY_RANGES } from './shared/types.ts';
import type { HistoryPoint, LatestReportUpdate, LiveServer, ServerStats, ServersResponse, SiteConfig } from './shared/types.ts';
import type { RollupBucket } from './storage/rollup.ts';
import { renderStatusPage, requestedLang } from './render/server.js';
import { renderAdminPage } from './render/admin-server.js';
import { buildAdminPageState } from './render/admin-state.js';

export { Hub };

export interface Env {
  DB: D1Database;
  HUB: DurableObjectNamespace<Hub>;
  ASSETS: Fetcher;
  HISTORY_BUCKET?: R2Bucket;
  API_SECRET: string;
  BENCH_COUNTERS?: string;
  PAGE_CACHE?: string;
  CF_WORKERS_TOKEN?: string;
  CF_ACCOUNT_ID?: string;
}

function json(data: unknown, status = 200, cacheControl = 'no-store'): Response {
  return Response.json(data, { status, headers: { 'cache-control': cacheControl } });
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function html(body: string, status = 200, cacheControl = 'public, max-age=5, stale-while-revalidate=30'): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CF Server Monitor</title><style>body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f5f4f1;color:#262523}main{max-width:960px;margin:40px auto;padding:0 24px}h1{font-size:28px;margin:0 0 24px}section{padding:16px 0;border-top:1px solid #d8d3ca}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#fdfcfa;border:1px solid #d8d3ca;border-radius:8px;padding:16px}form{display:grid;gap:12px;max-width:360px}input,button{font:inherit;padding:10px 12px}button{cursor:pointer}</style></head><body><main>${body}</main></body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': cacheControl } });
}

function placeholder(servers: LiveServer[], title = 'Servers'): string {
  const cards = servers.map(server => `<section><h2>${escapeHtml(server.name)}</h2><pre>${escapeHtml(JSON.stringify(server, null, 2))}</pre></section>`).join('');
  return `<h1>${escapeHtml(title)}</h1>${cards || '<section>No servers configured.</section>'}`;
}

async function hubState(env: Env): Promise<{ servers: LiveServer[]; latestReportUpdates: LatestReportUpdate[] }> {
  const id = env.HUB.idFromName('global');
  const response = await env.HUB.get(id).fetch(new Request('https://hub/state'));
  if (!response.ok) throw new Error('Hub state unavailable');
  return response.json<{ servers: LiveServer[]; latestReportUpdates: LatestReportUpdate[] }>();
}

async function hubServers(env: Env): Promise<LiveServer[]> {
  return (await hubState(env)).servers;
}

async function hubServer(env: Env, serverId: string): Promise<LiveServer | null> {
  const id = env.HUB.idFromName('global');
  const url = new URL('https://hub/server');
  url.searchParams.set('id', serverId);
  const response = await env.HUB.get(id).fetch(url);
  if (!response.ok) return null;
  return response.json<LiveServer>();
}

/** What the Hub still holds for a range: the samples of hours that have not closed and the minutes of days that have not. */
async function hubOpenHistory(env: Env, id: string, from: number, to: number): Promise<{ points: HistoryPoint[]; minutes: RollupBucket[]; server: LiveServer | null }> {
  const empty = { points: [], minutes: [], server: null };
  try {
    const hubId = env.HUB.idFromName('global');
    const url = new URL('https://hub/history/server');
    url.searchParams.set('id', id);
    url.searchParams.set('from', String(from));
    url.searchParams.set('to', String(to));
    const response = await env.HUB.get(hubId).fetch(url);
    if (!response.ok) return empty;
    const open = await response.json<{ points: HistoryPoint[]; minutes?: RollupBucket[]; server: LiveServer | null }>();
    return { points: open.points, minutes: open.minutes ?? [], server: open.server };
  } catch {
    return empty;
  }
}

function statsFor(servers: LiveServer[]): ServerStats {
  const online = servers.filter(server => server.is_online);
  return {
    total: servers.length,
    online: online.length,
    offline: servers.length - online.length,
    globalSpeedIn: online.reduce((sum, server) => sum + Number(server.net_in_speed || 0), 0),
    globalSpeedOut: online.reduce((sum, server) => sum + Number(server.net_out_speed || 0), 0),
    globalNetTx: online.reduce((sum, server) => sum + Number(server.net_tx || 0), 0),
    globalNetRx: online.reduce((sum, server) => sum + Number(server.net_rx || 0), 0),
  };
}

function historyCompatibilityPoint(point: HistoryPoint, server: LiveServer): Record<string, unknown> {
  const { ts, ...values } = point;
  const row: Record<string, unknown> = { timestamp: ts, ...values };
  row.ram_total = server.ram_total;
  row.swap_total = server.swap_total;
  row.disk_total = server.disk_total;
  row.region = server.region;
  row.kernel_version = server.kernel_version;
  row.gpu_info = typeof server.gpu_info === 'string' ? server.gpu_info : JSON.stringify(server.gpu_info ?? []);
  const diskKeys = ['disk_read_bps', 'disk_write_bps', 'disk_read_iops', 'disk_write_iops', 'disk_await_ms', 'disk_util'] as const;
  if (diskKeys.some(key => typeof row[key] === 'number')) {
    row.disk = {
      read_bps: row.disk_read_bps, write_bps: row.disk_write_bps, read_iops: row.disk_read_iops,
      write_iops: row.disk_write_iops, await_ms: row.disk_await_ms, util: row.disk_util,
    };
  }
  return row;
}

function dataCache(settings: SettingsValues, authorized: boolean): string {
  return settings.is_public !== 'true' || authorized ? 'no-store' : 'public, max-age=5';
}

const cssCache = new Map<string, Promise<string>>();
function pageCss(env: Env, route: 'dashboard' | 'detail' | 'admin'): Promise<string> {
  let pending = cssCache.get(route);
  if (!pending) {
    pending = env.ASSETS.fetch(new Request(`https://assets.invalid/assets/${route}.css`))
      .then((response) => {
        if (!response.ok) throw new Error(`Missing ${route} stylesheet`);
        return response.text();
      });
    cssCache.set(route, pending);
  }
  return pending;
}

async function renderPage(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const started = performance.now();
  const url = new URL(request.url);
  const detail = url.pathname.startsWith('/s/');
  const id = env.HUB.idFromName('global');
  const response = await env.HUB.get(id).fetch(new Request('https://hub/page'));
  if (!response.ok) {
    const config = siteConfigFromSettings(DEFAULT_SETTINGS, false, false, null);
    const css = await pageCss(env, url.pathname.startsWith('/s/') ? 'detail' : 'dashboard');
    return new Response(await renderStatusPage({
      config,
      servers: [],
      now: Date.now(),
      lang: requestedLang(request, config.default_language),
      route: { id: null, tab: 'resources' },
      error: '无法连接到 CF-Server-Monitor 后端',
      css,
    }), { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  const data = await response.json<{ servers: LiveServer[]; settings: SettingsValues }>();
  const config = siteConfigFromSettings(data.settings, false, false, null);
  const access = await authorizeDataRequest(request, env, data.settings, { requireAuthorized: detail });
  const lang = requestedLang(request, config.default_language);
  const css = await pageCss(env, detail ? 'detail' : 'dashboard');
  if (access.response) {
    const status = access.response.status;
    const config = siteConfigFromSettings(data.settings, access.authorized, access.verified, access.turnstileVerified);
    const page = new Response(await renderStatusPage({
      config: detail ? { ...config, is_public: false } : config,
      servers: [],
      now: Date.now(),
      lang,
      route: { id: detail ? decodeURIComponent(url.pathname.slice(3)) : null, tab: url.searchParams.get('tab') === 'latency' ? 'latency' : 'resources' },
      css,
    }), { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    page.headers.set('x-cfsm-render-ms', (performance.now() - started).toFixed(2));
    return page;
  }
  let servers = data.servers;
  if (!access.authorized) servers = servers.filter(server => server.is_hidden !== '1');
  let route: { id: string | null; tab: 'resources' | 'latency' } = { id: null, tab: 'resources' };
  let history: Awaited<ReturnType<typeof loadHistory>> | undefined;
  let notFound = false;
  if (detail) {
    const serverId = decodeURIComponent(url.pathname.slice(3));
    const server = servers.find(item => item.id === serverId);
    route = { id: serverId, tab: url.searchParams.get('tab') === 'latency' ? 'latency' : 'resources' };
    if (server) {
      servers = [server];
      const requestedHours = Number(url.searchParams.get('hours') ?? DEFAULT_HISTORY_HOURS);
      const hours = HISTORY_RANGES.some(range => range.hours === requestedHours) ? requestedHours : DEFAULT_HISTORY_HOURS;
      const now = Date.now();
      const open = await hubOpenHistory(env, serverId, now - hours * 3_600_000, now);
      history = await loadHistory(env, { id: serverId, hours, now, open: open.points, openMinutes: open.minutes });
    } else {
      notFound = true;
    }
  }
  const publicConfig = siteConfigFromSettings(data.settings, access.authorized, access.verified, access.turnstileVerified);
  const page = new Response(await renderStatusPage({ config: publicConfig, servers, now: Date.now(), lang, route, history, css }), {
    status: notFound ? 404 : 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': notFound ? 'no-store' : data.settings.is_public === 'true' && !access.authorized ? 'public, max-age=5, stale-while-revalidate=30' : 'no-store',
      'x-cfsm-lang': lang,
      'x-cfsm-default-language': String(publicConfig.default_language ?? 'auto'),
    },
  });
  page.headers.set('x-cache', 'MISS');
  page.headers.set('x-cfsm-render-ms', (performance.now() - started).toFixed(2));
  if (!notFound && env.PAGE_CACHE !== 'false' && data.settings.is_public === 'true' && !access.authorized && !url.searchParams.has('lang') && !url.searchParams.has('language')) ctx.waitUntil(cachePage(request.url, page));
  return page;
}

interface RenderedPage {
  body: string;
  status: number;
  statusText: string;
  headers: Headers;
}

const pageRenders = new Map<string, Promise<RenderedPage>>();

function renderPageSnapshot(request: Request, env: Env, ctx: ExecutionContext): Promise<RenderedPage> {
  return renderPage(request, env, ctx).then(async (response) => ({
    body: await response.text(),
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  }));
}

function renderPageOnce(request: Request, env: Env, ctx: ExecutionContext): Promise<RenderedPage> {
  if (['authorization', 'cookie', 'x-app-password', 'x-turnstile-token', 'x-turnstile-verified'].some((name) => request.headers.has(name))) {
    return renderPageSnapshot(request, env, ctx);
  }
  const key = `${request.url}\n${request.headers.get('accept-language') ?? ''}`;
  const current = pageRenders.get(key);
  if (current) return current;
  const pending = renderPageSnapshot(request, env, ctx);
  pageRenders.set(key, pending);
  void pending.then(() => pageRenders.delete(key), () => pageRenders.delete(key));
  return pending;
}

async function handlePage(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const bypass = env.BENCH_COUNTERS === 'true' && url.searchParams.has('__bench_no_cache');
  if (env.PAGE_CACHE !== 'false' && !bypass && !url.pathname.startsWith('/s/')) {
    const cached = await matchPage(request.url);
    if (cached) {
      const explicit = url.searchParams.has('lang') || url.searchParams.has('language');
      const cachedDefault = cached.response.headers.get('x-cfsm-default-language') ?? 'auto';
      const cachedLang = cached.response.headers.get('x-cfsm-lang');
      const wantedLang = requestedLang(request, cachedDefault);
      if (!explicit && cachedLang === wantedLang) {
        const headers = new Headers(cached.response.headers);
        headers.set('x-cache', isFreshPage(cached.age) ? 'HIT' : 'STALE');
        headers.set('x-cfsm-render-ms', '0.00');
        if (!isFreshPage(cached.age)) ctx.waitUntil(renderPageOnce(request, env, ctx).then(() => {}));
        return new Response(cached.response.body, { status: cached.response.status, statusText: cached.response.statusText, headers });
      }
    }
  }
  const rendered = await renderPageOnce(request, env, ctx);
  return new Response(rendered.body, { status: rendered.status, statusText: rendered.statusText, headers: rendered.headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return json({ ok: true });
    if (url.pathname === '/api/bench/counters') {
      if (env.BENCH_COUNTERS !== 'true') return json({ error: 'Not found', code: 404 }, 404);
      const id = env.HUB.idFromName('global');
      return env.HUB.get(id).fetch(new Request('https://hub/stats'));
    }
    if (url.pathname === '/update') {
      if (request.method !== 'POST' && request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Method not allowed', code: 405 }, 405);
      const id = env.HUB.idFromName('global');
      return env.HUB.get(id).fetch(request);
    }
    if (url.pathname === '/admin/api' && request.method === 'POST') return handleAdminAPI(request, env);
    if (url.pathname === '/api/theme_options' && request.method === 'POST') return handleThemeOptions(request, env);

    if (url.pathname === '/' || url.pathname.startsWith('/s/')) return handlePage(request, env, ctx);

    const settings = await loadSettings(env.DB);
    if (url.pathname === '/api/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Expected WebSocket upgrade', code: 426 }, 426);
      const subscribe = url.searchParams.get('subscribe');
      const access = await authorizeDataRequest(request, env, settings, { bypassTurnstile: true, requireAuthorized: Boolean(subscribe && subscribe !== 'all') });
      if (access.response) return access.response;
      const id = env.HUB.idFromName('global');
      return env.HUB.get(id).fetch(hubViewerRequest(request, access.authorized));
    }

    if (url.pathname === '/admin') {
      const authenticated = await checkAuth(request, env, settings);
      const expired = !authenticated && (request.headers.get('cookie') ?? '').split(';').some((part) => part.trim().startsWith(`${AUTH_COOKIE_NAME}=`));
      const now = Date.now();
      let servers: LiveServer[] = [];
      let notice: string | null = null;
      if (authenticated) {
        try {
          servers = await hubServers(env);
        } catch {
          notice = 'Status temporarily unavailable';
        }
      }
      const state = buildAdminPageState({
        settings: authenticated ? sanitizeAdminSettings(settings) : settings,
        servers,
        authenticated,
        expired,
        lang: requestedLang(request, settings.default_language),
        host: url.host,
        now,
        apiSecret: authenticated ? env.API_SECRET : undefined,
        version: siteConfigFromSettings(settings, authenticated, false, null).version,
        section: url.searchParams.get('section'),
        screen: url.searchParams.get('screen'),
        edit: url.searchParams.get('edit'),
        error: url.searchParams.get('error'),
        notice: notice ?? url.searchParams.get('notice'),
        confirm: url.searchParams.get('confirm'),
        ids: url.searchParams.get('ids'),
      });
      const css = await pageCss(env, 'admin');
      return new Response(await renderAdminPage(state, css), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    if (url.pathname === '/api/config') {
      const access = await authorizeDataRequest(request, env, settings, { configWithoutTokenBypass: true });
      if (access.response) return access.response;
      const authorized = await checkAuth(request, env, settings);
      const config: SiteConfig = siteConfigFromSettings(settings, authorized, access.verified, access.turnstileVerified);
      return json(config, 200, dataCache(settings, access.authorized));
    }

    if (url.pathname === '/api/servers') {
      const access = await authorizeDataRequest(request, env, settings);
      if (access.response) return access.response;
      const { servers: all, latestReportUpdates } = await hubState(env);
      const servers = access.authorized ? all : all.filter(server => server.is_hidden !== '1');
      const visible = new Set(servers.map(server => server.id));
      const regionStats: Record<string, number> = {};
      for (const server of servers) regionStats[server.region || 'Unknown'] = (regionStats[server.region || 'Unknown'] ?? 0) + 1;
      const response: ServersResponse = { servers, latestReportUpdates: latestReportUpdates.filter(update => visible.has(update.serverId)), stats: statsFor(servers), regionStats, sysConfig: sysConfigFromSettings(settings) };
      return json(response, 200, dataCache(settings, access.authorized));
    }

    if (url.pathname === '/api/server') {
      const access = await authorizeDataRequest(request, env, settings, { requireAuthorized: true });
      if (access.response) return access.response;
      const id = url.searchParams.get('id');
      if (!id) return json({ error: 'Missing ID', code: 400 }, 400);
      const server = await hubServer(env, id);
      if (!server) return json({ error: 'Server not found', code: 404 }, 404);
      return json({ ...server, sysConfig: sysConfigFromSettings(settings) }, 200, dataCache(settings, access.authorized));
    }

    if (url.pathname === '/api/speed') {
      const access = await authorizeDataRequest(request, env, settings);
      if (access.response) return access.response;
      const { servers: all } = await hubState(env);
      const servers = access.authorized ? all : all.filter(server => server.is_hidden !== '1');
      const now = Date.now();
      const hours = HISTORY_RANGES[0]!.hours;
      const windows = await Promise.all(servers.map(async (server) => {
        const open = await hubOpenHistory(env, server.id, now - hours * 3_600_000, now);
        const history = await loadHistory(env, { id: server.id, hours, now, open: open.points, openMinutes: open.minutes });
        return {
          id: server.id,
          points: history.points.map(point => ({ ts: point.ts, rx: point.net_in_speed ?? 0, tx: point.net_out_speed ?? 0 })),
          gaps: history.gaps,
        };
      }));
      return json({ servers: windows }, 200, dataCache(settings, access.authorized));
    }

    if (url.pathname === '/api/history' || url.pathname === '/api/history/all') {
      const access = await authorizeDataRequest(request, env, settings, { requireAuthorized: true });
      if (access.response) return access.response;
      const id = url.searchParams.get('id');
      const hours = Number(url.searchParams.get('hours') ?? 24);
      if (!id) return json({ error: 'Missing ID', code: 400 }, 400);
      if (!HISTORY_RANGES.some(range => range.hours === hours)) return json({ error: 'Invalid hours', code: 400 }, 400);
      const server = await getServer(env.DB, id);
      if (!server) return json({ error: 'Server not found', code: 404 }, 404);
      const now = Date.now();
      const open = await hubOpenHistory(env, id, now - hours * 3_600_000, now);
      const history = await loadHistory(env, { id, hours, now, open: open.points, openMinutes: open.minutes });
      if (url.pathname === '/api/history') return json(history, 200, dataCache(settings, access.authorized));
      const live = open.server ?? { ...server, ram_total: 0, swap_total: 0, disk_total: 0, kernel_version: '', gpu_info: [] } as unknown as LiveServer;
      const rows = history.points.map(point => historyCompatibilityPoint(point, live));
      const response = new Response(JSON.stringify(rows), { headers: { 'content-type': 'application/json', 'cache-control': dataCache(settings, access.authorized), 'x-cache': 'MISS' } });
      return response;
    }

    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
    return json({ error: 'Not found', code: 404 }, 404);
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runNotificationChecks(env));
  },
};
