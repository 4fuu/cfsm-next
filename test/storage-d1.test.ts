import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  HISTORY_SCHEMA_SQL,
  checkpointStatements,
  historyStateStatements,
  rollupChunkStatements,
  sampleChunkStatements,
} from '../src/storage/d1.ts';

function blob(value: number): Uint8Array {
  return new Uint8Array([value, 0, 0, 0]);
}

test('chunk schema matches the contract and uses WITHOUT ROWID keys', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const expected: Record<string, string[]> = {
    sample_chunks: ['server_id', 'chunk_ts', 'n', 'data'],
    rollup_chunks: ['server_id', 'resolution', 'chunk_ts', 'n', 'data'],
    history_state: ['server_id', 'checkpoint_ts', 'r2_written_through', 'r2_confirmed_through'],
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

test('chunk writers stay below 100 bound parameters and conflict correctly', () => {
  const samples = Array.from({ length: 6 }, (_, index) => ({ server_id: `s${index}`, chunk_ts: index, n: 60, data: blob(index) }));
  const rollups = samples.map((row) => ({ ...row, resolution: '5m' as const }));
  const checkpoints = samples.map((row) => ({ server_id: row.server_id, ts: row.chunk_ts, data: row.data }));
  const states = samples.map((row) => ({ server_id: row.server_id, checkpoint_ts: row.chunk_ts, r2_written_through: 10, r2_confirmed_through: 10 }));
  const statements = [
    ...sampleChunkStatements(samples),
    ...rollupChunkStatements(rollups),
    ...checkpointStatements(checkpoints),
    ...historyStateStatements(states),
  ];
  assert.deepEqual(statements.map((statement) => statement.params.length), [24, 30, 18, 24]);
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
