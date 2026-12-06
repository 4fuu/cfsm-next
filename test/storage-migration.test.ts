import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decodeChunk, sampleFromRecord } from '../src/storage/codec.ts';

const OLD_COLUMNS = [
  'id INTEGER PRIMARY KEY', 'server_id TEXT NOT NULL', 'timestamp INTEGER DEFAULT 0',
  'agent_version TEXT DEFAULT ""', 'cpu REAL DEFAULT 0', 'load_avg TEXT DEFAULT "0"',
  'net_in_speed REAL DEFAULT 0', 'net_out_speed REAL DEFAULT 0', 'net_rx REAL DEFAULT 0', 'net_tx REAL DEFAULT 0',
  'processes INTEGER DEFAULT 0', 'tcp_conn INTEGER DEFAULT 0', 'udp_conn INTEGER DEFAULT 0',
  'ping_ct INTEGER DEFAULT 0', 'ping_cu INTEGER DEFAULT 0', 'ping_cm INTEGER DEFAULT 0', 'ping_bd INTEGER DEFAULT 0',
  'ping_node_1 INTEGER DEFAULT 0', 'ping_node_2 INTEGER DEFAULT 0', 'ping_node_3 INTEGER DEFAULT 0', 'ping_node_4 INTEGER DEFAULT 0',
  'loss_ct REAL DEFAULT NULL', 'loss_cu REAL DEFAULT NULL', 'loss_cm REAL DEFAULT NULL', 'loss_bd REAL DEFAULT NULL',
  'loss_node_1 REAL DEFAULT NULL', 'loss_node_2 REAL DEFAULT NULL', 'loss_node_3 REAL DEFAULT NULL', 'loss_node_4 REAL DEFAULT NULL',
  'ram_total REAL DEFAULT 0', 'ram_used REAL DEFAULT 0', 'swap_total REAL DEFAULT 0', 'swap_used REAL DEFAULT 0',
  'disk_total REAL DEFAULT 0', 'disk_used REAL DEFAULT 0', 'disk_read_bps REAL', 'disk_write_bps REAL',
  'disk_read_iops REAL', 'disk_write_iops REAL', 'disk_await_ms REAL', 'disk_util REAL',
  'cpu_cores INTEGER DEFAULT 0', 'cpu_info TEXT DEFAULT ""', 'gpu_info TEXT DEFAULT ""', 'arch TEXT DEFAULT ""',
  'os TEXT DEFAULT ""', 'kernel_version TEXT DEFAULT ""', 'region TEXT DEFAULT ""', 'ip_v4 TEXT DEFAULT "0"',
  'ip_v6 TEXT DEFAULT "0"', 'boot_time TEXT DEFAULT ""', 'net_rx_monthly REAL DEFAULT 0', 'net_tx_monthly REAL DEFAULT 0',
];

function seedDatabase(path: string, now: number): void {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE servers (id TEXT PRIMARY KEY, name TEXT, region TEXT, history_partition_id INTEGER, timestamp INTEGER);
    CREATE TABLE metrics_history (${OLD_COLUMNS.join(', ')});
    CREATE TABLE metrics_history_old (${OLD_COLUMNS.join(', ')});
    INSERT INTO servers VALUES ('server-a', 'A', 'HK', 1, 0), ('server-b', 'B', 'US', 2, 0);`);
  const insert = db.prepare(`INSERT INTO metrics_history (id, server_id, timestamp, cpu, net_rx, net_tx, boot_time, ping_ct, ping_bd, loss_ct)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run(1, 'server-a', now - 3_600_000, 10, 1_000, 2_000, 'boot-a', 12, 'false', 0);
  db.prepare(`UPDATE metrics_history SET ram_total = 956, ram_used = 274.8, swap_total = 2047, swap_used = 63,
    disk_total = 15228, disk_used = 5905, cpu_cores = 2, cpu_info = 'AMD EPYC 7K62 48-Core Processor',
    gpu_info = ?, arch = 'amd64', os = 'Ubuntu 26.04.1 LTS', kernel_version = '7.0.0-44-generic',
    ip_v4 = '192.0.2.10', ip_v6 = '2001:db8::10', agent_version = 'v1.1.4' WHERE id = 1`)
    .run(JSON.stringify([{ id: 'gpu-0', name: 'Test GPU', info: 1, mem_used: 128, mem_total: 256 }]));
  insert.run(2, 'server-a', now - 10 * 86_400_000, 20, 2_000, 4_000, 'boot-a', 13, 'false', 0);
  insert.run(3, 'server-a', now - 400 * 86_400_000, 30, 500, 1_000, 'boot-b', 14, 'false', 0);
  const insertOld = db.prepare(`INSERT INTO metrics_history_old (id, server_id, timestamp, cpu, net_rx, net_tx, boot_time, ping_ct, ping_bd, loss_ct)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insertOld.run(4, 'server-a', now - 20 * 86_400_000, 40, 3_000, 6_000, 'boot-a', 15, 'false', 0);
  insertOld.run(5, 'server-a', now - 500 * 86_400_000, 50, 4_000, 8_000, 'boot-b', 16, 'false', 0);
  db.close();
}

function runMigration(path: string, now: number): Record<string, number | string> {
  const result = spawnSync(process.execPath, ['scripts/migrate.mjs', '--db', path, '--now', String(now)], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout) as Record<string, number | string>;
}

test('migration is local, pages old history, seeds timestamps, and is idempotent', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cfsm-migrate-'));
  const path = join(directory, 'old.sqlite');
  const now = Date.UTC(2026, 11, 6, 12);
  try {
    seedDatabase(path, now);
    const first = runMigration(path, now);
    assert.equal(first.mode, 'same-local-file');
    assert.equal(first.pageSize, 5_000);
    assert.equal(first.historyRowsRead, 5);
    assert.equal(first.sampleChunksInserted, 1);
    assert.equal(first.rollupChunksInserted, 5);
    assert.equal(first.serversUpdated, 1);

    const second = runMigration(path, now);
    assert.equal(second.sampleChunksInserted, 0);
    assert.equal(second.rollupChunksInserted, 0);
    assert.equal(second.serversUpdated, 0);

    const db = new DatabaseSync(path, { readOnly: true });
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM rollup_chunks').get() as { n: number }).n, 5);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM metrics_history').get() as { n: number }).n, 3);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM metrics_history_old').get() as { n: number }).n, 2);
    const server = db.prepare("SELECT last_sample_ts, last_seen_ts FROM servers WHERE id = 'server-a'").get() as { last_sample_ts: number; last_seen_ts: number };
    assert.deepEqual({ ...server }, { last_sample_ts: now - 3_600_000, last_seen_ts: now - 3_600_000 });
    const chunk = db.prepare('SELECT data FROM sample_chunks').get() as { data: Uint8Array };
    const imported = sampleFromRecord(decodeChunk('samples', chunk.data)[0]!);
    assert.equal(imported.metrics.ping_bd, false);
    assert.equal(imported.metrics.ram_total, 956);
    assert.equal(imported.metrics.swap_total, 2_047);
    assert.equal(imported.metrics.disk_total, 15_228);
    assert.equal(imported.metrics.cpu_cores, 2);
    assert.equal(imported.metrics.cpu_info, 'AMD EPYC 7K62 48-Core Processor');
    assert.deepEqual(imported.metrics.gpu_info, [{ id: 'gpu-0', name: 'Test GPU', info: 1, mem_used: 128, mem_total: 256 }]);
    assert.equal(imported.metrics.arch, 'amd64');
    assert.equal(imported.metrics.os, 'Ubuntu 26.04.1 LTS');
    assert.equal(imported.metrics.kernel_version, '7.0.0-44-generic');
    assert.equal(imported.metrics.ip_v4, '192.0.2.10');
    assert.equal(imported.metrics.ip_v6, '2001:db8::10');
    assert.equal(imported.agentVersion, 'v1.1.4');
    db.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('migration copies site settings into a separate target without the credentials', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cfsm-migrate-settings-'));
  const source = join(directory, 'old.sqlite');
  const target = join(directory, 'new.sqlite');
  const now = Date.UTC(2026, 11, 6, 12);
  try {
    seedDatabase(source, now);
    const db = new DatabaseSync(source);
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO settings VALUES (?, ?)').run('site_options', JSON.stringify({
      is_public: 'true', notification_webhook_url: 'https://example.invalid/hook', jwt_secret: 'old-session-secret', password: 'old-password',
    }));
    db.prepare('INSERT INTO settings VALUES (?, ?)').run('appearance_options', JSON.stringify({ site_title: '4fu Servers', theme_options: { ping_style: 'blocks' } }));
    db.close();

    const result = spawnSync(process.execPath, ['scripts/migrate.mjs', '--source', source, '--target', target, '--now', String(now)], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal((JSON.parse(result.stdout) as { settingsCopied: number }).settingsCopied, 2);

    const out = new DatabaseSync(target, { readOnly: true });
    const site = JSON.parse((out.prepare("SELECT value FROM settings WHERE key = 'site_options'").get() as { value: string }).value) as Record<string, unknown>;
    const appearance = JSON.parse((out.prepare("SELECT value FROM settings WHERE key = 'appearance_options'").get() as { value: string }).value) as Record<string, unknown>;
    assert.equal(site.notification_webhook_url, 'https://example.invalid/hook');
    assert.equal(appearance.site_title, '4fu Servers');
    for (const field of ['jwt_secret', 'password', 'app_password']) assert.ok(!(field in site), `${field} must not be carried over`);
    out.close();

    const again = spawnSync(process.execPath, ['scripts/migrate.mjs', '--source', source, '--target', target, '--now', String(now)], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    assert.equal(again.status, 0, again.stderr);
    assert.equal((JSON.parse(again.stdout) as { settingsCopied: number }).settingsCopied, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
