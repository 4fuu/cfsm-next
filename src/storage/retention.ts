import { chunkKey, DAY_MS, HOUR_MS, utcDayStart } from './codec.ts';
import { D1_MAX_QUERIES_PER_INVOCATION } from './d1.ts';
import type { SqlStatement } from './d1.ts';

export const RETENTION = {
  rawHours: 48,
  minuteDays: 30,
  fiveMinuteDays: 365,
  hourYears: 5,
} as const;

export interface R2ObjectRef {
  key: string;
  lastModified: number;
}

export interface R2Write {
  key: string;
  serverId: string;
  ts: number;
}

export interface RetentionPlan {
  now: number;
  closedHour: number;
  cutoffs: {
    raw: number;
    '1m': number;
    '5m': number;
    '1h': number;
  };
  d1: SqlStatement[];
  r2Writes: R2Write[];
  r2Deletes: string[];
}

function fiveYearsAgo(now: number): number {
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() - RETENTION.hourYears);
  return utcDayStart(date.getTime());
}

export function planHourlyWrites(
  now: number,
  serverIds: readonly string[],
  writtenThrough: Readonly<Record<string, number>> = {},
): R2Write[] {
  if (!Number.isFinite(now)) throw new TypeError('now must be finite');
  const closedHour = Math.floor(now / HOUR_MS) * HOUR_MS - HOUR_MS;
  return [...new Set(serverIds)]
    .filter((serverId) => (writtenThrough[serverId] ?? -Infinity) < closedHour + HOUR_MS)
    .map((serverId) => ({
      key: chunkKey(serverId, closedHour),
      serverId,
      ts: closedHour,
    }));
}

export function planRetention(options: {
  now: number;
  serverIds: readonly string[];
  batchSize?: number;
  r2Objects?: readonly R2ObjectRef[];
  r2ConfirmedThrough?: Readonly<Record<string, number>>;
  r2WrittenThrough?: Readonly<Record<string, number>>;
  maxR2Operations?: number;
}): RetentionPlan {
  const { now, serverIds } = options;
  if (!Number.isFinite(now)) throw new TypeError('now must be finite');
  const batchSize = options.batchSize ?? 500;
  if (!Number.isSafeInteger(batchSize) || batchSize <= 0) throw new RangeError('batchSize must be a positive integer');
  const closedHour = Math.floor(now / HOUR_MS) * HOUR_MS - HOUR_MS;
  const cutoffs = {
    raw: now - RETENTION.rawHours * HOUR_MS,
    '1m': now - RETENTION.minuteDays * DAY_MS,
    '5m': now - RETENTION.fiveMinuteDays * DAY_MS,
    '1h': now,
  };
  const d1: SqlStatement[] = [];
  const addDelete = (table: 'samples' | 'rollups', serverId: string, resolution: '1m' | '5m' | '1h' | null, cutoff: number) => {
    if (d1.length >= D1_MAX_QUERIES_PER_INVOCATION) return;
    if (table === 'samples') {
      d1.push({
        sql: `DELETE FROM samples WHERE (server_id, ts) IN (
          SELECT server_id, ts FROM samples WHERE server_id = ? AND ts < ? ORDER BY ts LIMIT ?
        )`,
        params: [serverId, cutoff, batchSize],
      });
      return;
    }
    d1.push({
      sql: `DELETE FROM rollups WHERE (server_id, resolution, bucket_ts) IN (
        SELECT server_id, resolution, bucket_ts FROM rollups
        WHERE server_id = ? AND resolution = ? AND bucket_ts < ? ORDER BY bucket_ts LIMIT ?
      )`,
      params: [serverId, resolution!, cutoff, batchSize],
    });
  };

  for (const serverId of [...new Set(serverIds)]) {
    addDelete('samples', serverId, null, cutoffs.raw);
    addDelete('rollups', serverId, '1m', cutoffs['1m']);
    addDelete('rollups', serverId, '5m', cutoffs['5m']);
    const confirmedThrough = options.r2ConfirmedThrough?.[serverId];
    if (confirmedThrough !== undefined && Number.isFinite(confirmedThrough)) {
      addDelete('rollups', serverId, '1h', Math.min(confirmedThrough, now));
    }
  }

  const r2Writes = planHourlyWrites(now, serverIds, options.r2WrittenThrough);
  const maxR2Operations = options.maxR2Operations ?? D1_MAX_QUERIES_PER_INVOCATION;
  if (r2Writes.length > maxR2Operations) throw new RangeError('hourly R2 writes exceed the operation budget');
  const cutoffDay = fiveYearsAgo(now);
  const r2Deletes = (options.r2Objects ?? [])
    .filter((object) => object.lastModified < cutoffDay)
    .sort((a, b) => a.lastModified - b.lastModified || a.key.localeCompare(b.key))
    .slice(0, Math.max(0, maxR2Operations - r2Writes.length))
    .map((object) => object.key);

  return { now, closedHour, cutoffs, d1, r2Writes, r2Deletes };
}
