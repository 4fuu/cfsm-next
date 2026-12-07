import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import {
  HISTORY_SCHEMA_SQL,
  checkpointStatements,
  createHistorySchema,
  rollupChunkStatements,
  sampleChunkStatements,
} from '../src/storage/d1.ts';

function blob(value: number): Uint8Array {
  return new Uint8Array([value, 0, 0, 0]);
}

function d1(db: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      let params: SQLInputValue[] = [];
      const bound = {
        bind(...values: SQLInputValue[]) { params = values; return bound; },
        async run() { statement.run(...params); return { success: true }; },
        async all() { return { results: statement.all(...params) }; },
        async first() { return statement.get(...params) ?? null; },
      };
      return bound;
    },
    async batch() {},
  } as unknown as D1Database;
}

test('chunk schema matches the contract and uses WITHOUT ROWID keys', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const expected: Record<string, string[]> = {
    sample_chunks: ['server_id', 'chunk_ts', 'n', 'data', 'r2_key', 'bytes'],
    rollup_chunks: ['server_id', 'resolution', 'chunk_ts', 'n', 'data', 'r2_key', 'bytes'],
    checkpoints: ['server_id', 'ts', 'data'],
  };
  for (const [table, columns] of Object.entries(expected)) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    assert.deepEqual(info.map((column) => column.name), columns);
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
    assert.ok(sql.includes('WITHOUT ROWID'));
  }
  db.close();
});

test('schema migration adds R2 and byte columns and backfills existing chunks', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE sample_chunks (server_id TEXT, chunk_ts INTEGER, n INTEGER, data BLOB, PRIMARY KEY (server_id, chunk_ts)) WITHOUT ROWID;
    CREATE TABLE rollup_chunks (server_id TEXT, resolution TEXT, chunk_ts INTEGER, n INTEGER, data BLOB, PRIMARY KEY (server_id, resolution, chunk_ts)) WITHOUT ROWID;`);
  const data = blob(7);
  db.prepare('INSERT INTO sample_chunks VALUES (?, ?, 1, ?)').run('server', 1, data);
  await createHistorySchema(d1(db));
  const sampleColumns = db.prepare('PRAGMA table_info(sample_chunks)').all() as Array<{ name: string }>;
  const rollupColumns = db.prepare('PRAGMA table_info(rollup_chunks)').all() as Array<{ name: string }>;
  assert.ok(sampleColumns.some((column) => column.name === 'r2_key'));
  assert.ok(sampleColumns.some((column) => column.name === 'bytes'));
  assert.ok(rollupColumns.some((column) => column.name === 'r2_key'));
  assert.ok(rollupColumns.some((column) => column.name === 'bytes'));
  assert.equal((db.prepare('SELECT bytes FROM sample_chunks').get() as { bytes: number }).bytes, data.length);
  db.close();
});

test('chunk writers stay below 100 bound parameters and conflict correctly', () => {
  const samples = Array.from({ length: 6 }, (_, index) => ({ server_id: `s${index}`, chunk_ts: index, n: 60, data: blob(index) }));
  const rollups = samples.map((row) => ({ ...row, resolution: '5m' as const }));
  const checkpoints = samples.map((row) => ({ server_id: row.server_id, ts: row.chunk_ts, data: row.data }));
  const statements = [
    ...sampleChunkStatements(samples),
    ...rollupChunkStatements(rollups),
    ...checkpointStatements(checkpoints),
  ];
  assert.deepEqual(statements.map((statement) => statement.params.length), [24, 30, 18]);
  assert.ok(statements.every((statement) => statement.params.length <= 100));

  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  for (const statement of statements) db.prepare(statement.sql).run(...statement.params);
  for (const statement of sampleChunkStatements(samples, 'ignore')) db.prepare(statement.sql).run(...statement.params);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 6);
  const replacement = sampleChunkStatements([{ ...samples[0]!, n: 120 }])[0]!;
  db.prepare(replacement.sql).run(...replacement.params);
  assert.equal((db.prepare("SELECT n FROM sample_chunks WHERE server_id = 's0'").get() as { n: number }).n, 120);
  db.close();
});
