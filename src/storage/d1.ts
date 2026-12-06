import type { HistoryPoint, Sample } from '../shared/types.ts';
import { PROBE_KEYS } from '../shared/types.ts';
import type { RollupBucket, RollupResolution } from './rollup.ts';

export const D1_MAX_BOUND_PARAMETERS = 100;
export const D1_MAX_QUERIES_PER_INVOCATION = 50;

export const SAMPLE_COLUMNS = [
  'server_id', 'ts', 'cpu', 'load_avg', 'net_in_speed', 'net_out_speed', 'net_rx', 'net_tx',
  'ram_used', 'swap_used', 'disk_used', 'disk_read_bps', 'disk_write_bps', 'disk_read_iops',
  'disk_write_iops', 'disk_await_ms', 'disk_util', 'processes', 'tcp_conn', 'udp_conn',
  'ping_ct', 'ping_cu', 'ping_cm', 'ping_bd', 'ping_node_1', 'ping_node_2', 'ping_node_3', 'ping_node_4',
  'loss_ct', 'loss_cu', 'loss_cm', 'loss_bd', 'loss_node_1', 'loss_node_2', 'loss_node_3', 'loss_node_4',
] as const;

export const ROLLUP_COLUMNS = [
  'server_id', 'resolution', 'bucket_ts', 'n', 'cpu_avg', 'cpu_max', 'ram_used_avg', 'ram_used_max',
  'swap_used_avg', 'disk_used_avg', 'net_in_avg', 'net_in_max', 'net_out_avg', 'net_out_max',
  'net_rx_delta', 'net_tx_delta', 'load_avg', 'processes_avg', 'tcp_avg', 'udp_avg', 'disk_util_avg',
  'ping_ct_avg', 'ping_ct_max', 'ping_ct_loss', 'ping_cu_avg', 'ping_cu_max', 'ping_cu_loss',
  'ping_cm_avg', 'ping_cm_max', 'ping_cm_loss', 'ping_bd_avg', 'ping_bd_max', 'ping_bd_loss',
] as const;

export type SqlValue = string | number | null;
export type SampleRow = Record<(typeof SAMPLE_COLUMNS)[number], SqlValue>;
export type RollupRow = Record<(typeof ROLLUP_COLUMNS)[number], SqlValue>;

export interface SqlStatement {
  sql: string;
  params: SqlValue[];
}

export const HISTORY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS samples (
  server_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  cpu REAL,
  load_avg TEXT,
  net_in_speed REAL,
  net_out_speed REAL,
  net_rx REAL,
  net_tx REAL,
  ram_used REAL,
  swap_used REAL,
  disk_used REAL,
  disk_read_bps REAL,
  disk_write_bps REAL,
  disk_read_iops REAL,
  disk_write_iops REAL,
  disk_await_ms REAL,
  disk_util REAL,
  processes INTEGER,
  tcp_conn INTEGER,
  udp_conn INTEGER,
  ping_ct INTEGER,
  ping_cu INTEGER,
  ping_cm INTEGER,
  ping_bd INTEGER,
  ping_node_1 INTEGER,
  ping_node_2 INTEGER,
  ping_node_3 INTEGER,
  ping_node_4 INTEGER,
  loss_ct REAL,
  loss_cu REAL,
  loss_cm REAL,
  loss_bd REAL,
  loss_node_1 REAL,
  loss_node_2 REAL,
  loss_node_3 REAL,
  loss_node_4 REAL,
  PRIMARY KEY (server_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS rollups (
  server_id TEXT NOT NULL,
  resolution TEXT NOT NULL,
  bucket_ts INTEGER NOT NULL,
  n INTEGER NOT NULL,
  cpu_avg REAL,
  cpu_max REAL,
  ram_used_avg REAL,
  ram_used_max REAL,
  swap_used_avg REAL,
  disk_used_avg REAL,
  net_in_avg REAL,
  net_in_max REAL,
  net_out_avg REAL,
  net_out_max REAL,
  net_rx_delta REAL,
  net_tx_delta REAL,
  load_avg TEXT,
  processes_avg REAL,
  tcp_avg REAL,
  udp_avg REAL,
  disk_util_avg REAL,
  ping_ct_avg REAL,
  ping_ct_max REAL,
  ping_ct_loss REAL,
  ping_cu_avg REAL,
  ping_cu_max REAL,
  ping_cu_loss REAL,
  ping_cm_avg REAL,
  ping_cm_max REAL,
  ping_cm_loss REAL,
  ping_bd_avg REAL,
  ping_bd_max REAL,
  ping_bd_loss REAL,
  PRIMARY KEY (server_id, resolution, bucket_ts)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_samples_ts ON samples(ts);
CREATE INDEX IF NOT EXISTS idx_rollups_bucket_ts ON rollups(bucket_ts);
`;

export const HISTORY_SCHEMA_STATEMENTS = HISTORY_SCHEMA_SQL.split(';')
  .map((statement) => statement.trim())
  .filter(Boolean);

export async function createHistorySchema(db: D1Database): Promise<void> {
  for (const statement of HISTORY_SCHEMA_STATEMENTS) await db.prepare(statement).run();
}

function numeric(value: unknown, fallback: number | null = 0): number | null {
  if (value === null || value === undefined || value === false || value === '') return fallback;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function probe(value: unknown): SqlValue {
  if (value === false) return 'false';
  if (value === null || value === undefined || value === '') return null;
  return numeric(value, null);
}

export function sampleRowFromSample(serverId: string, sample: Sample): SampleRow {
  const metrics = sample.metrics;
  return {
    server_id: serverId,
    ts: sample.ts,
    cpu: numeric(metrics.cpu),
    load_avg: metrics.load_avg ?? '0 0 0',
    net_in_speed: numeric(metrics.net_in_speed),
    net_out_speed: numeric(metrics.net_out_speed),
    net_rx: numeric(metrics.net_rx),
    net_tx: numeric(metrics.net_tx),
    ram_used: numeric(metrics.ram_used),
    swap_used: numeric(metrics.swap_used),
    disk_used: numeric(metrics.disk_used),
    disk_read_bps: numeric(metrics.disk?.read_bps),
    disk_write_bps: numeric(metrics.disk?.write_bps),
    disk_read_iops: numeric(metrics.disk?.read_iops),
    disk_write_iops: numeric(metrics.disk?.write_iops),
    disk_await_ms: numeric(metrics.disk?.await_ms),
    disk_util: numeric(metrics.disk?.util),
    processes: numeric(metrics.processes),
    tcp_conn: numeric(metrics.tcp_conn),
    udp_conn: numeric(metrics.udp_conn),
    ping_ct: probe(metrics.ping_ct),
    ping_cu: probe(metrics.ping_cu),
    ping_cm: probe(metrics.ping_cm),
    ping_bd: probe(metrics.ping_bd),
    ping_node_1: probe(metrics.ping_node_1),
    ping_node_2: probe(metrics.ping_node_2),
    ping_node_3: probe(metrics.ping_node_3),
    ping_node_4: probe(metrics.ping_node_4),
    loss_ct: probe(metrics.loss_ct),
    loss_cu: probe(metrics.loss_cu),
    loss_cm: probe(metrics.loss_cm),
    loss_bd: probe(metrics.loss_bd),
    loss_node_1: probe(metrics.loss_node_1),
    loss_node_2: probe(metrics.loss_node_2),
    loss_node_3: probe(metrics.loss_node_3),
    loss_node_4: probe(metrics.loss_node_4),
  };
}

export function rollupRowFromBucket(
  serverId: string,
  resolution: RollupResolution,
  bucket: RollupBucket,
): RollupRow {
  return {
    server_id: serverId,
    resolution,
    bucket_ts: bucket.ts,
    n: bucket.n,
    cpu_avg: bucket.cpu ?? null,
    cpu_max: bucket.cpu_max ?? null,
    ram_used_avg: bucket.ram_used ?? null,
    ram_used_max: bucket.ram_used_max ?? null,
    swap_used_avg: bucket.swap_used ?? null,
    disk_used_avg: bucket.disk_used ?? null,
    net_in_avg: bucket.net_in_speed ?? null,
    net_in_max: bucket.net_in_speed_max ?? null,
    net_out_avg: bucket.net_out_speed ?? null,
    net_out_max: bucket.net_out_speed_max ?? null,
    net_rx_delta: bucket.net_rx_delta ?? null,
    net_tx_delta: bucket.net_tx_delta ?? null,
    load_avg: bucket.load_avg ?? null,
    processes_avg: bucket.processes ?? null,
    tcp_avg: bucket.tcp_conn ?? null,
    udp_avg: bucket.udp_conn ?? null,
    disk_util_avg: bucket.disk_util ?? null,
    ping_ct_avg: bucket.ping_ct ?? null,
    ping_ct_max: bucket.ping_ct_max ?? null,
    ping_ct_loss: bucket.loss_ct ?? null,
    ping_cu_avg: bucket.ping_cu ?? null,
    ping_cu_max: bucket.ping_cu_max ?? null,
    ping_cu_loss: bucket.loss_cu ?? null,
    ping_cm_avg: bucket.ping_cm ?? null,
    ping_cm_max: bucket.ping_cm_max ?? null,
    ping_cm_loss: bucket.loss_cm ?? null,
    ping_bd_avg: bucket.ping_bd ?? null,
    ping_bd_max: bucket.ping_bd_max ?? null,
    ping_bd_loss: bucket.loss_bd ?? null,
  };
}

export function historyPointFromSampleRow(row: SampleRow): HistoryPoint {
  const point: HistoryPoint = { ts: Number(row.ts), n: 1 };
  const direct: Array<[keyof HistoryPoint, (typeof SAMPLE_COLUMNS)[number]]> = [
    ['cpu', 'cpu'], ['load_avg', 'load_avg'], ['net_in_speed', 'net_in_speed'],
    ['net_out_speed', 'net_out_speed'], ['net_rx', 'net_rx'], ['net_tx', 'net_tx'],
    ['ram_used', 'ram_used'], ['swap_used', 'swap_used'], ['disk_used', 'disk_used'],
    ['disk_read_bps', 'disk_read_bps'], ['disk_write_bps', 'disk_write_bps'],
    ['disk_read_iops', 'disk_read_iops'], ['disk_write_iops', 'disk_write_iops'],
    ['disk_await_ms', 'disk_await_ms'], ['disk_util', 'disk_util'], ['processes', 'processes'],
    ['tcp_conn', 'tcp_conn'], ['udp_conn', 'udp_conn'],
  ];
  for (const [target, source] of direct) {
    const value = row[source];
    if (value !== null) point[target] = value as never;
  }
  for (const key of PROBE_KEYS) {
    for (const prefix of ['ping', 'loss'] as const) {
      const value = row[`${prefix}_${key}`];
      if (value === 'false') continue;
      if (value !== null) point[`${prefix}_${key}`] = Number(value);
    }
  }
  return point;
}

export function historyPointFromRollupRow(row: RollupRow): HistoryPoint {
  return {
    ts: Number(row.bucket_ts),
    n: Number(row.n),
    cpu: row.cpu_avg === null ? undefined : Number(row.cpu_avg),
    cpu_max: row.cpu_max === null ? undefined : Number(row.cpu_max),
    ram_used: row.ram_used_avg === null ? undefined : Number(row.ram_used_avg),
    ram_used_max: row.ram_used_max === null ? undefined : Number(row.ram_used_max),
    swap_used: row.swap_used_avg === null ? undefined : Number(row.swap_used_avg),
    disk_used: row.disk_used_avg === null ? undefined : Number(row.disk_used_avg),
    net_in_speed: row.net_in_avg === null ? undefined : Number(row.net_in_avg),
    net_in_speed_max: row.net_in_max === null ? undefined : Number(row.net_in_max),
    net_out_speed: row.net_out_avg === null ? undefined : Number(row.net_out_avg),
    net_out_speed_max: row.net_out_max === null ? undefined : Number(row.net_out_max),
    net_rx_delta: row.net_rx_delta === null ? undefined : Number(row.net_rx_delta),
    net_tx_delta: row.net_tx_delta === null ? undefined : Number(row.net_tx_delta),
    load_avg: row.load_avg === null ? undefined : String(row.load_avg),
    processes: row.processes_avg === null ? undefined : Number(row.processes_avg),
    tcp_conn: row.tcp_avg === null ? undefined : Number(row.tcp_avg),
    udp_conn: row.udp_avg === null ? undefined : Number(row.udp_avg),
    disk_util: row.disk_util_avg === null ? undefined : Number(row.disk_util_avg),
    ping_ct: row.ping_ct_avg === null ? null : Number(row.ping_ct_avg),
    ping_ct_max: row.ping_ct_max === null ? null : Number(row.ping_ct_max),
    loss_ct: row.ping_ct_loss === null ? null : Number(row.ping_ct_loss),
    ping_cu: row.ping_cu_avg === null ? null : Number(row.ping_cu_avg),
    ping_cu_max: row.ping_cu_max === null ? null : Number(row.ping_cu_max),
    loss_cu: row.ping_cu_loss === null ? null : Number(row.ping_cu_loss),
    ping_cm: row.ping_cm_avg === null ? null : Number(row.ping_cm_avg),
    ping_cm_max: row.ping_cm_max === null ? undefined : Number(row.ping_cm_max),
    loss_cm: row.ping_cm_loss === null ? null : Number(row.ping_cm_loss),
    ping_bd: row.ping_bd_avg === null ? null : Number(row.ping_bd_avg),
    ping_bd_max: row.ping_bd_max === null ? null : Number(row.ping_bd_max),
    loss_bd: row.ping_bd_loss === null ? null : Number(row.ping_bd_loss),
  };
}

function rowsPerStatement(columnCount: number): number {
  return Math.max(1, Math.floor(D1_MAX_BOUND_PARAMETERS / columnCount));
}

function valuesSql(rowCount: number, columnCount: number): string {
  return Array.from({ length: rowCount }, () => `(${Array.from({ length: columnCount }, () => '?').join(', ')})`).join(', ');
}

function statementChunks<T>(
  rows: readonly T[],
  columns: readonly string[],
  values: (row: T) => SqlValue[],
): SqlStatement[] {
  const size = rowsPerStatement(columns.length);
  const statements: SqlStatement[] = [];
  for (let offset = 0; offset < rows.length; offset += size) {
    const chunk = rows.slice(offset, offset + size);
    const params = chunk.flatMap(values);
    if (params.length > D1_MAX_BOUND_PARAMETERS) throw new RangeError('D1 bound parameter limit exceeded');
    statements.push({
      sql: valuesSql(chunk.length, columns.length),
      params,
    });
  }
  return statements;
}

export function sampleInsertStatements(rows: readonly SampleRow[]): SqlStatement[] {
  const columns = SAMPLE_COLUMNS.join(', ');
  return statementChunks(rows, SAMPLE_COLUMNS, (row) => SAMPLE_COLUMNS.map((column) => row[column]))
    .map((statement) => ({
      sql: `INSERT OR IGNORE INTO samples (${columns}) VALUES ${statement.sql}`,
      params: statement.params,
    }));
}

export function rollupInsertStatements(rows: readonly RollupRow[]): SqlStatement[] {
  const columns = ROLLUP_COLUMNS.join(', ');
  return statementChunks(rows, ROLLUP_COLUMNS, (row) => ROLLUP_COLUMNS.map((column) => row[column]))
    .map((statement) => ({
      sql: `INSERT OR IGNORE INTO rollups (${columns}) VALUES ${statement.sql}`,
      params: statement.params,
    }));
}

export function rollupUpsertStatements(rows: readonly RollupRow[]): SqlStatement[] {
  const columns = ROLLUP_COLUMNS.join(', ');
  const updates = ROLLUP_COLUMNS.filter((column) => !['server_id', 'resolution', 'bucket_ts'].includes(column))
    .map((column) => `${column} = excluded.${column}`)
    .join(', ');
  return statementChunks(rows, ROLLUP_COLUMNS, (row) => ROLLUP_COLUMNS.map((column) => row[column]))
    .map((statement) => ({
      sql: `INSERT INTO rollups (${columns}) VALUES ${statement.sql} ON CONFLICT (server_id, resolution, bucket_ts) DO UPDATE SET ${updates}`,
      params: statement.params,
    }));
}

async function runStatements(db: D1Database, statements: readonly SqlStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += D1_MAX_QUERIES_PER_INVOCATION) {
    const batch = statements.slice(offset, offset + D1_MAX_QUERIES_PER_INVOCATION);
    await db.batch(batch.map((statement) => db.prepare(statement.sql).bind(...statement.params)));
  }
}

export async function insertSamples(db: D1Database, rows: readonly SampleRow[]): Promise<void> {
  await runStatements(db, sampleInsertStatements(rows));
}

export async function upsertRollups(db: D1Database, rows: readonly RollupRow[]): Promise<void> {
  await runStatements(db, rollupUpsertStatements(rows));
}
