import { Hub } from './hub.ts';
import { authorizeDataRequest, checkAuth } from './auth.ts';
import { handleAdminAPI, handleThemeOptions } from './admin.ts';
import { getServer, loadHistory } from './history.ts';
import { runNotificationChecks } from './notify.ts';
import { cachePage, isFreshPage, matchPage } from './cache.ts';
import { loadSettings, siteConfigFromSettings, sysConfigFromSettings } from './settings.ts';
import type { SettingsValues } from './ingest.ts';
import { HISTORY_RANGES } from './shared/types.ts';
import type { HistoryPoint, LiveServer, ServerStats, ServersResponse, SiteConfig } from './shared/types.ts';

export { Hub };

export interface Env {
  DB: D1Database;
  HISTORY: R2Bucket;
  HUB: DurableObjectNamespace<Hub>;
  ASSETS: Fetcher;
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

function adminPage(authenticated: boolean): string {
  if (authenticated) return '<h1>Admin</h1><section><p>The admin JSON API is ready at <code>/admin/api</code>.</p></section>';
  return `<h1>Admin login</h1><section><form id="login"><label>Username <input name="username" autocomplete="username" required></label><label>Password <input name="password" type="password" autocomplete="current-password" required></label><button type="submit">Login</button><p id="status" role="status"></p></form></section><script>document.getElementById('login').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget;const body=JSON.stringify({action:'login',username:form.username.value,password:form.password.value});const response=await fetch('/admin/api',{method:'POST',headers:{'content-type':'application/json'},body});const result=await response.json();document.getElementById('status').textContent=response.ok?'Logged in':result.error||'Login failed';if(response.ok)location.reload();});</script>`;
}

async function hubServers(env: Env): Promise<LiveServer[]> {
  const id = env.HUB.idFromName('global');
  const response = await env.HUB.get(id).fetch(new Request('https://hub/state'));
  if (!response.ok) throw new Error('Hub state unavailable');
  const data = await response.json<{ servers: LiveServer[] }>();
  return data.servers;
}

async function hubOpenPoints(env: Env, id: string, from: number, to: number): Promise<HistoryPoint[]> {
  try {
    const hubId = env.HUB.idFromName('global');
    const url = new URL('https://hub/open');
    url.searchParams.set('id', id);
    url.searchParams.set('from', String(from));
    url.searchParams.set('to', String(to));
    const response = await env.HUB.get(hubId).fetch(url);
    if (!response.ok) return [];
    const data = await response.json<{ points: HistoryPoint[] }>();
    return data.points;
  } catch {
    return [];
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

async function renderPage(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const started = performance.now();
  const url = new URL(request.url);
  const id = env.HUB.idFromName('global');
  const response = await env.HUB.get(id).fetch(new Request('https://hub/page'));
  if (!response.ok) return html('<h1>Status temporarily unavailable</h1>', 503, 'no-store');
  const data = await response.json<{ servers: LiveServer[]; settings: SettingsValues }>();
  const access = await authorizeDataRequest(request, env, data.settings);
  if (access.response) return html('<h1>Sign in required</h1>', access.response.status, 'no-store');
  let servers = data.servers;
  if (!access.authorized) servers = servers.filter(server => server.is_hidden !== '1');
  if (url.pathname.startsWith('/s/')) {
    const serverId = decodeURIComponent(url.pathname.slice(3));
    const server = servers.find(item => item.id === serverId);
    if (!server) return html('<h1>Server not found</h1>', 404, 'no-store');
    servers = [server];
  }
  const title = String(data.settings.site_title || 'CF Server Monitor');
  const page = html(placeholder(servers, title), 200, data.settings.is_public === 'true' && !access.authorized ? 'public, max-age=5, stale-while-revalidate=30' : 'no-store');
  page.headers.set('x-cache', 'MISS');
  page.headers.set('x-cfsm-render-ms', (performance.now() - started).toFixed(2));
  if (env.PAGE_CACHE !== 'false' && data.settings.is_public === 'true' && !access.authorized) ctx.waitUntil(cachePage(request.url, page));
  return page;
}

async function handlePage(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const bypass = env.BENCH_COUNTERS === 'true' && new URL(request.url).searchParams.has('__bench_no_cache');
  if (env.PAGE_CACHE !== 'false' && !bypass) {
    const cached = await matchPage(request.url);
    if (cached) {
      const headers = new Headers(cached.response.headers);
      headers.set('x-cache', isFreshPage(cached.age) ? 'HIT' : 'STALE');
      headers.set('x-cfsm-render-ms', '0.00');
      if (!isFreshPage(cached.age)) ctx.waitUntil(renderPage(request, env, ctx));
      return new Response(cached.response.body, { status: cached.response.status, statusText: cached.response.statusText, headers });
    }
  }
  return renderPage(request, env, ctx);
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
      const access = await authorizeDataRequest(request, env, settings, { bypassTurnstile: true });
      if (access.response) return access.response;
      const id = env.HUB.idFromName('global');
      return env.HUB.get(id).fetch(request);
    }

    if (url.pathname === '/admin') {
      const authenticated = await checkAuth(request, env, settings);
      return html(adminPage(authenticated), 200, 'no-store');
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
      const all = await hubServers(env);
      const servers = access.authorized ? all : all.filter(server => server.is_hidden !== '1');
      const regionStats: Record<string, number> = {};
      for (const server of servers) regionStats[server.region || 'Unknown'] = (regionStats[server.region || 'Unknown'] ?? 0) + 1;
      const response: ServersResponse = { servers, stats: statsFor(servers), regionStats, sysConfig: sysConfigFromSettings(settings) };
      return json(response, 200, dataCache(settings, access.authorized));
    }

    if (url.pathname === '/api/server') {
      const access = await authorizeDataRequest(request, env, settings);
      if (access.response) return access.response;
      const id = url.searchParams.get('id');
      if (!id) return json({ error: 'Missing ID', code: 400 }, 400);
      const server = (await hubServers(env)).find(item => item.id === id);
      if (!server || (!access.authorized && server.is_hidden === '1')) return json({ error: 'Server not found', code: 404 }, 404);
      return json({ ...server, sysConfig: sysConfigFromSettings(settings) }, 200, dataCache(settings, access.authorized));
    }

    if (url.pathname === '/api/history' || url.pathname === '/api/history/all') {
      const access = await authorizeDataRequest(request, env, settings);
      if (access.response) return access.response;
      const id = url.searchParams.get('id');
      const hours = Number(url.searchParams.get('hours') ?? 24);
      if (!id) return json({ error: 'Missing ID', code: 400 }, 400);
      if (!HISTORY_RANGES.some(range => range.hours === hours)) return json({ error: 'Invalid hours', code: 400 }, 400);
      const server = await getServer(env.DB, id);
      if (!server || (!access.authorized && server.is_hidden === '1')) return json({ error: 'Server not found', code: 404 }, 404);
      const now = Date.now();
      const open = await hubOpenPoints(env, id, now - hours * 3_600_000, now);
      const history = await loadHistory(env, { id, hours, now, open });
      if (url.pathname === '/api/history') return json(history, 200, dataCache(settings, access.authorized));
      const live = (await hubServers(env)).find(item => item.id === id) ?? { ...server, ram_total: 0, swap_total: 0, disk_total: 0, kernel_version: '', gpu_info: [] } as unknown as LiveServer;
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
