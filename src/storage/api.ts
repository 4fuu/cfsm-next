import type { HistoryPoint, HistoryResponse, Sample } from '../shared/types.ts';
import { DAY_MS, HOUR_MS, chunkKey, checkpointRecordTypes, decodeChunk, decodeRollupChunk, monthKey, sampleFromRecord, utcDayStart } from './codec.ts';
import { createHistorySchema, readCheckpoint } from './d1.ts';
import { downsample } from './rollup.ts';
import type { RollupBucket } from './rollup.ts';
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

interface CheckpointOpen {
  raw: HistoryPoint[];
  fiveMinute: RollupBucket[];
  hourly: RollupBucket[];
}

const CHECKPOINT_TYPES = checkpointRecordTypes();

async function readOpenCheckpoint(env: HistoryEnv, id: string, now: number): Promise<CheckpointOpen> {
  const empty: CheckpointOpen = { raw: [], fiveMinute: [], hourly: [] };
  const checkpoint = await readCheckpoint(env.DB, id);
  if (!checkpoint) return empty;
  const day = utcDayStart(now);
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  for (const record of decodeChunk('checkpoint', checkpoint.data)) {
    const type = Number(record.type);
    if (type === CHECKPOINT_TYPES.raw) {
      const point = sampleHistoryPoint(sampleFromRecord(record));
      if (point.ts >= hour && point.ts <= now) empty.raw.push(point);
    } else if (type === CHECKPOINT_TYPES.fiveMinute || type === CHECKPOINT_TYPES.hourly) {
      const bucket = record as unknown as RollupBucket;
      if (bucket.ts < day || bucket.ts >= day + DAY_MS) continue;
      if (type === CHECKPOINT_TYPES.fiveMinute) empty.fiveMinute.push(bucket);
      else empty.hourly.push(bucket);
    }
  }
  return empty;
}

function mergePoints(...groups: ReadonlyArray<readonly HistoryPoint[]>): HistoryPoint[] {
  const points = new Map<number, HistoryPoint>();
  for (const group of groups) for (const point of group) points.set(point.ts, point);
  return [...points.values()].sort((a, b) => a.ts - b.ts);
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

async function loadRaw(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], checkpoint: CheckpointOpen, now: number): Promise<HistoryPoint[]> {
  const firstHour = Math.floor(segment.from / HOUR_MS) * HOUR_MS;
  const rows = await env.DB.prepare('SELECT data FROM sample_chunks WHERE server_id = ? AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts')
    .bind(id, firstHour, segment.to).all<{ data: ArrayBuffer }>();
  const stored = rows.results.flatMap((row) => decodeChunk('samples', row.data).map(sampleFromRecord).map(sampleHistoryPoint));
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const live = open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to);
  return mergePoints(stored, checkpoint.raw, live);
}

async function loadFiveMinute(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], checkpoint: CheckpointOpen, now: number): Promise<HistoryPoint[]> {
  const rows = await env.DB.prepare("SELECT data FROM rollup_chunks WHERE server_id = ? AND resolution = '5m' AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts")
    .bind(id, utcDayStart(segment.from), segment.to).all<{ data: ArrayBuffer }>();
  const stored = rows.results.flatMap((row) => decodeRollupChunk(row.data));
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const live = open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to);
  return mergePoints(stored, checkpoint.fiveMinute, downsample(checkpoint.raw, 300_000), downsample(live, 300_000));
}

async function loadHourly(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], checkpoint: CheckpointOpen, now: number): Promise<HistoryPoint[]> {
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
  const live = open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to);
  return mergePoints(points, checkpoint.hourly, downsample(checkpoint.raw, HOUR_MS), downsample(live, HOUR_MS));
}

export async function queryHistory(env: HistoryEnv, query: HistoryQuery): Promise<HistoryResponse> {
  const [raw, fiveMinute, checkpoint] = await Promise.all([
    chunkSpan(env.DB, 'sample_chunks', query.id),
    chunkSpan(env.DB, 'rollup_chunks', query.id, '5m'),
    readOpenCheckpoint(env, query.id, query.now),
  ]);
  const fiveYearsAgo = new Date(query.now);
  fiveYearsAgo.setUTCFullYear(fiveYearsAgo.getUTCFullYear() - 5);
  const openFrom = Math.floor(query.now / HOUR_MS) * HOUR_MS;
  const hasOpen = Boolean(query.open?.length || checkpoint.raw.length || checkpoint.fiveMinute.length || checkpoint.hourly.length);
  const extendFiveMinute = query.hours > 48 && hasOpen;
  const rawSpan = raw ? { ...raw, to: hasOpen ? Math.max(raw.to, query.now) : raw.to } : hasOpen ? { from: openFrom, to: query.now } : undefined;
  const fiveMinuteSpan = fiveMinute ? { ...fiveMinute, to: extendFiveMinute ? Math.max(fiveMinute.to, query.now) : fiveMinute.to } : extendFiveMinute ? { from: utcDayStart(query.now), to: query.now } : undefined;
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
    if (segment.resolution === 'raw') return loadRaw(env, query.id, segment, open, checkpoint, query.now);
    if (segment.resolution === '5m') return loadFiveMinute(env, query.id, segment, open, checkpoint, query.now);
    return loadHourly(env, query.id, segment, open, checkpoint, query.now);
  });
}

export async function ensureHistorySchema(db: D1Database): Promise<void> {
  await createHistorySchema(db);
}
