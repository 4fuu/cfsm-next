import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  HISTORY_SCHEMA_SQL,
  ROLLUP_COLUMNS,
  SAMPLE_COLUMNS,
  historyPointFromSampleRow,
  rollupRowFromBucket,
  rollupUpsertStatements,
  sampleInsertStatements,
  sampleRowFromSample,
} from '../src/storage/d1.ts';
import { rollup } from '../src/storage/rollup.ts';

function sample(ts: number, cpu: number) {
  return {
    ts,
    metrics: {
      cpu,
      load_avg: '0.10 0.20 0.30',
      net_rx: 1_000 + ts,
      net_tx: 2_000 + ts,
      net_in_speed: 100,
      net_out_speed: 200,
      ram_used: 400,
      swap_used: 20,
      disk_used: 1_000,
      disk: { util: 3, read_bps: 10 },
      processes: 50,
      tcp_conn: 10,
      udp_conn: 2,
      ping_ct: 12,
      ping_bd: false as const,
      loss_ct: 0,
    },
  };
}

test('schema matches the contract and uses WITHOUT ROWID keys', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const sampleInfo = db.prepare('PRAGMA table_info(samples)').all() as Array<{ name: string }>;
  const rollupInfo = db.prepare('PRAGMA table_info(rollups)').all() as Array<{ name: string }>;
  assert.deepEqual(sampleInfo.map((column) => column.name), [...SAMPLE_COLUMNS]);
  assert.deepEqual(rollupInfo.map((column) => column.name), [...ROLLUP_COLUMNS]);
  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name IN ('samples', 'rollups') ORDER BY name").all() as Array<{ sql: string }>;
  assert.equal(schema.length, 2);
  assert.ok(schema.every((table) => table.sql.includes('WITHOUT ROWID')));
  assert.ok(schema.some((table) => table.sql.includes('PRIMARY KEY (server_id, ts)')));
  assert.ok(schema.some((table) => table.sql.includes('PRIMARY KEY (server_id, resolution, bucket_ts)')));
  db.close();
});

test('sample inserts split wide rows below 100 bound parameters and ignore duplicates', () => {
  const rows = Array.from({ length: 5 }, (_, index) => sampleRowFromSample('server', sample(index * 60_000, index)));
  const statements = sampleInsertStatements(rows);
  assert.deepEqual(statements.map((statement) => statement.params.length), [72, 72, 36]);
  assert.ok(statements.every((statement) => statement.params.length <= 100));
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  for (const statement of statements) db.prepare(statement.sql).run(...statement.params);
  for (const statement of statements) db.prepare(statement.sql).run(...statement.params);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM samples').get() as { n: number }).n, 5);
  const stored = db.prepare('SELECT * FROM samples WHERE ts = 0').get() as unknown as ReturnType<typeof sampleRowFromSample>;
  const point = historyPointFromSampleRow(stored);
  assert.equal(point.cpu, 0);
  assert.equal(point.ping_ct, 12);
  assert.equal(point.ping_bd, undefined);
  assert.equal(stored.ping_bd, 'false');
  db.close();
});

test('rollup upserts split below 100 bound parameters and replace an existing bucket', () => {
  const bucket = rollup([sample(0, 10), sample(60_000, 20)], '1m')[0]!;
  const rows = Array.from({ length: 4 }, (_, index) => rollupRowFromBucket(`server-${index}`, '1m', bucket));
  const statements = rollupUpsertStatements(rows);
  assert.deepEqual(statements.map((statement) => statement.params.length), [99, 33]);
  assert.ok(statements.every((statement) => statement.params.length <= 100));
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  for (const statement of statements) db.prepare(statement.sql).run(...statement.params);
  const replacement = rollupRowFromBucket('server-0', '1m', { ...bucket, n: 99, cpu: 42 });
  const upsert = rollupUpsertStatements([replacement])[0]!;
  db.prepare(upsert.sql).run(...upsert.params);
  const row = db.prepare("SELECT n, cpu_avg FROM rollups WHERE server_id = 'server-0'").get() as { n: number; cpu_avg: number };
  assert.equal(row.n, 99);
  assert.equal(row.cpu_avg, 42);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM rollups').get() as { n: number }).n, 4);
  db.close();
});
