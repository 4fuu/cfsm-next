import type { HistoryPoint, HistoryResponse, Sample } from '../shared/types.ts';
import { DAY_MS, HOUR_MS, checkpointRecordTypes, decodeChunk, decodeRollupChunk, sampleFromRecord, utcDayStart, utcMonthStart } from './codec.ts';
import type { StoredSample } from './codec.ts';
import { createHistorySchema, readCheckpoint } from './d1.ts';
import { downsample } from './rollup.ts';
import type { RollupBucket } from './rollup.ts';
import { planHistory, queryHistory as queryPlannedHistory } from './tiers.ts';
import type { Span, TierSegment } from './tiers.ts';
import { HistoryWriter as ChunkHistoryWriter, sampleHistoryPoint } from './writer.ts';
import type { TickOptions } from './writer.ts';
import { getHistoryChunk } from './r2.ts';

export interface HistoryEnv {
  DB: D1Database;
  HISTORY_BUCKET?: R2Bucket;
}

export interface HistoryWriter {
  restore(): Promise<void>;
  append(serverId: string, samples: Sample[]): void;
  tick(now: number, options?: TickOptions): Promise<void>;
  openPoints(serverId: string, from: number, to: number): HistoryPoint[];
  latest(serverId: string): StoredSample | null;
  latestStored(serverId: string): Promise<StoredSample | null>;
  hasPendingWork(): boolean;
  retentionDue(now: number): boolean;
  resetRetention(): void;
  forget(serverId: string): void;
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
    async tick(now, options) {
      try {
        await engine.tick(now, options);
      } catch (error) {
        console.error('[history] tick failed', error);
      }
    },
    openPoints(serverId, from, to) {
      return engine.openPointsSync(serverId, from, to);
    },
    latest(serverId) {
      return engine.latestSync(serverId);
    },
    async latestStored(serverId) {
      return engine.latestStored(serverId);
    },
    hasPendingWork() {
      return engine.hasPendingWork();
    },
    retentionDue(now) {
      return engine.retentionDue(now);
    },
    resetRetention() {
      engine.resetRetention();
    },
    forget(serverId) {
      engine.forget(serverId);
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
      if (type === CHECKPOINT_TYPES.fiveMinute) {
        if (bucket.ts >= day && bucket.ts < day + DAY_MS) empty.fiveMinute.push(bucket);
      } else {
        empty.hourly.push(bucket);
      }
    }
  }
  return empty;
}

function mergePoints(...groups: ReadonlyArray<readonly HistoryPoint[]>): HistoryPoint[] {
  const points = new Map<number, HistoryPoint>();
  for (const group of groups) for (const point of group) points.set(point.ts, point);
  return [...points.values()].sort((a, b) => a.ts - b.ts);
}

interface ChunkRow {
  data: ArrayBuffer;
  r2_key: string | null;
}

async function chunkData(env: HistoryEnv, row: ChunkRow): Promise<Uint8Array | ArrayBuffer> {
  if (!row.r2_key) return row.data;
  if (!env.HISTORY_BUCKET) throw new Error('History chunk references R2 but HISTORY_BUCKET is not configured');
  return getHistoryChunk(env.HISTORY_BUCKET, row.r2_key);
}

async function chunkSpan(db: D1Database, table: 'sample_chunks' | 'rollup_chunks', id: string, resolution?: '5m' | '1h'): Promise<Span | undefined> {
  try {
    const where = resolution ? 'server_id = ? AND resolution = ?' : 'server_id = ?';
    const params = resolution ? [id, resolution] : [id];
    const row = await db.prepare(`SELECT MIN(chunk_ts) AS first, MAX(chunk_ts) AS last FROM ${table} WHERE ${where}`).bind(...params).first<{ first: number | null; last: number | null }>();
    if (!row || row.first === null || row.last === null) return undefined;
    const last = Number(row.last);
    const to = table === 'sample_chunks'
      ? last + HOUR_MS
      : resolution === '1h'
        ? Date.UTC(new Date(last).getUTCFullYear(), new Date(last).getUTCMonth() + 1, 1)
        : last + DAY_MS;
    return { from: Number(row.first), to };
  } catch {
    return undefined;
  }
}

async function loadRaw(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], checkpoint: CheckpointOpen, now: number): Promise<HistoryPoint[]> {
  const firstHour = Math.floor(segment.from / HOUR_MS) * HOUR_MS;
  const rows = await env.DB.prepare('SELECT data, r2_key FROM sample_chunks WHERE server_id = ? AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts')
    .bind(id, firstHour, segment.to).all<ChunkRow>();
  const chunks = await Promise.all(rows.results.map((row) => chunkData(env, row)));
  const stored = chunks.flatMap((data) => decodeChunk('samples', data).map(sampleFromRecord).map(sampleHistoryPoint));
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const live = open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to);
  return mergePoints(stored, checkpoint.raw, live);
}

async function loadFiveMinute(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], checkpoint: CheckpointOpen, now: number): Promise<HistoryPoint[]> {
  const rows = await env.DB.prepare("SELECT data, r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = '5m' AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts")
    .bind(id, utcDayStart(segment.from), segment.to).all<ChunkRow>();
  const chunks = await Promise.all(rows.results.map((row) => chunkData(env, row)));
  const stored = chunks.flatMap((data) => decodeRollupChunk(data));
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const live = open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to);
  return mergePoints(stored, checkpoint.fiveMinute, downsample(checkpoint.raw, 300_000), downsample(live, 300_000));
}

async function loadHourly(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[], checkpoint: CheckpointOpen, now: number): Promise<HistoryPoint[]> {
  const rows = await env.DB.prepare("SELECT data, r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = '1h' AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts")
    .bind(id, utcMonthStart(segment.from), utcMonthStart(segment.to)).all<ChunkRow>();
  const chunks = await Promise.all(rows.results.map((row) => chunkData(env, row)));
  const stored = chunks.flatMap((data) => decodeRollupChunk(data));
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const live = open.filter((point) => point.ts >= currentHour && point.ts >= segment.from && point.ts <= segment.to);
  return mergePoints(stored, checkpoint.hourly, downsample(checkpoint.raw, HOUR_MS), downsample(live, HOUR_MS));
}

export async function queryHistory(env: HistoryEnv, query: HistoryQuery): Promise<HistoryResponse> {
  const [raw, fiveMinute, hourly, checkpoint] = await Promise.all([
    chunkSpan(env.DB, 'sample_chunks', query.id),
    chunkSpan(env.DB, 'rollup_chunks', query.id, '5m'),
    chunkSpan(env.DB, 'rollup_chunks', query.id, '1h'),
    readOpenCheckpoint(env, query.id, query.now),
  ]);
  const openFrom = Math.floor(query.now / HOUR_MS) * HOUR_MS;
  const hasOpen = Boolean(query.open?.length || checkpoint.raw.length || checkpoint.fiveMinute.length || checkpoint.hourly.length);
  const extendFiveMinute = query.hours > 48 && hasOpen;
  const extendHourly = query.hours > 8_760 && hasOpen;
  const rawSpan = raw ? { ...raw, to: hasOpen ? Math.max(raw.to, query.now) : raw.to } : hasOpen ? { from: openFrom, to: query.now } : undefined;
  const fiveMinuteSpan = fiveMinute ? { ...fiveMinute, to: extendFiveMinute ? Math.max(fiveMinute.to, query.now) : fiveMinute.to } : extendFiveMinute ? { from: utcDayStart(query.now), to: query.now } : undefined;
  const hourlySpan = hourly ? { ...hourly, to: extendHourly ? Math.max(hourly.to, query.now) : hourly.to } : extendHourly ? { from: utcMonthStart(query.now), to: query.now } : undefined;
  const plan = planHistory({
    id: query.id,
    hours: query.hours,
    now: query.now,
    availability: {
      raw: rawSpan ? [rawSpan] : [],
      '5m': fiveMinuteSpan ? [fiveMinuteSpan] : [],
      '1h': hourlySpan ? [hourlySpan] : [],
    },
  });
  const open = query.open ?? [];
  return queryPlannedHistory(plan, (segment) => {
    if (segment.resolution === 'raw') return loadRaw(env, query.id, segment, open, checkpoint, query.now);
    if (segment.resolution === '5m') return loadFiveMinute(env, query.id, segment, open, checkpoint, query.now);
    return loadHourly(env, query.id, segment, open, checkpoint, query.now);
  });
}

const schemaPromises = new WeakMap<D1Database, Promise<void>>();

export function ensureHistorySchemaOnce(db: D1Database): Promise<void> {
  let pending = schemaPromises.get(db);
  if (!pending) {
    pending = createHistorySchema(db).catch((error) => {
      schemaPromises.delete(db);
      throw error;
    });
    schemaPromises.set(db, pending);
  }
  return pending;
}

export async function ensureHistorySchema(db: D1Database): Promise<void> {
  await ensureHistorySchemaOnce(db);
}
