// Regenerates test/fixtures.ts from a live `/api/servers` response, so fixtures match
// the real payload shape instead of a hand-written guess.
// usage: node scripts/fixtures-from-live.mjs <base-url> [out-file]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const [base, outArg] = process.argv.slice(2);
if (!base) {
  console.error('usage: fixtures-from-live.mjs <base-url> [out-file]');
  process.exit(2);
}
const out = resolve(outArg || 'test/fixtures.ts');
const KEYS = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];

const live = await (await fetch(`${base.replace(/\/$/, '')}/api/servers`)).json();

const servers = live.servers.map((s) => {
  const { ping = [], loss = [], ...rest } = s;
  const latency_window = ping.map((p, i) => {
    const pt = { ts: p.ts };
    for (const k of KEYS) {
      const v = p[k];
      if (v !== undefined && v !== false) pt[k] = v;
      void (loss[i] || {})[k];
    }
    return pt;
  });
  const pingMap = {};
  const lossMap = {};
  for (const k of KEYS) {
    pingMap[k] = rest[`ping_${k}`] ?? false;
    lossMap[k] = rest[`loss_${k}`] ?? false;
    delete rest[`ping_${k}`];
    delete rest[`loss_${k}`];
  }
  const out = {
    ...rest,
    ping: pingMap,
    loss: lossMap,
    latency_window,
    last_seen_ts: rest.last_updated,
    is_online: true,
  };
  delete out.bandwidth;
  delete out.note;
  delete out.auto_update;
  return out;
});

const literal = (v) => JSON.stringify(v, null, 2);

const source = `// Fixture fleet for tests and local rendering. Shape is the live \`/api/servers\`
// response of the current deployment (${servers.length} servers), mapped to \`LiveServer\`.
// Regenerate: node scripts/fixtures-from-live.mjs <base-url>
import type { HistoryResponse, LiveServer, ServerStats, SiteConfig, SysConfig } from '../src/shared/types.ts';

export const FIXTURE_SERVERS: LiveServer[] = ${literal(servers)};

export const FIXTURE_STATS: ServerStats = ${literal(live.stats)};

export const FIXTURE_REGION_STATS: Record<string, number> = ${literal(live.regionStats ?? {})};

export const FIXTURE_SYS_CONFIG: SysConfig = ${literal(live.sysConfig ?? {})};

export const FIXTURE_SITE_CONFIG: SiteConfig = {
  version: 'cfsm-next',
  is_public: true,
  authorization: false,
  turnstile_enabled: false,
  turnstile_login_enabled: false,
  turnstile_site_key: '',
  site_title: '4fu Servers',
  default_language: 'zh',
  preferred_theme: 'auto',
  theme_options: {
    show_summary: true, show_globe: true, show_toolbar: true, show_groups: true,
    color_mode: 'auto', show_price: true, show_cost: true, primary_currency: 'CNY',
    show_ping: true, ping_style: 'blocks', ping_layout: 'rows', pond: false, scene: 'pond',
  },
  verified: false,
  turnstile_verified: null,
  frontend_ws_timeout_minutes: 0,
  long_history_points: 120,
  latency_window: { points: 20, hours: 2 },
};

/** The same fleet with one server offline, to exercise the offline state. */
export function withOffline(id: string, offlineForMs = 37 * 60_000): LiveServer[] {
  const seen = Date.now() - offlineForMs;
  return FIXTURE_SERVERS.map((s) => (s.id === id
    ? { ...s, is_online: false, last_seen_ts: seen, last_updated: seen, timestamp: seen, latency_window: [] }
    : s));
}

/** Deterministic pseudo-random series, so chart tests are stable. */
export function fixtureHistory(
  id: string,
  hours: number,
  stepMs: number,
  now = 1_796_566_070_000,
): HistoryResponse {
  let seed = 0;
  for (const ch of id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  const start = now - hours * 3_600_000;
  const points = [];
  for (let ts = start; ts <= now; ts += stepMs) {
    const wave = Math.sin((ts / 3_600_000) * 2.2);
    points.push({
      ts,
      n: 1,
      cpu: +(12 + 6 * wave + rand() * 3).toFixed(2),
      cpu_max: +(18 + 6 * wave + rand() * 5).toFixed(2),
      load_avg: [(0.4 + 0.2 * wave).toFixed(2), '0.35', '0.30'].join(' '),
      ram_used: Math.round(420 + 60 * wave + rand() * 20),
      ram_used_max: Math.round(460 + 60 * wave + rand() * 30),
      ram_total: 956,
      swap_used: 63,
      swap_total: 2047,
      disk_used: 5905,
      disk_total: 15228,
      net_in_speed: Math.round(20000 + 12000 * wave + rand() * 8000),
      net_in_speed_max: Math.round(40000 + 12000 * wave + rand() * 12000),
      net_out_speed: Math.round(12000 + 6000 * wave + rand() * 5000),
      net_out_speed_max: Math.round(25000 + 6000 * wave + rand() * 9000),
      net_rx: 20569573789 + Math.round(((ts - start) / 1000) * 20000),
      net_tx: 21172667387 + Math.round(((ts - start) / 1000) * 12000),
      processes: Math.round(115 + 8 * wave),
      tcp_conn: Math.round(15 + 5 * wave),
      udp_conn: 6,
      disk_read_bps: Math.round(rand() * 50000),
      disk_write_bps: Math.round(8000 + rand() * 20000),
      disk_read_iops: +(rand() * 4).toFixed(2),
      disk_write_iops: +(1 + rand() * 3).toFixed(2),
      disk_await_ms: +(0.3 + rand() * 0.5).toFixed(2),
      disk_util: +(rand() * 3).toFixed(2),
      ping_ct: Math.round(150 + 8 * wave + rand() * 6),
      ping_ct_max: Math.round(158 + 8 * wave + rand() * 10),
      loss_ct: 0,
      ping_cu: Math.round(170 + 6 * wave + rand() * 6),
      ping_cu_max: Math.round(178 + 6 * wave + rand() * 10),
      loss_cu: 0,
      ping_cm: Math.round(190 + 10 * wave + rand() * 8),
      ping_cm_max: Math.round(200 + 10 * wave + rand() * 12),
      loss_cm: rand() < 0.05 ? 33 : 0,
      ping_bd: null,
      ping_bd_max: null,
      loss_bd: null,
    });
  }
  const resolution = stepMs >= 3_600_000 ? '1h' : stepMs >= 300_000 ? '5m' : stepMs >= 60_000 ? '1m' : 'raw';
  return { id, hours, resolution, step: stepMs, points, gaps: [] };
}
`;

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, source);
console.log(`wrote ${out} (${servers.length} servers, ${source.length} bytes)`);
