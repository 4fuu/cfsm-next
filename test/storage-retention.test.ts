import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { encodeRollupChunk } from '../src/storage/codec.ts';
import { HISTORY_SCHEMA_SQL } from '../src/storage/d1.ts';
import { RETENTION, planRetention } from '../src/storage/retention.ts';

const SERVERS = Array.from({ length: 6 }, (_, index) => `server-${index + 1}`);
const NOW = Date.UTC(2026, 11, 6, 12);

function bucket(ts: number) {
  return { ts, n: 60, cpu: 10, cpu_max: 20, load_avg: '0.10 0.20 0.30', net_rx_delta: 1_000 };
}

test('retention jobs delete bounded D1 chunk rows', () => {
  const plan = planRetention({ now: NOW });
  assert.equal(plan.d1.length, 3);
  assert.ok(plan.d1.every((statement) => statement.params.length <= 100));
  assert.ok(plan.d1.every((statement) => statement.sql.includes('LIMIT ?')));
  assert.deepEqual(plan.d1[2]!.params, ['1h', NOW - 61 * 86_400_000, 500]);
});

test('hourly retention removes months older than five years and keeps newer months', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const insert = db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data) VALUES (?, '1h', ?, 1, ?)");
  const data = encodeRollupChunk([bucket(Date.UTC(2021, 10, 1))]);
  for (const month of [Date.UTC(2021, 10, 1), Date.UTC(2021, 11, 1), Date.UTC(2026, 0, 1)]) insert.run('server', month, data);
  for (const statement of planRetention({ now: NOW, maxAgeDays: 3_650 }).d1) db.prepare(statement.sql).run(...statement.params);
  const rows = db.prepare("SELECT chunk_ts FROM rollup_chunks WHERE resolution = '1h' ORDER BY chunk_ts").all() as Array<{ chunk_ts: number }>;
  assert.deepEqual(rows.map((row) => row.chunk_ts), [Date.UTC(2021, 11, 1), Date.UTC(2026, 0, 1)]);
  db.close();
});

test('the configured age limit removes old chunks before the tier limit', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const insert = db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data) VALUES (?, '5m', ?, 1, ?)");
  const data = encodeRollupChunk([bucket(NOW - 32 * 86_400_000)]);
  const oldTs = NOW - 32 * 86_400_000;
  const recentTs = NOW - 30 * 86_400_000;
  insert.run('server', oldTs, data);
  insert.run('server', recentTs, data);
  for (const statement of planRetention({ now: NOW, maxAgeDays: 30 }).d1) db.prepare(statement.sql).run(...statement.params);
  const rows = db.prepare("SELECT chunk_ts FROM rollup_chunks WHERE resolution = '5m'").all() as Array<{ chunk_ts: number }>;
  assert.deepEqual(rows.map((row) => row.chunk_ts), [recentTs]);
  db.close();
});

test('the age limit keeps every month that ended within it', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const insert = db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data) VALUES (?, '1h', ?, 1, ?)");
  const data = encodeRollupChunk([bucket(NOW)]);
  for (const month of [Date.UTC(2026, 8, 1), Date.UTC(2026, 9, 1), Date.UTC(2026, 10, 1)]) insert.run('server', month, data);
  for (const statement of planRetention({ now: NOW, maxAgeDays: 30 }).d1) db.prepare(statement.sql).run(...statement.params);
  const rows = db.prepare("SELECT chunk_ts FROM rollup_chunks WHERE resolution = '1h' ORDER BY chunk_ts").all() as Array<{ chunk_ts: number }>;
  // November closed five days ago; October closed 35 days ago.
  assert.deepEqual(rows.map((row) => row.chunk_ts), [Date.UTC(2026, 10, 1)]);
  db.close();
});

test('five years of hourly history stay within the monthly D1 size target', () => {
  const monthlyBytes = encodeRollupChunk(Array.from({ length: 744 }, (_, index) => bucket(Date.UTC(2026, 0, 1) + index * 3_600_000))).length;
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const insert = db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data) VALUES (?, '1h', ?, 744, ?)");
  const data = encodeRollupChunk(Array.from({ length: 744 }, (_, index) => bucket(Date.UTC(2026, 0, 1) + index * 3_600_000)));
  let month = Date.UTC(2021, 11, 1);
  while (month < Date.UTC(2026, 11, 1)) {
    for (const serverId of SERVERS) insert.run(serverId, month, data);
    const date = new Date(month);
    month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  }
  const rows = Number((db.prepare("SELECT COUNT(*) AS n FROM rollup_chunks WHERE resolution = '1h'").get() as { n: number }).n);
  assert.equal(rows, SERVERS.length * RETENTION.hourlyYears * 12);
  assert.ok(rows * monthlyBytes <= 60 * 1_048_576);
  db.close();
});
