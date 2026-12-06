import type { HistoryPoint, HistoryResponse, Sample } from '../shared/types.ts';
import { DAY_MS, HOUR_MS, chunkKey, decodeChunk, decodeRollupChunk, monthKey, sampleFromRecord, utcDayStart } from './codec.ts';
import { createHistorySchema } from './d1.ts';
import { downsample } from './rollup.ts';
import { planHistory, queryHistory as queryPlannedHistory } from './tiers.ts';
import type { Span, TierSegment } from './tiers.ts';
import { HistoryWriter as ChunkHistoryWriter, sampleHistoryPoint } from './writer.ts';

export interface HistoryEnv {
  DB: D1Database;
  HISTORY: R2Bucket;
}

export interface HistoryWriter {
  restore(): Promise<void>;
  append(serverId: string, samples: Sample[]): void;
  tick(now: number): Promise<void>;
  openPoints(serverId: string, from: number, to: number): HistoryPoint[];
}

export function createHistoryWriter(env: HistoryEnv): HistoryWriter {
  const engine = new ChunkHistoryWriter(env);
  return {
    async restore() {
      await engine.restore();
    },
    append(serverId, samples) {
      engine.appendInMemory(serverId, samples);
    },
    async tick(now) {
      try {
        await engine.tick(now);
      } catch (error) {
        console.error('[history] tick failed', error);
      }
    },
    openPoints(serverId, from, to) {
      return engine.openPointsSync(serverId, from, to);
    },
  };
}

export interface HistoryQuery {
  id: string;
  hours: number;
  now: number;
  open?: HistoryPoint[];
}

async function chunkSpan(db: D1Database, table: 'sample_chunks' | 'rollup_chunks', id: string, resolution?: '5m'): Promise<Span | undefined> {
  try {
    const where = resolution ? 'server_id = ? AND resolution = ?' : 'server_id = ?';
    const params = resolution ? [id, resolution] : [id];
    const row = await db.prepare(`SELECT MIN(chunk_ts) AS first, MAX(chunk_ts) AS last FROM ${table} WHERE ${where}`).bind(...params).first<{ first: number | null; last: number | null }>();
    if (!row || row.first === null || row.last === null) return undefined;
    return { from: Number(row.first), to: Number(row.last) + (table === 'sample_chunks' ? HOUR_MS : DAY_MS) };
  } catch {
    return undefined;
  }
}

async function loadRaw(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], now: number): Promise<HistoryPoint[]> {
  const firstHour = Math.floor(segment.from / HOUR_MS) * HOUR_MS;
  const rows = await env.DB.prepare('SELECT data FROM sample_chunks WHERE server_id = ? AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts')
    .bind(id, firstHour, segment.to).all<{ data: ArrayBuffer }>();
  const points = rows.results.flatMap((row) => decodeChunk('samples', row.data).map(sampleFromRecord).map(sampleHistoryPoint));
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  points.push(...open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to));
  return points;
}

async function loadFiveMinute(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], now: number): Promise<HistoryPoint[]> {
  const rows = await env.DB.prepare("SELECT data FROM rollup_chunks WHERE server_id = ? AND resolution = '5m' AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts")
    .bind(id, utcDayStart(segment.from), segment.to).all<{ data: ArrayBuffer }>();
  const points = rows.results.flatMap((row) => decodeRollupChunk(row.data));
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const openPoints = open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to);
  points.push(...downsample(openPoints, 300_000));
  return points;
}

async function loadHourly(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], now: number): Promise<HistoryPoint[]> {
  const points: HistoryPoint[] = [];
  const first = new Date(segment.from);
  const last = new Date(segment.to);
  let month = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
  while (month <= last.getTime()) {
    const monthEnd = Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1);
    const object = await env.HISTORY.get(monthKey(id, month));
    if (object) points.push(...decodeRollupChunk(await object.arrayBuffer()));
    else {
      for (let day = month; day < monthEnd; day += DAY_MS) {
        const daily = await env.HISTORY.get(chunkKey(id, day));
        if (daily) points.push(...decodeRollupChunk(await daily.arrayBuffer()));
      }
    }
    month = monthEnd;
  }
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  points.push(...open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to));
  return points;
}

export async function queryHistory(env: HistoryEnv, query: HistoryQuery): Promise<HistoryResponse> {
  const [raw, fiveMinute] = await Promise.all([
    chunkSpan(env.DB, 'sample_chunks', query.id),
    chunkSpan(env.DB, 'rollup_chunks', query.id, '5m'),
  ]);
  const fiveYearsAgo = new Date(query.now);
  fiveYearsAgo.setUTCFullYear(fiveYearsAgo.getUTCFullYear() - 5);
  const openFrom = Math.floor(query.now / HOUR_MS) * HOUR_MS;
  const rawSpan = raw ? { ...raw, to: query.open?.length ? Math.max(raw.to, query.now) : raw.to } : query.open?.length ? { from: openFrom, to: query.now } : undefined;
  const fiveMinuteSpan = fiveMinute ? { ...fiveMinute, to: query.open?.length ? Math.max(fiveMinute.to, query.now) : fiveMinute.to } : query.open?.length ? { from: openFrom, to: query.now } : undefined;
  const plan = planHistory({
    id: query.id,
    hours: query.hours,
    now: query.now,
    availability: {
      raw: rawSpan ? [rawSpan] : [],
      '5m': fiveMinuteSpan ? [fiveMinuteSpan] : [],
      '1h': query.hours > 8_760 ? [{ from: utcDayStart(fiveYearsAgo.getTime()), to: query.now }] : [],
    },
  });
  const open = query.open ?? [];
  return queryPlannedHistory(plan, (segment) => {
    if (segment.resolution === 'raw') return loadRaw(env, query.id, segment, open, query.now);
    if (segment.resolution === '5m') return loadFiveMinute(env, query.id, segment, open, query.now);
    return loadHourly(env, query.id, segment, open, query.now);
  });
}

export async function ensureHistorySchema(db: D1Database): Promise<void> {
  await createHistorySchema(db);
}
