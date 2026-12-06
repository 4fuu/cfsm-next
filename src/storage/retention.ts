import { DAY_MS, utcMonthStart } from './codec.ts';
import type { SqlStatement } from './d1.ts';

export const RETENTION = {
  rawHours: 48,
  fiveMinuteDays: 365,
  hourlyYears: 5,
} as const;

export interface RetentionPlan {
  now: number;
  d1: SqlStatement[];
}

function yearsAgo(now: number, years: number): number {
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() - years);
  return date.getTime();
}

function boundedDelete(table: 'sample_chunks' | 'rollup_chunks', resolution: '5m' | '1h' | null, cutoff: number, batchSize: number): SqlStatement {
  const filter = resolution ? 'resolution = ? AND chunk_ts < ?' : 'chunk_ts < ?';
  const columns = resolution ? 'server_id, resolution, chunk_ts' : 'server_id, chunk_ts';
  const params = resolution ? [resolution, cutoff, batchSize] : [cutoff, batchSize];
  return {
    sql: `DELETE FROM ${table} WHERE (${columns}) IN (
      SELECT ${columns} FROM ${table} WHERE ${filter} ORDER BY chunk_ts LIMIT ?
    )`,
    params: params as SqlStatement['params'],
  };
}

export function planRetention(options: {
  now: number;
  batchSize?: number;
}): RetentionPlan {
  const { now } = options;
  if (!Number.isFinite(now)) throw new TypeError('now must be finite');
  const batchSize = options.batchSize ?? 500;
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) throw new RangeError('batchSize must be a positive integer');
  const d1 = [
    boundedDelete('sample_chunks', null, now - RETENTION.rawHours * 3_600_000, batchSize),
    boundedDelete('rollup_chunks', '5m', now - RETENTION.fiveMinuteDays * DAY_MS, batchSize),
    boundedDelete('rollup_chunks', '1h', utcMonthStart(yearsAgo(now, RETENTION.hourlyYears)), batchSize),
  ];
  return { now, d1 };
}
