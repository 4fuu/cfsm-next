import type { HistoryPoint, HistoryResponse, Sample } from '../shared/types.ts';
import { DAY_MS, HOUR_MS, decodeChunk, decodeRollupChunk, sampleFromRecord, utcDayStart, utcMonthStart } from './codec.ts';
import type { StoredSample } from './codec.ts';
import { downsample } from './rollup.ts';
import type { RollupBucket } from './rollup.ts';
import { planHistory, queryHistory as queryPlannedHistory } from './tiers.ts';
import type { Span, TierSegment } from './tiers.ts';
import { HistoryWriter as ChunkHistoryWriter, sampleHistoryPoint } from './writer.ts';
import type { HistoryEnv, HistoryWriterEnv, TickOptions, TickReport } from './writer.ts';
import { createHistorySchema } from './d1.ts';
import { MissingHistoryChunk, getHistoryChunk } from './r2.ts';

export type { HistoryEnv, HistoryWriterEnv } from './writer.ts';
export type { OpenStore } from './open.ts';

export interface HistoryWriter {
  restore(): Promise<void>;
  append(serverId: string, samples: Sample[]): void;
  tick(now: number, options?: TickOptions): Promise<TickReport>;
  flushPending(): void;
  nextFlushAt(now: number): number | null;
  openPoints(serverId: string, from: number, to: number): HistoryPoint[];
  openMinutes(serverId: string, from: number, to: number): RollupBucket[];
  latest(serverId: string): StoredSample | null;
  latestStored(serverId: string): Promise<StoredSample | null>;
  hasPendingWork(): boolean;
  hasQueuedRepair(): boolean;
  repairDue(now: number): boolean;
  forget(serverId: string): void;
}

export function createHistoryWriter(env: HistoryWriterEnv): HistoryWriter {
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
        return await engine.tick(now, options);
      } catch (error) {
        console.error('[history] tick failed', error);
        return { sampleChunks: 0, rollupChunks: 0, repairedDays: 0, evictedChunks: 0, evictedBytes: 0 };
      }
    },
    flushPending() {
      engine.flushPending();
    },
    nextFlushAt(now) {
      return engine.nextFlushAt(now);
    },
    openPoints(serverId, from, to) {
      return engine.openPointsSync(serverId, from, to);
    },
    openMinutes(serverId, from, to) {
      return engine.openMinutesSync(serverId, from, to);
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
    hasQueuedRepair() {
      return engine.hasQueuedRepair();
    },
    repairDue(now) {
      return engine.repairDue(now);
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
  /** Raw samples the Hub still holds for hours that have not closed. */
  open?: HistoryPoint[];
  /** One-minute buckets the Hub still holds for days that have not closed. */
  openMinutes?: RollupBucket[];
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

function mergePoints(...groups: ReadonlyArray<readonly HistoryPoint[]>): HistoryPoint[] {
  const points = new Map<number, HistoryPoint>();
  for (const group of groups) for (const point of group) points.set(point.ts, point);
  return [...points.values()].sort((a, b) => a.ts - b.ts);
}

/**
 * The stored chunks of a set of index rows. A chunk whose object is gone is
 * left out, and the span it covered reads as a gap, rather than failing every
 * query that touches it.
 */
async function storedChunks(env: HistoryEnv, rows: readonly ChunkRow[]): Promise<Array<Uint8Array | ArrayBuffer>> {
  const chunks = await Promise.all(rows.map(async (row) => {
    try {
      return await chunkData(env, row);
    } catch (error) {
      if (!(error instanceof MissingHistoryChunk)) throw error;
      console.error('[history] chunk missing from R2, skipped', row.r2_key);
      return null;
    }
  }));
  return chunks.filter((chunk): chunk is Uint8Array | ArrayBuffer => chunk !== null);
}

function inSegment(segment: Span, ts: number): boolean {
  return ts >= segment.from && ts <= segment.to;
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

async function loadRaw(env: HistoryEnv, id: string, segment: TierSegment, open: HistoryPoint[]): Promise<HistoryPoint[]> {
  const firstHour = Math.floor(segment.from / HOUR_MS) * HOUR_MS;
  const rows = await env.DB.prepare('SELECT data, r2_key FROM sample_chunks WHERE server_id = ? AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts')
    .bind(id, firstHour, segment.to).all<ChunkRow>();
  const stored = (await storedChunks(env, rows.results))
    .flatMap((data) => decodeChunk('samples', data).map(sampleFromRecord).map(sampleHistoryPoint));
  return mergePoints(stored, open.filter((point) => inSegment(segment, point.ts)));
}

async function loadFiveMinute(env: HistoryEnv, id: string, segment: TierSegment, openMinutes: RollupBucket[]): Promise<HistoryPoint[]> {
  const rows = await env.DB.prepare("SELECT data, r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = '5m' AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts")
    .bind(id, utcDayStart(segment.from), segment.to).all<ChunkRow>();
  const stored = (await storedChunks(env, rows.results)).flatMap((data) => decodeRollupChunk(data));
  return mergePoints(stored, downsample(openMinutes.filter((bucket) => inSegment(segment, bucket.ts)), 300_000));
}

async function loadHourly(env: HistoryEnv, id: string, segment: TierSegment, openMinutes: RollupBucket[]): Promise<HistoryPoint[]> {
  const rows = (await env.DB.prepare("SELECT chunk_ts, data, r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = '1h' AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts")
    .bind(id, utcMonthStart(segment.from), utcMonthStart(segment.to)).all<ChunkRow & { chunk_ts: number }>()).results;
  const stored = (await storedChunks(env, rows)).flatMap((data) => decodeRollupChunk(data));
  // A month without its hourly chunk, the open month above all, is summed up from its five-minute days.
  const closed = new Set(rows.map((row) => utcMonthStart(Number(row.chunk_ts))));
  const missing: number[] = [];
  for (let month = utcMonthStart(segment.from); month <= utcMonthStart(segment.to); month = Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1)) {
    if (!closed.has(month)) missing.push(month);
  }
  let five: RollupBucket[] = [];
  if (missing.length > 0) {
    const days = await env.DB.prepare("SELECT data, r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = '5m' AND chunk_ts >= ? AND chunk_ts < ? ORDER BY chunk_ts")
      .bind(id, utcDayStart(Math.max(segment.from, missing[0]!)), segment.to).all<ChunkRow>();
    five = (await storedChunks(env, days.results)).flatMap((data) => decodeRollupChunk(data));
  }
  return mergePoints(stored, downsample([...five, ...openMinutes.filter((bucket) => inSegment(segment, bucket.ts))], HOUR_MS));
}

export async function queryHistory(env: HistoryEnv, query: HistoryQuery): Promise<HistoryResponse> {
  const [raw, fiveMinute, hourly] = await Promise.all([
    chunkSpan(env.DB, 'sample_chunks', query.id),
    chunkSpan(env.DB, 'rollup_chunks', query.id, '5m'),
    chunkSpan(env.DB, 'rollup_chunks', query.id, '1h'),
  ]);
  const open = query.open ?? [];
  const minutes = query.openMinutes ?? [];
  const rawSpans: Span[] = [];
  if (raw) rawSpans.push(raw);
  if (open.length > 0) rawSpans.push({ from: Math.floor(Math.min(...open.map((point) => point.ts)) / HOUR_MS) * HOUR_MS, to: query.now });
  const fiveSpans: Span[] = [];
  if (fiveMinute) fiveSpans.push(fiveMinute);
  // Inside two days the raw tier answers; the minutes the Hub still holds stand in for five-minute chunks beyond it.
  if (query.hours > 48 && minutes.length > 0) fiveSpans.push({ from: utcDayStart(Math.min(...minutes.map((bucket) => bucket.ts))), to: query.now });
  // A day or month without its hourly chunk is summed up from its five-minute chunks, so
  // hourly data exists exactly where five-minute data does.
  const hourlySpans: Span[] = hourly ? [hourly, ...fiveSpans] : [...fiveSpans];
  const plan = planHistory({
    id: query.id,
    hours: query.hours,
    now: query.now,
    availability: { raw: rawSpans, '5m': fiveSpans, '1h': hourlySpans },
  });
  return queryPlannedHistory(plan, (segment) => {
    if (segment.resolution === 'raw') return loadRaw(env, query.id, segment, open);
    if (segment.resolution === '5m') return loadFiveMinute(env, query.id, segment, minutes);
    return loadHourly(env, query.id, segment, minutes);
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
