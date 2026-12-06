import type { RollupResolution } from './rollup.ts';

export const D1_MAX_BOUND_PARAMETERS = 100;
export const D1_MAX_QUERIES_PER_INVOCATION = 50;
export type ChunkResolution = '5m' | '1h';
export type D1Value = string | number | null | Uint8Array;

export interface SampleChunkRow {
  server_id: string;
  chunk_ts: number;
  n: number;
  data: Uint8Array;
}

export interface RollupChunkRow {
  server_id: string;
  resolution: ChunkResolution;
  chunk_ts: number;
  n: number;
  data: Uint8Array;
}

export interface CheckpointRow {
  server_id: string;
  ts: number;
  data: Uint8Array;
}

export interface HistoryStateRow {
  server_id: string;
  checkpoint_ts: number;
  r2_written_through: number;
  r2_confirmed_through: number;
}

export interface SqlStatement {
  sql: string;
  params: D1Value[];
}

export const HISTORY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sample_chunks (
  server_id TEXT NOT NULL,
  chunk_ts INTEGER NOT NULL,
  n INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (server_id, chunk_ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS rollup_chunks (
  server_id TEXT NOT NULL,
  resolution TEXT NOT NULL,
  chunk_ts INTEGER NOT NULL,
  n INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (server_id, resolution, chunk_ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS history_state (
  server_id TEXT PRIMARY KEY,
  checkpoint_ts INTEGER NOT NULL,
  r2_written_through INTEGER NOT NULL,
  r2_confirmed_through INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS checkpoints (
  server_id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  data BLOB NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_sample_chunks_ts ON sample_chunks(chunk_ts);
CREATE INDEX IF NOT EXISTS idx_rollup_chunks_ts ON rollup_chunks(chunk_ts);
`;

export const HISTORY_SCHEMA_STATEMENTS = HISTORY_SCHEMA_SQL.split(';').map((sql) => sql.trim()).filter(Boolean);

export async function createHistorySchema(db: D1Database): Promise<void> {
  for (const sql of HISTORY_SCHEMA_STATEMENTS) await db.prepare(sql).run();
}

function statements<T>(
  table: 'sample_chunks' | 'rollup_chunks' | 'checkpoints' | 'history_state',
  rows: readonly T[],
  columns: readonly string[],
  conflict: string,
  values: (row: T) => D1Value[],
  mode: 'upsert' | 'ignore',
): SqlStatement[] {
  const perStatement = Math.max(1, Math.floor(D1_MAX_BOUND_PARAMETERS / columns.length));
  const result: SqlStatement[] = [];
  for (let offset = 0; offset < rows.length; offset += perStatement) {
    const chunk = rows.slice(offset, offset + perStatement);
    const params = chunk.flatMap(values);
    if (params.length > D1_MAX_BOUND_PARAMETERS) throw new RangeError('D1 bound parameter limit exceeded');
    const placeholders = chunk.map(() => `(${columns.map(() => '?').join(', ')})`).join(', ');
    const suffix = mode === 'ignore' ? ' ON CONFLICT DO NOTHING' : conflict;
    result.push({
      sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders}${suffix}`,
      params,
    });
  }
  return result;
}

const SAMPLE_CHUNK_COLUMNS = ['server_id', 'chunk_ts', 'n', 'data'] as const;
const ROLLUP_CHUNK_COLUMNS = ['server_id', 'resolution', 'chunk_ts', 'n', 'data'] as const;
const CHECKPOINT_COLUMNS = ['server_id', 'ts', 'data'] as const;
const STATE_COLUMNS = ['server_id', 'checkpoint_ts', 'r2_written_through', 'r2_confirmed_through'] as const;

function chunkConflict(columns: readonly string[]): string {
  const keys = columns.includes('checkpoint_ts') || !columns.includes('chunk_ts')
    ? ['server_id']
    : columns.includes('resolution') ? ['server_id', 'resolution', 'chunk_ts'] : ['server_id', 'chunk_ts'];
  const updates = columns.filter((column) => !keys.includes(column)).map((column) => `${column} = excluded.${column}`).join(', ');
  return ` ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${updates}`;
}

export function sampleChunkStatements(rows: readonly SampleChunkRow[], mode: 'upsert' | 'ignore' = 'upsert'): SqlStatement[] {
  return statements('sample_chunks', rows, SAMPLE_CHUNK_COLUMNS, chunkConflict(SAMPLE_CHUNK_COLUMNS), (row) => [row.server_id, row.chunk_ts, row.n, row.data], mode);
}

export function rollupChunkStatements(rows: readonly RollupChunkRow[], mode: 'upsert' | 'ignore' = 'upsert'): SqlStatement[] {
  return statements('rollup_chunks', rows, ROLLUP_CHUNK_COLUMNS, chunkConflict(ROLLUP_CHUNK_COLUMNS), (row) => [row.server_id, row.resolution, row.chunk_ts, row.n, row.data], mode);
}

export function checkpointStatements(rows: readonly CheckpointRow[]): SqlStatement[] {
  return statements('checkpoints', rows, CHECKPOINT_COLUMNS, chunkConflict(CHECKPOINT_COLUMNS), (row) => [row.server_id, row.ts, row.data], 'upsert');
}

export function historyStateStatements(rows: readonly HistoryStateRow[]): SqlStatement[] {
  return statements('history_state', rows, STATE_COLUMNS, chunkConflict(STATE_COLUMNS), (row) => [row.server_id, row.checkpoint_ts, row.r2_written_through, row.r2_confirmed_through], 'upsert');
}

async function run(db: D1Database, sql: readonly SqlStatement[]): Promise<void> {
  for (let offset = 0; offset < sql.length; offset += D1_MAX_QUERIES_PER_INVOCATION) {
    await db.batch(sql.slice(offset, offset + D1_MAX_QUERIES_PER_INVOCATION).map((statement) => db.prepare(statement.sql).bind(...statement.params)));
  }
}

export async function writeSampleChunks(db: D1Database, rows: readonly SampleChunkRow[]): Promise<void> {
  await run(db, sampleChunkStatements(rows));
}

export async function writeRollupChunks(db: D1Database, rows: readonly RollupChunkRow[]): Promise<void> {
  await run(db, rollupChunkStatements(rows));
}

export async function writeCheckpoints(db: D1Database, rows: readonly CheckpointRow[]): Promise<void> {
  await run(db, checkpointStatements(rows));
}

export async function writeHistoryState(db: D1Database, rows: readonly HistoryStateRow[]): Promise<void> {
  await run(db, historyStateStatements(rows));
}

export async function readCheckpoint(db: D1Database, serverId: string): Promise<CheckpointRow | null> {
  const row = await db.prepare('SELECT server_id, ts, data FROM checkpoints WHERE server_id = ?').bind(serverId).first<CheckpointRow>();
  return row ?? null;
}

export async function readHistoryState(db: D1Database, serverId: string): Promise<HistoryStateRow | null> {
  const row = await db.prepare('SELECT server_id, checkpoint_ts, r2_written_through, r2_confirmed_through FROM history_state WHERE server_id = ?').bind(serverId).first<HistoryStateRow>();
  return row ?? null;
}

export function resolutionStep(resolution: RollupResolution): number {
  return resolution === '1m' ? 60_000 : resolution === '5m' ? 300_000 : 3_600_000;
}
