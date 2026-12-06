import { DAY_MS, utcDayStart } from './codec.ts';
import { D1_MAX_QUERIES_PER_INVOCATION } from './d1.ts';
import type { SqlStatement } from './d1.ts';

export const RETENTION = {
  rawHours: 48,
  fiveMinuteDays: 365,
  dailyObjectDays: 365,
  monthlyObjectYears: 5,
} as const;

export interface R2ObjectRef {
  key: string;
  lastModified: number;
}

export interface RetentionPlan {
  now: number;
  d1: SqlStatement[];
  r2Deletes: string[];
}

function yearsAgo(now: number, years: number): number {
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() - years);
  return utcDayStart(date.getTime());
}

function boundedDelete(table: 'sample_chunks' | 'rollup_chunks', resolution: '5m' | null, cutoff: number, batchSize: number): SqlStatement {
  const filter = resolution ? 'resolution = ? AND chunk_ts < ?' : 'chunk_ts < ?';
  const columns = resolution ? 'server_id, resolution, chunk_ts' : 'server_id, chunk_ts';
  const keys = columns;
  const params = resolution ? [resolution, cutoff, batchSize] : [cutoff, batchSize];
  return {
    sql: `DELETE FROM ${table} WHERE (${keys}) IN (
      SELECT ${columns} FROM ${table} WHERE ${filter} ORDER BY chunk_ts LIMIT ?
    )`,
    params: params as SqlStatement['params'],
  };
}

export function planRetention(options: {
  now: number;
  serverIds: readonly string[];
  r2ConfirmedThrough?: Readonly<Record<string, number>>;
  r2Objects?: readonly R2ObjectRef[];
  batchSize?: number;
  maxR2Operations?: number;
}): RetentionPlan {
  const { now, serverIds } = options;
  if (!Number.isFinite(now)) throw new TypeError('now must be finite');
  const batchSize = options.batchSize ?? 500;
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) throw new RangeError('batchSize must be a positive integer');
  const d1: SqlStatement[] = [
    boundedDelete('sample_chunks', null, now - RETENTION.rawHours * 3_600_000, batchSize),
    boundedDelete('rollup_chunks', '5m', now - RETENTION.fiveMinuteDays * DAY_MS, batchSize),
  ];
  for (const serverId of [...new Set(serverIds)]) {
    const confirmed = options.r2ConfirmedThrough?.[serverId];
    if (confirmed === undefined || !Number.isFinite(confirmed)) continue;
    if (d1.length >= D1_MAX_QUERIES_PER_INVOCATION) break;
    d1.push({
      sql: `DELETE FROM rollup_chunks WHERE (server_id, resolution, chunk_ts) IN (
        SELECT server_id, resolution, chunk_ts FROM rollup_chunks
        WHERE server_id = ? AND resolution = '1h' AND chunk_ts < ? ORDER BY chunk_ts LIMIT ?
      )`,
      params: [serverId, Math.min(confirmed, now), batchSize],
    });
  }

  const dailyCutoff = yearsAgo(now, 1);
  const monthlyCutoff = yearsAgo(now, RETENTION.monthlyObjectYears);
  const maxR2Operations = options.maxR2Operations ?? D1_MAX_QUERIES_PER_INVOCATION;
  const r2Deletes = (options.r2Objects ?? []).filter((object) => {
    const daily = /^hist\/[^/]+\/\d{4}-\d{2}-\d{2}\.bin$/.test(object.key);
    const monthly = /^hist\/[^/]+\/\d{4}-\d{2}\.bin$/.test(object.key);
    return (daily && object.lastModified < dailyCutoff) || (monthly && object.lastModified < monthlyCutoff);
  }).sort((a, b) => a.lastModified - b.lastModified || a.key.localeCompare(b.key))
    .slice(0, maxR2Operations)
    .map((object) => object.key);
  return { now, d1, r2Deletes };
}
