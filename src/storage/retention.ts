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

const LONGEST_MONTH_MS = 31 * DAY_MS;

/**
 * A chunk is dated by the start of its day or month, so the age limit is
 * measured from the end of that period: a limit of 30 days keeps every day and
 * month that ended within the last 30 days.
 */
export function retentionCutoffs(now: number, maxAgeDays = 30): { raw: number; fiveMinute: number; hourly: number } {
  const ageCutoff = now - maxAgeDays * DAY_MS;
  return {
    raw: Math.max(now - RETENTION.rawHours * 3_600_000, ageCutoff),
    fiveMinute: Math.max(now - RETENTION.fiveMinuteDays * DAY_MS, ageCutoff - DAY_MS),
    hourly: Math.max(utcMonthStart(yearsAgo(now, RETENTION.hourlyYears)), ageCutoff - LONGEST_MONTH_MS),
  };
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
  maxAgeDays?: number;
  batchSize?: number;
}): RetentionPlan {
  const { now } = options;
  if (!Number.isFinite(now)) throw new TypeError('now must be finite');
  const batchSize = options.batchSize ?? 500;
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) throw new RangeError('batchSize must be a positive integer');
  const maxAgeDays = options.maxAgeDays ?? 30;
  if (!Number.isSafeInteger(maxAgeDays) || maxAgeDays <= 0) throw new RangeError('maxAgeDays must be a positive integer');
  const cutoffs = retentionCutoffs(now, maxAgeDays);
  const d1 = [
    boundedDelete('sample_chunks', null, cutoffs.raw, batchSize),
    boundedDelete('rollup_chunks', '5m', cutoffs.fiveMinute, batchSize),
    boundedDelete('rollup_chunks', '1h', cutoffs.hourly, batchSize),
  ];
  return { now, d1 };
}
