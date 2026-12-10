import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { HISTORY_SCHEMA_SQL } from '../src/storage/d1.ts';
import { decodeChunk, encodeChunk, sampleRecord } from '../src/storage/codec.ts';

class D1Adapter {
  readonly db = new DatabaseSync(':memory:');

  constructor() {
    this.db.exec(`CREATE TABLE servers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', server_group TEXT NOT NULL DEFAULT 'Default',
      region TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
      price TEXT NOT NULL DEFAULT '', billing_cycle TEXT NOT NULL DEFAULT 'month', auto_renewal TEXT NOT NULL DEFAULT '0',
      currency TEXT NOT NULL DEFAULT '¥', expire_date TEXT NOT NULL DEFAULT '', traffic_limit TEXT NOT NULL DEFAULT '',
      traffic_calc_type TEXT NOT NULL DEFAULT 'total', traffic_alert_percent INTEGER DEFAULT NULL, traffic_alert_state TEXT,
      "interface" TEXT NOT NULL DEFAULT '', reset_day INTEGER NOT NULL DEFAULT 1, collect_interval INTEGER NOT NULL DEFAULT 0,
      report_interval INTEGER NOT NULL DEFAULT 60, wss_report_interval INTEGER NOT NULL DEFAULT 2,
      connection_mode TEXT NOT NULL DEFAULT 'auto', ping_mode TEXT NOT NULL DEFAULT 'tcp', auto_update TEXT NOT NULL DEFAULT '0',
      custom_ct TEXT NOT NULL DEFAULT '', custom_cu TEXT NOT NULL DEFAULT '', custom_cm TEXT NOT NULL DEFAULT '', custom_bd TEXT NOT NULL DEFAULT '',
      node_1 TEXT NOT NULL DEFAULT '', node_2 TEXT NOT NULL DEFAULT '', node_3 TEXT NOT NULL DEFAULT '', node_4 TEXT NOT NULL DEFAULT '',
      rx_correction REAL DEFAULT NULL, tx_correction REAL DEFAULT NULL, offline_notify_disabled TEXT NOT NULL DEFAULT '0',
      is_hidden TEXT NOT NULL DEFAULT '0', sort_order INTEGER NOT NULL DEFAULT 0, history_partition_id INTEGER NOT NULL DEFAULT 0,
      timestamp INTEGER NOT NULL DEFAULT 0, last_sample_ts INTEGER NOT NULL DEFAULT 0, last_seen_ts INTEGER NOT NULL DEFAULT 0,
      agent_version TEXT NOT NULL DEFAULT ''
    ) WITHOUT ROWID`);
    this.db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID');
    this.db.exec('CREATE TABLE webhook_events (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL) WITHOUT ROWID');
    this.db.exec(HISTORY_SCHEMA_SQL);
  }

  prepare(sql: string) {
    const statement = this.db.prepare(sql);
    let params: SQLInputValue[] = [];
    const bound = {
      bind(...values: SQLInputValue[]) { params = values; return bound; },
      async run() { return { success: true, results: [], meta: { changes: Number(statement.run(...params).changes) } }; },
      async all() { return { success: true, results: statement.all(...params), meta: {} }; },
      async first() { return statement.get(...params) ?? null; },
    };
    return bound;
  }

  async batch(statements: Array<{ run(): Promise<unknown> }>) {
    return Promise.all(statements.map((statement) => statement.run()));
  }
}

class ObjectStorage {
  readonly db = new DatabaseSync(':memory:');
  readonly sql = {
    exec: (sql: string, ...params: SQLInputValue[]) => {
      if (/^\s*(CREATE|INSERT|UPDATE|DELETE)/i.test(sql)) {
        this.db.prepare(sql).run(...params);
        return { toArray: () => [] };
      }
      return { toArray: () => this.db.prepare(sql).all(...params) };
    },
  };

  transactionSync<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  readonly alarms: number[] = [];

  async getAlarm() { return null; }
  async setAlarm(at: number) { this.alarms.push(at); }
}

async function loadHub() {
  const root = resolve('.');
  const scratch = resolve(root, '.amp/in/orb-backup');
  await mkdir(scratch, { recursive: true });
  const stub = resolve(scratch, 'durable-object-stub.mjs');
  const bundle = resolve(scratch, 'hub-reload-bundle.mjs');
  await writeFile(stub, 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n');
  await build({
    absWorkingDir: root,
    entryPoints: ['src/hub.ts'],
    outfile: bundle,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    alias: { 'cloudflare:workers': stub },
    logLevel: 'silent',
  });
  return (await import(`${pathToFileURL(bundle).href}?${Date.now()}`)).Hub as new (ctx: unknown, env: unknown) => {
    fetch(request: Request): Promise<Response>;
    alarm(): Promise<void>;
    webSocketMessage(ws: WebSocket, message: string): Promise<void>;
  };
}

test('a fresh Hub restores the checkpoint latest sample and online state', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('never', 'Never');
  const ctx = { storage, getWebSockets: () => [] };

  const first = new Hub(ctx, env);
  const now = Date.now();
  const report = await first.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agent-version': 'v1.2.3' },
    body: JSON.stringify({ id: 'reported', secret: 'reload-secret', samples: [{ ts: now, metrics: {
      cpu: 42.5, ram_used: 512, ram_total: 1024, disk_used: 20, disk_total: 100,
      net_in_speed: 1234, net_out_speed: 567, ping_ct: 154, ping_cu: null, loss_ct: 0,
    } }] }),
  }));
  assert.equal(report.status, 200);
  const immediate = await (await first.fetch(new Request('https://hub/state'))).json() as { servers: Array<{ id: string; agent_version: string }> };
  assert.equal(immediate.servers.find((server) => server.id === 'reported')?.agent_version, 'v1.2.3');
  await first.alarm();

  const restarted = new Hub(ctx, env);
  const response = await restarted.fetch(new Request('https://hub/state'));
  const body = await response.json() as { servers: Array<{ id: string; cpu: number; ram_used: number; net_in_speed: number; agent_version: string; is_online: boolean; last_seen_ts: number; ping_ct: number | null; loss_ct: number | null; ping: Array<{ ct?: number | null }> }> };
  const reported = body.servers.find((server) => server.id === 'reported');
  const never = body.servers.find((server) => server.id === 'never');
  assert.equal(reported?.cpu, 42.5);
  assert.equal(reported?.ram_used, 512);
  assert.equal(reported?.net_in_speed, 1234);
  assert.equal(reported?.ping_ct, 154);
  assert.equal(reported?.ping.at(-1)?.ct, 154);
  assert.equal(reported?.loss_ct, 0);
  assert.equal(reported?.is_online, true);
  assert.ok((reported?.last_seen_ts ?? 0) >= now);
  assert.equal(never?.is_online, false);
  assert.equal(never?.cpu, 0);
});

test('a report is served in the public API shape, with flat probes, windows and the replay batch', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  const ctx = { storage, getWebSockets: () => [] };
  const hub = new Hub(ctx, env);
  const now = Date.now();
  const report = await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'reported', secret: 'reload-secret', samples: [
      { ts: now - 60_000, metrics: { cpu: 10, ram_total: 1024, ram_used: 400, ping_ct: 150, loss_ct: 0 } },
      { ts: now, metrics: { cpu: 20, ram_total: 1024, ram_used: 512, ping_ct: 154, ping_cu: 171, loss_ct: 0, loss_cu: 100 } },
    ] }),
  }));
  assert.equal(report.status, 200);

  const body = await (await hub.fetch(new Request('https://hub/state'))).json() as {
    servers: Array<Record<string, unknown>>;
    latestReportUpdates: Array<{ serverId: string; reportTs: number; reportAgeMs: number; samples: Array<{ ts: number; data: Record<string, unknown> }> }>;
  };
  const server = body.servers[0]!;
  assert.equal(server.ping_ct, 154);
  assert.equal(server.ping_cu, 171);
  assert.equal(server.ping_bd, false);
  assert.equal(server.loss_cu, 100);
  assert.deepEqual((server.ping as Array<{ ts: number; ct?: number }>).map((point) => point.ct), [150, 154]);
  assert.deepEqual((server.loss as Array<{ ts: number; cu?: number | false }>).map((point) => point.cu), [false, 100]);
  const update = body.latestReportUpdates[0]!;
  assert.equal(update.serverId, 'reported');
  assert.equal(update.samples.length, 2);
  assert.equal(update.samples[1]!.data.cpu, 20);
  assert.equal(update.samples[1]!.data.ping_ct, 154);
});

test('browser subscribers receive incremental batchUpdate frames', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('other', 'Other');
  const sent: string[] = [];
  const browser = {
    send: (data: string) => sent.push(data),
    serializeAttachment: () => {},
    deserializeAttachment: () => ({ kind: 'browser', scope: 'ids', ids: ['reported', 'other'] }),
  } as unknown as WebSocket;
  const ctx = { storage, getWebSockets: () => [browser] };
  const hub = new Hub(ctx, env);
  const now = Date.now();
  const report = await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'reported', secret: 'reload-secret', samples: [{ ts: now, metrics: { cpu: 33, net_in_speed: 900 } }] }),
  }));
  assert.equal(report.status, 200);
  const other = await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'other', secret: 'reload-secret', samples: [{ ts: now, metrics: { cpu: 44, net_in_speed: 1200 } }] }),
  }));
  assert.equal(other.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 220));
  const batches = sent.map((raw) => JSON.parse(raw) as Record<string, unknown>).filter((frame) => frame.type === 'batchUpdate');
  assert.equal(batches.length, 1);
  const frame = batches[0]!;
  assert.equal('servers' in frame, false);
  const updates = frame.updates as Array<{ serverId: string; samples: Array<{ data: Record<string, unknown> }> }>;
  assert.deepEqual(updates.map((update) => update.serverId).sort(), ['other', 'reported']);
  assert.equal(updates.find((update) => update.serverId === 'reported')?.samples[0]?.data.cpu, 33);
  assert.equal(updates.find((update) => update.serverId === 'reported')?.samples[0]?.data.is_online, true);
});

test('presence alarms report each offline server once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('first', 'First');
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('second', 'Second');
  const sent: string[] = [];
  const browser = {
    send: (data: string) => sent.push(data),
    serializeAttachment: () => {},
    deserializeAttachment: () => ({ kind: 'browser', scope: 'ids', ids: ['first', 'second'] }),
  } as unknown as WebSocket;
  const ctx = { storage, getWebSockets: () => [browser] };
  const hub = new Hub(ctx, env);
  for (const id of ['first', 'second']) {
    const report = await hub.fetch(new Request('https://hub/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, secret: 'reload-secret', samples: [{ ts: Date.now(), metrics: { cpu: 10 } }] }),
    }));
    assert.equal(report.status, 200);
  }
  sent.length = 0;
  t.mock.timers.tick(361_000);
  await hub.alarm();
  await hub.alarm();
  const presence = sent.map((frame) => JSON.parse(frame) as { type: string; servers?: Array<{ id: string; online: boolean }> })
    .filter((frame) => frame.type === 'presence')
    .flatMap((frame) => frame.servers ?? []);
  assert.deepEqual(presence.map((server) => [server.id, server.online]), [['first', false], ['second', false]]);
});

test('notification state is compact and single-server reads avoid the full snapshot', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  const hub = new Hub({ storage, getWebSockets: () => [] }, env);
  await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'reported', secret: 'reload-secret', metrics: { cpu: 33, ram_used: 512, ram_total: 1024, net_rx: 1234, net_tx: 5678 } }),
  }));
  const notify = await (await hub.fetch(new Request('https://hub/notify'))).json() as { servers: Array<Record<string, unknown>> };
  assert.equal(notify.servers[0]?.cpu, 33);
  assert.equal(notify.servers[0]?.net_rx, 1234);
  assert.equal(notify.servers[0]?.net_tx, 5678);
  assert.equal('ping' in notify.servers[0]!, false);
  assert.equal('latestReportUpdates' in notify, false);
  const one = await (await hub.fetch(new Request('https://hub/server?id=reported'))).json() as Record<string, unknown>;
  assert.equal(one.id, 'reported');
  assert.equal(one.cpu, 33);
});

test('a fresh Hub with imported raw chunks restores metrics and static facts while offline', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  const ctx = { storage, getWebSockets: () => [] };
  const now = Date.now();
  const importedAt = now - 2 * 3_600_000;
  const hour = Math.floor(importedAt / 3_600_000) * 3_600_000;
  db.db.prepare('INSERT INTO servers (id, name, last_seen_ts) VALUES (?, ?, ?)').run('imported', 'Imported', hour + 180_000);
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('never', 'Never');
  const samples = [60_000, 120_000, 180_000].map((offset, index) => ({
    ts: hour + offset,
    agentVersion: 'v1.1.4',
    metrics: {
      cpu: 10 + index, load_avg: '0.10 0.20 0.30', ram_used: 300 + index, ram_total: 1024,
      swap_used: 64, swap_total: 2048, disk_used: 20, disk_total: 100, net_in_speed: 1_000 + index,
      cpu_cores: 2, cpu_info: 'AMD EPYC 7K62 48-Core Processor', gpu_info: [{ id: 'gpu-0', name: 'Test GPU', info: 1 }],
      arch: 'amd64', os: 'Ubuntu 26.04.1 LTS', kernel_version: '7.0.0-44-generic', ip_v4: '192.0.2.10', ip_v6: '2001:db8::10',
      ping_ct: 150 + index, loss_ct: 0,
    },
  }));
  db.db.prepare('INSERT INTO sample_chunks (server_id, chunk_ts, n, data) VALUES (?, ?, ?, ?)')
    .run('imported', hour, samples.length, encodeChunk('samples', samples.map(sampleRecord)));

  const hub = new Hub(ctx, env);
  const response = await hub.fetch(new Request('https://hub/state'));
  const body = await response.json() as { servers: Array<{
    id: string; cpu: number; ram_used: number; ram_total: number; disk_total: number; cpu_cores: number;
    os: string; arch: string; agent_version: string; net_in_speed: number; is_online: boolean;
    last_updated: number; last_seen_ts: number; ping_ct: number | null; ping: Array<{ ct?: number | null }>;
  }> };
  const imported = body.servers.find((server) => server.id === 'imported');
  const never = body.servers.find((server) => server.id === 'never');
  assert.equal(imported?.cpu, 12);
  assert.equal(imported?.ram_used, 302);
  assert.equal(imported?.ram_total, 1_024);
  assert.equal(imported?.disk_total, 100);
  assert.equal(imported?.cpu_cores, 2);
  assert.equal(imported?.os, 'Ubuntu 26.04.1 LTS');
  assert.equal(imported?.arch, 'amd64');
  assert.equal(imported?.agent_version, 'v1.1.4');
  assert.equal(imported?.net_in_speed, 1_002);
  assert.equal(imported?.ping_ct, 152);
  assert.equal(imported?.ping.at(-1)?.ct, 152);
  assert.equal(imported?.is_online, false);
  assert.equal(imported?.last_updated, hour + 180_000);
  assert.equal(imported?.last_seen_ts, hour + 180_000);
  assert.equal(never?.is_online, false);
  assert.equal(never?.cpu, 0);
});

test('a fast WebSocket frame keeps the machine facts and probes of the last full report', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  const ctx = { storage, getWebSockets: () => [] };
  const hub = new Hub(ctx, env);
  const now = Date.now();
  const full = await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'reported', secret: 'reload-secret', samples: [{ ts: now - 60_000, metrics: {
      cpu: 12, ram_total: 1024, ram_used: 400, disk_total: 100, disk_used: 20, cpu_cores: 4, os: 'Debian GNU/Linux 12', arch: 'x86_64',
      net_rx: 5_000, net_tx: 6_000, ping_ct: 150, ping_cu: 171, loss_ct: 0,
    } }] }),
  }));
  assert.equal(full.status, 200);

  const fast = await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'reported', secret: 'reload-secret', samples: [{ ts: now, metrics: { cpu: 33, ram_used: 512, net_in_speed: 900 } }] }),
  }));
  assert.equal(fast.status, 200);

  const body = await (await hub.fetch(new Request('https://hub/state'))).json() as {
    servers: Array<Record<string, unknown>>;
    latestReportUpdates: Array<{ samples: Array<{ ts: number; data: Record<string, unknown> }> }>;
  };
  const server = body.servers[0]!;
  assert.equal(server.cpu, 33);
  assert.equal(server.ram_used, 512);
  assert.equal(server.net_in_speed, 900);
  assert.equal(server.cpu_cores, 4);
  assert.equal(server.os, 'Debian GNU/Linux 12');
  assert.equal(server.arch, 'x86_64');
  assert.equal(server.disk_total, 100);
  assert.equal(server.net_rx, 5_000);
  assert.equal(server.ping_ct, 150);
  assert.equal(server.ping_cu, 171);
  assert.deepEqual((server.ping as Array<{ ts: number; ct?: number }>).map((point) => point.ct), [150]);
  const fastSample = body.latestReportUpdates[0]!.samples.at(-1)!;
  assert.deepEqual(Object.keys(fastSample.data).sort(), ['cpu', 'net_in_speed', 'ram_used']);
});

test('the agent ack hints a full report on the report cadence', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  db.db.prepare("INSERT INTO settings (key, value) VALUES ('site_options', ?)").run(JSON.stringify({ ua: 'cfsm' }));
  const ctx = { storage, getWebSockets: () => [] };
  const hub = new Hub(ctx, env);
  const sent: string[] = [];
  const ws = { send: (data: string) => { sent.push(data); }, serializeAttachment: () => {}, close: () => {} } as unknown as WebSocket;
  await (hub as unknown as { agentMessage(ws: WebSocket, attachment: unknown, message: string): Promise<void> }).agentMessage(
    ws,
    { kind: 'agent', authenticated: false, schema: 7, md5: '00' },
    JSON.stringify({ id: 'reported', secret: 'reload-secret', metrics: { cpu: 1 }, config_schema: 7, config_md5: '00' }),
  );
  const ack = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'ack');
  assert.ok(ack, 'an ack frame is sent');
  assert.equal(ack.ua, 'cfsm');
  assert.equal(ack.persisted, true);
  assert.equal(ack.nextD1WriteAfterMs, 300_000);
  assert.equal(typeof ack.nextWssReportAt, 'number');
  assert.equal(typeof ack.serverTime, 'number');
  assert.ok((ack.nextWssReportAt as number) > (ack.serverTime as number));
  assert.equal(ack.nextWssReportAfterMs, (ack.nextWssReportAt as number) - (ack.serverTime as number));
  assert.equal(typeof (ack.payload as Record<string, unknown>).collect_interval, 'number');
});

test('active agents receive aligned absolute report times using measured latency', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('first', 'First');
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('second', 'Second');
  const browser = { deserializeAttachment: () => ({ kind: 'browser', scope: 'ids', ids: ['first', 'second'], active: true }) } as unknown as WebSocket;
  const hub = new Hub({ storage, getWebSockets: () => [browser] }, env);
  const report = async (id: string, rttMs: number) => {
    const sent: string[] = [];
    const ws = { send: (data: string) => sent.push(data), serializeAttachment: () => {}, close: () => {} } as unknown as WebSocket;
    await (hub as unknown as { agentMessage(ws: WebSocket, attachment: unknown, message: string): Promise<void> }).agentMessage(
      ws,
      { kind: 'agent', authenticated: false, schema: 7, md5: '00' },
      JSON.stringify({ id, secret: 'reload-secret', metrics: { cpu: 1 }, rtt_ms: rttMs, config_schema: 7, config_md5: '00' }),
    );
    return sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'ack')!;
  };
  const first = await report('first', 20);
  const second = await report('second', 120);
  assert.equal(typeof first.nextWssReportAt, 'number');
  assert.equal(typeof second.nextWssReportAt, 'number');
  assert.ok(Math.abs((first.nextWssReportAt as number) - (second.nextWssReportAt as number)) <= 220);
  assert.ok((first.nextWssReportAfterMs as number) > 50 && (first.nextWssReportAfterMs as number) <= 2_200);
  assert.ok((second.nextWssReportAfterMs as number) > 50 && (second.nextWssReportAfterMs as number) <= 2_200);
});

test('an authenticated agent socket resumes after the Hub hibernates', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  let attachment: Record<string, unknown> = { kind: 'agent', authenticated: true, serverId: 'reported', schema: 7, md5: '00', agentVersion: '1.2.0', watched: false };
  const sent: string[] = [];
  const ws = {
    send: (data: string) => sent.push(data),
    serializeAttachment: (next: unknown) => { attachment = next as Record<string, unknown>; },
    deserializeAttachment: () => attachment,
    close: () => {},
  } as unknown as WebSocket;
  const ctx = { storage, getWebSockets: () => [ws] };
  const before = new Hub(ctx, env);
  await before.fetch(new Request('https://hub/state'));

  const restarted = new Hub(ctx, env);
  await restarted.webSocketMessage(ws, JSON.stringify({ metrics: { cpu: 44 }, config_schema: 7, config_md5: '00' }));
  const ack = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'ack');
  assert.equal(ack?.persisted, true);
  assert.equal(attachment.authenticated, true);
  assert.equal(attachment.serverId, 'reported');
  const body = await (await restarted.fetch(new Request('https://hub/state'))).json() as { servers: Array<{ cpu: number }> };
  assert.equal(body.servers[0]?.cpu, 44);
});

test('browser activity changes the agent watch tier and agent ping gets a pong', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  let browserAttachment: Record<string, unknown> = { kind: 'browser', scope: 'ids', ids: ['reported'], active: true };
  const browser = {
    serializeAttachment: (next: unknown) => { browserAttachment = next as Record<string, unknown>; },
    deserializeAttachment: () => browserAttachment,
    send: () => {},
    close: () => {},
  } as unknown as WebSocket;
  const sent: string[] = [];
  let agentAttachment: Record<string, unknown> = { kind: 'agent', authenticated: true, serverId: 'reported', watched: true, watchTier: 'active' };
  const agent = {
    serializeAttachment: (next: unknown) => { agentAttachment = next as Record<string, unknown> },
    deserializeAttachment: () => agentAttachment,
    send: (data: string) => sent.push(data),
    close: () => {},
  } as unknown as WebSocket;
  const hub = new Hub({ storage, getWebSockets: () => [browser, agent] }, env);
  await hub.fetch(new Request('https://hub/state'));
  await hub.webSocketMessage(browser, JSON.stringify({ type: 'activity', active: false }));
  assert.equal(browserAttachment.active, false);
  const watch = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'watch');
  assert.equal(watch?.tier, 'hidden');
  assert.equal(watch?.active, true);
  await hub.webSocketMessage(agent, JSON.stringify({ type: 'ping', ts: 123 }));
  assert.deepEqual(JSON.parse(sent.at(-1)!), { type: 'pong', ts: 123 });
  sent.length = 0;
  await hub.webSocketMessage(browser, JSON.stringify({ type: 'activity', active: true }));
  const restored = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>);
  assert.equal(restored.some((frame) => frame.type === 'report_now'), true);
  assert.equal(restored.some((frame) => frame.type === 'watch' && frame.tier === 'active'), true);
});

test('browser subscription requests an immediate report separately from the next schedule', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  const browserFrames: string[] = [];
  const browser = {
    serializeAttachment: () => {},
    deserializeAttachment: () => ({ kind: 'browser', scope: 'ids', ids: ['reported'], active: true }),
    send: (data: string) => browserFrames.push(data),
    close: () => {},
  } as unknown as WebSocket;
  const agentFrames: string[] = [];
  const agent = {
    serializeAttachment: () => {},
    deserializeAttachment: () => ({ kind: 'agent', authenticated: true, serverId: 'reported', watched: false }),
    send: (data: string) => agentFrames.push(data),
    close: () => {},
  } as unknown as WebSocket;
  const hub = new Hub({ storage, getWebSockets: () => [browser, agent] }, env);
  await hub.fetch(new Request('https://hub/state'));
  await hub.webSocketMessage(browser, JSON.stringify({ type: 'subscribe', scope: 'all', ids: ['reported'] }));
  const frames = agentFrames.map((frame) => JSON.parse(frame) as Record<string, unknown>);
  const now = frames.find((frame) => frame.type === 'report_now');
  const watch = frames.find((frame) => frame.type === 'watch');
  assert.equal(now?.serverId, 'reported');
  assert.equal(typeof now?.ts, 'number');
  assert.equal('nextWssReportAt' in (now ?? {}), false);
  assert.equal(typeof watch?.nextWssReportAt, 'number');
  assert.equal(typeof watch?.serverTime, 'number');
  assert.ok(browserFrames.some((frame) => JSON.parse(frame).type === 'snapshot'));
});

test('multiple browser connections keep the highest watch tier until the last viewer leaves', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  const browser = (active: boolean) => ({
    serializeAttachment: () => {},
    deserializeAttachment: () => ({ kind: 'browser', scope: 'ids', ids: ['reported'], active }),
    send: () => {},
    close: () => {},
  } as unknown as WebSocket);
  const visible = browser(true);
  const hidden = browser(false);
  const sent: string[] = [];
  const agent = {
    serializeAttachment: () => {},
    deserializeAttachment: () => ({ kind: 'agent', authenticated: true, serverId: 'reported', watched: true, watchTier: 'active' }),
    send: (data: string) => sent.push(data),
    close: () => {},
  } as unknown as WebSocket;
  const sockets = [visible, hidden, agent];
  const hub = new Hub({ storage, getWebSockets: () => sockets }, env);
  await hub.fetch(new Request('https://hub/state'));
  const close = (hub as unknown as { webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> }).webSocketClose.bind(hub);
  await close(visible, 1000, 'navigate');
  sockets.splice(0, 1);
  let watch = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'watch');
  assert.equal(watch?.tier, 'hidden');
  assert.equal(watch?.active, true);
  sent.length = 0;
  await close(hidden, 1000, 'navigate');
  watch = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'watch');
  assert.equal(watch?.tier, 'none');
  assert.equal(watch?.active, false);
});

test('multiple browsers share agent wakeups without coupling agent health to a browser', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('first', 'First');
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('second', 'Second');
  const browser = (active: boolean) => {
    let attachment: Record<string, unknown> = { kind: 'browser', scope: 'ids', ids: ['first', 'second'], active };
    return {
      serializeAttachment: (next: unknown) => { attachment = next as Record<string, unknown> },
      deserializeAttachment: () => attachment,
      send: () => {},
      close: () => {},
    } as unknown as WebSocket;
  };
  const visible = browser(true);
  const hidden = browser(false);
  const agent = (serverId: string) => {
    const sent: string[] = [];
    let attachment: Record<string, unknown> = { kind: 'agent', authenticated: true, serverId, watched: false };
    const ws = {
      serializeAttachment: (next: unknown) => { attachment = next as Record<string, unknown> },
      deserializeAttachment: () => attachment,
      send: (data: string) => sent.push(data),
      close: () => {},
    } as unknown as WebSocket;
    return { ws, sent };
  };
  const first = agent('first');
  const second = agent('second');
  const hub = new Hub({ storage, getWebSockets: () => [visible, hidden, first.ws, second.ws] }, env);
  await hub.fetch(new Request('https://hub/state'));
  await hub.webSocketMessage(visible, JSON.stringify({ type: 'subscribe', scope: 'all', ids: ['first', 'second'] }));
  await hub.webSocketMessage(hidden, JSON.stringify({ type: 'subscribe', scope: 'all', ids: ['first', 'second'] }));
  for (const { sent } of [first, second]) {
    const frames = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>);
    assert.equal(frames.filter((frame) => frame.type === 'report_now').length, 1);
    assert.equal(frames.find((frame) => frame.type === 'watch')?.tier, 'active');
  }
  first.sent.length = 0;
  second.sent.length = 0;
  await hub.webSocketMessage(visible, JSON.stringify({ type: 'activity', active: false }));
  for (const { sent } of [first, second]) {
    const frames = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>);
    assert.equal(frames.some((frame) => frame.type === 'report_now'), false);
    assert.equal(frames.find((frame) => frame.type === 'watch')?.tier, 'hidden');
  }
});

test('fast report hints follow the browser subscription for that server', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('other', 'Other');
  let ids = ['other'];
  let active = true;
  const browser = { deserializeAttachment: () => ({ kind: 'browser', scope: 'ids', ids, active }) } as unknown as WebSocket;
  const ctx = { storage, getWebSockets: () => [browser] };
  const hub = new Hub(ctx, env);
  const sent: string[] = [];
  const ws = { send: (data: string) => { sent.push(data); }, serializeAttachment: () => {}, close: () => {} } as unknown as WebSocket;
  const message = JSON.stringify({ id: 'reported', secret: 'reload-secret', metrics: { cpu: 1 }, config_schema: 7, config_md5: '00' });
  const agentMessage = (hub as unknown as { agentMessage(ws: WebSocket, attachment: unknown, message: string): Promise<void> }).agentMessage.bind(hub);
  await agentMessage(ws, { kind: 'agent', authenticated: false, schema: 7, md5: '00' }, message);
  let ack = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'ack');
  assert.ok((ack?.nextWssReportAt as number) > (ack?.serverTime as number));
  // The scheduler adds up to MAX_REPORT_LEAD_MS + REPORT_PHASE_WINDOW_MS on top of the tier interval.
  assert.ok((ack?.nextWssReportAfterMs as number) > 50 && (ack?.nextWssReportAfterMs as number) <= 300_200);
  ids = ['reported'];
  sent.length = 0;
  await agentMessage(ws, { kind: 'agent', authenticated: false, schema: 7, md5: '00' }, message);
  ack = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'ack');
  assert.ok((ack?.nextWssReportAt as number) > (ack?.serverTime as number));
  assert.ok((ack?.nextWssReportAfterMs as number) > 50 && (ack?.nextWssReportAfterMs as number) <= 2_200);
  active = false;
  sent.length = 0;
  await agentMessage(ws, { kind: 'agent', authenticated: false, schema: 7, md5: '00' }, message);
  ack = sent.map((frame) => JSON.parse(frame) as Record<string, unknown>).find((frame) => frame.type === 'ack');
  assert.ok((ack?.nextWssReportAt as number) > (ack?.serverTime as number));
  assert.ok((ack?.nextWssReportAfterMs as number) > 50 && (ack?.nextWssReportAfterMs as number) <= 30_200);
});

test('a report with top-level metrics and fast samples keeps the full figures', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('reported', 'Reported');
  const ctx = { storage, getWebSockets: () => [] };
  const hub = new Hub(ctx, env);
  const now = Date.now();
  // The shape an installed agent sends: the full figures in `metrics` and the
  // seven fast fields in every sample.
  const report = await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'reported', secret: 'reload-secret',
      metrics: { cpu: '20', ram_total: '1024', ram_used: '512', swap_total: '2048', swap_used: '64', disk_total: '100', disk_used: '20', load_avg: '0.5 0.4 0.3', boot_time: '1700000000000', net_rx: '5000', net_tx: '6000', net_rx_monthly: '50', net_tx_monthly: '60', os: 'Debian GNU/Linux 12', arch: 'x86_64', kernel_version: '6.1.0', cpu_info: 'Demo CPU', cpu_cores: '4', processes: '142', tcp_conn: '86', udp_conn: '17', ip_v4: '1', ip_v6: '0', ping_ct: '154', ping_cu: '171', loss_ct: '0', loss_cu: '5' },
      samples: [{ ts: now - 2_000, metrics: { cpu: '19', ram_total: '1024', ram_used: '510', swap_total: '2048', swap_used: '64', net_in_speed: '900', net_out_speed: '800' } }, { ts: now, metrics: { cpu: '20', ram_total: '1024', ram_used: '512', swap_total: '2048', swap_used: '64', net_in_speed: '950', net_out_speed: '850' } }],
    }),
  }));
  assert.equal(report.status, 200);

  const body = await (await hub.fetch(new Request('https://hub/state'))).json() as { servers: Array<Record<string, unknown>> };
  const server = body.servers[0]!;
  assert.equal(server.cpu, 20);
  assert.equal(server.net_in_speed, 950);
  assert.equal(server.cpu_cores, 4);
  assert.equal(server.os, 'Debian GNU/Linux 12');
  assert.equal(server.arch, 'x86_64');
  assert.equal(server.kernel_version, '6.1.0');
  assert.equal(server.disk_total, 100);
  assert.equal(server.net_rx, 5_000);
  assert.equal(server.net_tx_monthly, 60);
  assert.equal(server.processes, 142);
  assert.equal(server.ping_ct, 154);
  assert.equal(server.ping_cu, 171);
  assert.equal(server.loss_cu, 5);
  assert.equal(server.load_avg, '0.5 0.4 0.3');
});

test('a server deleted in the admin console is no longer written by the Hub', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('kept', 'Kept');
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('gone', 'Gone');
  const ctx = { storage, getWebSockets: () => [] };
  const hub = new Hub(ctx, env);
  const now = Date.now();
  for (const id of ['kept', 'gone']) {
    const response = await hub.fetch(new Request('https://hub/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, secret: 'reload-secret', samples: [{ ts: now, metrics: { cpu: 1, ram_total: 1024, ram_used: 512 } }] }),
    }));
    assert.equal(response.status, 200);
  }

  db.db.prepare("DELETE FROM servers WHERE id = 'gone'").run();
  await hub.fetch(new Request('https://hub/reload', { method: 'POST' }));
  // Past the hour and the checkpoint interval, so a forgotten server would be written.
  await hub.alarm();
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  await (hub as unknown as { writer: { tick(now: number): Promise<unknown> } }).writer.tick(hour + 3_600_000 + 700_000);

  const body = await (await hub.fetch(new Request('https://hub/state'))).json() as { servers: Array<{ id: string }> };
  assert.deepEqual(body.servers.map((server) => server.id), ['kept']);
  const written = db.db.prepare('SELECT DISTINCT server_id FROM sample_chunks').all() as Array<{ server_id: string }>;
  assert.deepEqual(written.map((row) => row.server_id), ['kept']);
});

type Frame = Record<string, unknown>;

function socketOf(kind: 'browser' | 'agent', initial: Record<string, unknown>) {
  let attachment: Record<string, unknown> = { kind, ...initial };
  const frames: string[] = [];
  const ws = {
    serializeAttachment: (next: unknown) => { attachment = next as Record<string, unknown>; },
    deserializeAttachment: () => attachment,
    send: (data: string) => { frames.push(data); },
    close: () => {},
  } as unknown as WebSocket;
  return { ws, frames, parsed: () => frames.map((frame) => JSON.parse(frame) as Frame) };
}

test('hidden servers reach only the browser sockets the Worker marked as authenticated', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare("INSERT INTO servers (id, name) VALUES ('shown', 'Shown')").run();
  db.db.prepare("INSERT INTO servers (id, name, is_hidden) VALUES ('hidden', 'Hidden', '1')").run();
  const anonymous = socketOf('browser', { scope: 'all', active: true });
  const admin = socketOf('browser', { scope: 'all', active: true, authorized: true });
  const hiddenAgent = socketOf('agent', { authenticated: true, serverId: 'hidden', watched: false, watchTier: 'none' });
  const shownAgent = socketOf('agent', { authenticated: true, serverId: 'shown', watched: false, watchTier: 'none' });
  const sockets = [anonymous.ws, hiddenAgent.ws, shownAgent.ws];
  const hub = new Hub({ storage, getWebSockets: () => sockets }, env);
  await hub.fetch(new Request('https://hub/state'));
  const snapshotIds = (socket: ReturnType<typeof socketOf>) =>
    (socket.parsed().find((frame) => frame.type === 'snapshot')?.servers as Array<{ id: string }>).map((server) => server.id);
  const frameTypes = (socket: ReturnType<typeof socketOf>) => socket.parsed().map((frame) => frame.type);

  await hub.webSocketMessage(anonymous.ws, JSON.stringify({ type: 'subscribe', scope: 'all' }));
  assert.deepEqual(snapshotIds(anonymous), ['shown']);
  assert.deepEqual(frameTypes(shownAgent), ['watch', 'report_now']);
  assert.deepEqual(frameTypes(hiddenAgent), [], 'a hidden server must not be woken or watched for an anonymous viewer');

  sockets.push(admin.ws);
  await hub.webSocketMessage(admin.ws, JSON.stringify({ type: 'subscribe', scope: 'all' }));
  assert.deepEqual(snapshotIds(admin), ['hidden', 'shown']);
  assert.deepEqual(frameTypes(hiddenAgent), ['watch', 'report_now']);

  anonymous.frames.length = 0;
  hiddenAgent.frames.length = 0;
  await hub.webSocketMessage(anonymous.ws, JSON.stringify({ type: 'subscribe', ids: ['shown', 'hidden'] }));
  const narrowed = anonymous.parsed();
  assert.equal(narrowed.find((frame) => frame.type === 'subscribed')?.count, 1);
  assert.deepEqual((narrowed.find((frame) => frame.type === 'subscribed')?.ids as string[]), ['shown']);
  assert.deepEqual(snapshotIds(anonymous), ['shown']);
  assert.deepEqual(frameTypes(hiddenAgent), [], 'an authenticated viewer keeps the hidden server watched');

  anonymous.frames.length = 0;
  admin.frames.length = 0;
  for (const id of ['shown', 'hidden']) {
    const report = await hub.fetch(new Request('https://hub/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, secret: 'reload-secret', samples: [{ ts: Date.now(), metrics: { cpu: 10 } }] }),
    }));
    assert.equal(report.status, 200);
  }
  t.mock.timers.tick(220);
  const updated = (socket: ReturnType<typeof socketOf>) =>
    ((socket.parsed().find((frame) => frame.type === 'batchUpdate')?.updates as Array<{ serverId: string }>) ?? []).map((update) => update.serverId).sort();
  assert.deepEqual(updated(anonymous), ['shown']);
  assert.deepEqual(updated(admin), ['hidden', 'shown']);

  anonymous.frames.length = 0;
  admin.frames.length = 0;
  t.mock.timers.tick(361_000);
  await hub.alarm();
  const presence = (socket: ReturnType<typeof socketOf>) =>
    socket.parsed().filter((frame) => frame.type === 'presence').flatMap((frame) => (frame.servers as Array<{ id: string }>).map((server) => server.id));
  assert.deepEqual(presence(anonymous), ['shown']);
  assert.deepEqual(presence(admin), ['hidden', 'shown']);
});

test('a browser socket that outlives a Hub restart gets its snapshot and wakes the agents', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare("INSERT INTO servers (id, name) VALUES ('reported', 'Reported')").run();
  const browser = socketOf('browser', { scope: 'ids', ids: ['reported'], active: false });
  const agent = socketOf('agent', { authenticated: true, serverId: 'reported', watched: true, watchTier: 'hidden' });
  const ctx = { storage, getWebSockets: () => [browser.ws, agent.ws] };
  await new Hub(ctx, env).fetch(new Request('https://hub/state'));

  const restarted = new Hub(ctx, env);
  agent.frames.length = 0;
  await restarted.webSocketMessage(browser.ws, JSON.stringify({ type: 'activity', active: true }));
  assert.deepEqual(agent.parsed().map((frame) => [frame.type, frame.tier]), [['watch', 'active'], ['report_now', undefined]]);
  await restarted.webSocketMessage(browser.ws, JSON.stringify({ type: 'subscribe', ids: ['reported'] }));
  const snapshot = browser.parsed().find((frame) => frame.type === 'snapshot');
  assert.deepEqual((snapshot?.servers as Array<{ id: string }>).map((server) => server.id), ['reported']);
});

test('the alarm waits for the next hour unless something cannot wait', async (t) => {
  const noon = Date.UTC(2026, 0, 1, 12, 30);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: noon });
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('node', 'Node');
  const hub = new Hub({ storage, getWebSockets: () => [] }, env);
  const report = (ts = Date.now()) => hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'node', secret: 'reload-secret', samples: [{ ts, metrics: { cpu: 10 } }] }),
  }));
  assert.equal((await report()).status, 200);
  // The server's last-seen time is due for its hourly write at once.
  assert.equal(storage.alarms.at(-1), noon + 1_000);

  // A report that follows within a minute shares the open hour row; the next
  // alarm is the moment that report is due to be written.
  assert.equal((await report(noon + 10_000)).status, 200);
  await hub.alarm();
  assert.equal(storage.alarms.at(-1), noon + 60_000);

  t.mock.timers.tick(60_000);
  await hub.alarm();
  // Both samples are in the open hour, so the next alarm is the server going offline.
  const hour = storage.db.prepare('SELECT data FROM history_open_hours').get() as { data: Uint8Array };
  assert.equal(decodeChunk('samples', hour.data).length, 2);
  assert.equal(storage.alarms.at(-1), noon + 6 * 60_000 + 1_000);

  t.mock.timers.tick(5 * 60_000 + 1_000);
  await hub.alarm();
  // From there the next UTC hour closes the open chunk.
  assert.equal(storage.alarms.at(-1), Date.UTC(2026, 0, 1, 13, 0, 1));
});

test('a Hub that restarts between idle reports keeps every report and answers with what it holds', async (t) => {
  const start = Date.UTC(2026, 0, 1, 12, 0, 20);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start });
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('node', 'Node');
  // Reports five minutes apart, each handled by a Hub that starts from its own storage.
  for (const cpu of [10, 20, 30, 40]) {
    const hub = new Hub({ storage, getWebSockets: () => [] }, env);
    const response = await hub.fetch(new Request('https://hub/update', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'node', secret: 'reload-secret', samples: [{ ts: Date.now(), metrics: { cpu } }] }),
    }));
    assert.equal(response.status, 200);
    t.mock.timers.tick(5 * 60_000);
  }
  const hub = new Hub({ storage, getWebSockets: () => [] }, env);
  const open = await (await hub.fetch(new Request(`https://hub/history/server?id=node&from=${start}&to=${Date.now()}`))).json() as {
    points: Array<{ cpu: number }>;
    minutes: Array<{ n: number }>;
  };
  assert.deepEqual(open.points.map((point) => point.cpu), [10, 20, 30, 40]);
  // Three closed minutes and the one in progress.
  assert.deepEqual(open.minutes.map((bucket) => bucket.n), [1, 1, 1, 1]);

  // The hour closes at the top of the next one, with all four reports in its chunk.
  t.mock.timers.tick(40 * 60_000);
  await hub.alarm();
  const chunk = db.db.prepare('SELECT n, data FROM sample_chunks').get() as { n: number; data: Uint8Array };
  assert.equal(chunk.n, 4);
  assert.equal((storage.db.prepare('SELECT COUNT(*) AS n FROM history_open_hours').get() as { n: number }).n, 0);
});

test('a browser is sent only the newest samples of a report that backfills', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('node', 'Node');
  const sent: string[] = [];
  const browser = {
    send: (data: string) => sent.push(data),
    serializeAttachment: () => {},
    deserializeAttachment: () => ({ kind: 'browser', scope: 'ids', ids: ['node'] }),
  } as unknown as WebSocket;
  const hub = new Hub({ storage, getWebSockets: () => [browser] }, env);
  const now = Date.now();
  // An agent backfills the half hour it could not reach the Hub.
  const samples = Array.from({ length: 900 }, (_, index) => ({ ts: now - (900 - index) * 2_000, metrics: { cpu: index } }));
  assert.equal((await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'node', secret: 'reload-secret', samples }),
  }))).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 260));
  const frame = JSON.parse(sent.at(-1)!) as { type: string; updates: Array<{ samples: Array<{ ts: number; data: { cpu: number } }> }> };
  assert.equal(frame.type, 'batchUpdate');
  assert.equal(frame.updates[0]!.samples.length, 30);
  assert.equal(frame.updates[0]!.samples.at(-1)?.ts, now - 2_000);
  // The Hub itself keeps every sample it accepted.
  const open = await (await hub.fetch(new Request(`https://hub/history/server?id=node&from=${now - 3_600_000}&to=${now}`))).json() as { points: unknown[] };
  assert.ok(open.points.length > 30);
});

test('a backfilled report keeps the latency of each of its samples', async () => {
  const Hub = await loadHub();
  const db = new D1Adapter();
  const env = { DB: db as unknown as D1Database, API_SECRET: 'reload-secret' };
  const storage = new ObjectStorage();
  db.db.prepare('INSERT INTO servers (id, name) VALUES (?, ?)').run('node', 'Node');
  const hub = new Hub({ storage, getWebSockets: () => [] }, env);
  const now = Date.now();
  assert.equal((await hub.fetch(new Request('https://hub/update', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'node', secret: 'reload-secret',
      samples: [10, 20, 30].map((seconds, index) => ({ ts: now - seconds * 1_000, metrics: { cpu: 5 * index, ping_ct: 100 + index, ping_cu: null, loss_ct: 0, loss_cu: 100 } })),
    }),
  }))).status, 200);
  const state = await (await hub.fetch(new Request('https://hub/server?id=node'))).json() as { ping: Array<{ ts: number; ct: number | null }>; loss: Array<{ ts: number; cu: number | null }> };
  assert.deepEqual(state.ping.map((point) => [now - point.ts, point.ct]), [[30_000, 102], [20_000, 101], [10_000, 100]]);
  assert.deepEqual(state.loss.map((point) => [now - point.ts, point.cu]), [[30_000, 100], [20_000, 100], [10_000, 100]]);
  const open = await (await hub.fetch(new Request(`https://hub/history/server?id=node&from=${now - 60_000}&to=${now}`))).json() as { points: Array<{ ping_ct: number | null }> };
  assert.deepEqual(open.points.map((point) => point.ping_ct), [102, 101, 100]);
});
