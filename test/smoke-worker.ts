import type { HistoryPoint, Metrics, Sample } from '../src/shared/types.ts';
import { HISTORY_RANGES } from '../src/shared/types.ts';
import {
  DAY_MS,
  HOUR_MS,
  chunkKey,
  createHistorySchema,
  createRollupReducer,
  decodeChunk,
  encodeChunk,
  historyPointFromRollupRow,
  historyPointFromSampleRow,
  planHistory,
  queryHistory,
  rollupRowFromBucket,
  sampleInsertStatements,
  sampleRowFromSample,
  rollupUpsertStatements,
  utcDayStart,
} from '../src/storage/index.ts';
import type { RollupRow, SampleRow, SqlStatement, TierSegment } from '../src/storage/index.ts';

const SMOKE_NOW = Date.UTC(2026, 11, 6, 12);
const SMOKE_SERVER = 'smoke-server';
const YEAR_MS = 365 * DAY_MS;
const chunkCache = new Map<string, HistoryPoint[]>();

export interface SmokeEnv {
  DB: D1Database;
  HISTORY: R2Bucket;
}

function fiveYearsAgo(now: number): number {
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() - 5);
  return utcDayStart(date.getTime());
}

function sampleAt(ts: number): Sample {
  const minute = Math.floor((ts - (SMOKE_NOW - YEAR_MS)) / 60_000);
  const wave = Math.sin(minute / 90);
  const metrics: Metrics = {
    cpu: 12 + 6 * wave + (minute % 17) / 10,
    load_avg: `${(0.4 + wave * 0.2).toFixed(2)} 0.35 0.30`,
    net_in_speed: Math.round(20_000 + 12_000 * wave + (minute % 23) * 100),
    net_out_speed: Math.round(12_000 + 6_000 * wave + (minute % 19) * 100),
    net_rx: 1_000_000_000 + minute * 20_000,
    net_tx: 2_000_000_000 + minute * 12_000,
    ram_used: Math.round(420 + 60 * wave + (minute % 11)),
    swap_used: 63,
    disk_used: 5_905 + (minute % 7),
    disk: { read_bps: 1_000, write_bps: 8_000, read_iops: 0.4, write_iops: 1.5, await_ms: 0.5, util: 2 },
    processes: 115 + (minute % 8),
    tcp_conn: 15 + (minute % 5),
    udp_conn: 6,
    boot_time: 1_700_000_000_000,
    ping_ct: Math.round(150 + wave * 8 + (minute % 7)),
    ping_cu: Math.round(170 + wave * 6 + (minute % 5)),
    ping_cm: Math.round(190 + wave * 10 + (minute % 9)),
    ping_bd: null,
    loss_ct: 0,
    loss_cu: 0,
    loss_cm: minute % 120 === 0 ? 100 : 0,
    loss_bd: null,
  };
  return { ts, metrics };
}

async function executeStatements(db: D1Database, statements: SqlStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += 50) {
    await db.batch(statements.slice(offset, offset + 50).map((statement) => db.prepare(statement.sql).bind(...statement.params)));
  }
}

async function seed(env: SmokeEnv): Promise<Record<string, number>> {
  await createHistorySchema(env.DB);
  const start = SMOKE_NOW - YEAR_MS;
  const rawCutoff = SMOKE_NOW - 48 * HOUR_MS;
  const minuteCutoff = SMOKE_NOW - 30 * DAY_MS;
  const minuteReducer = createRollupReducer(['1m']);
  const fiveMinuteReducer = createRollupReducer(['5m']);
  const hourReducer = createRollupReducer(['1h']);
  const rawRows: SampleRow[] = [];
  const minuteRows: RollupRow[] = [];
  const fiveMinuteRows: RollupRow[] = [];
  const chunks = new Map<number, HistoryPoint[]>();

  for (let ts = start; ts < SMOKE_NOW; ts += 60_000) {
    const sample = sampleAt(ts);
    if (ts >= rawCutoff) rawRows.push(sampleRowFromSample(SMOKE_SERVER, sample));
    for (const bucket of minuteReducer.push(sample)) {
      if (bucket.ts >= minuteCutoff) minuteRows.push(rollupRowFromBucket(SMOKE_SERVER, '1m', bucket));
    }
    for (const bucket of fiveMinuteReducer.push(sample)) fiveMinuteRows.push(rollupRowFromBucket(SMOKE_SERVER, '5m', bucket));
    for (const bucket of hourReducer.push(sample)) {
      const day = utcDayStart(bucket.ts);
      const points = chunks.get(day) ?? [];
      points.push(bucket);
      chunks.set(day, points);
    }
  }
  for (const bucket of minuteReducer.end()) {
    if (bucket.ts >= minuteCutoff) minuteRows.push(rollupRowFromBucket(SMOKE_SERVER, '1m', bucket));
  }
  for (const bucket of fiveMinuteReducer.end()) fiveMinuteRows.push(rollupRowFromBucket(SMOKE_SERVER, '5m', bucket));
  for (const bucket of hourReducer.end()) {
    const day = utcDayStart(bucket.ts);
    const points = chunks.get(day) ?? [];
    points.push(bucket);
    chunks.set(day, points);
  }

  for (let ts = fiveYearsAgo(SMOKE_NOW); ts < start; ts += HOUR_MS) {
    const hour = Math.floor(ts / HOUR_MS);
    const point: HistoryPoint = {
      ts,
      n: 60,
      cpu: 10 + (hour % 20),
      cpu_max: 20 + (hour % 30),
      load_avg: '0.10 0.20 0.30',
      net_in_speed: 20_000 + (hour % 1_000),
      net_in_speed_max: 40_000 + (hour % 2_000),
      net_out_speed: 10_000 + (hour % 500),
      net_out_speed_max: 20_000 + (hour % 1_000),
      net_rx_delta: 1_200_000,
      net_tx_delta: 720_000,
      ping_ct: 150 + (hour % 20),
      ping_ct_max: 180 + (hour % 20),
      loss_ct: 0,
    };
    const day = utcDayStart(ts);
    const points = chunks.get(day) ?? [];
    points.push(point);
    chunks.set(day, points);
  }

  await executeStatements(env.DB, sampleInsertStatements(rawRows));
  await executeStatements(env.DB, rollupUpsertStatements(minuteRows));
  await executeStatements(env.DB, rollupUpsertStatements(fiveMinuteRows));
  for (const [day, points] of chunks) {
    const key = chunkKey(SMOKE_SERVER, day);
    const bytes = encodeChunk(points.sort((a, b) => a.ts - b.ts));
    await env.HISTORY.put(key, bytes);
  }
  return { rawRows: rawRows.length, minuteRows: minuteRows.length, fiveMinuteRows: fiveMinuteRows.length, r2Objects: chunks.size };
}

async function loadSegment(env: SmokeEnv, segment: TierSegment): Promise<HistoryPoint[]> {
  if (segment.resolution === 'raw') {
    const result = await env.DB.prepare('SELECT * FROM samples WHERE server_id = ? AND ts >= ? AND ts <= ? ORDER BY ts')
      .bind(SMOKE_SERVER, segment.from, segment.to).all<SampleRow>();
    return result.results.map(historyPointFromSampleRow);
  }
  if (segment.resolution === '1m' || segment.resolution === '5m') {
    const result = await env.DB.prepare('SELECT * FROM rollups WHERE server_id = ? AND resolution = ? AND bucket_ts >= ? AND bucket_ts <= ? ORDER BY bucket_ts')
      .bind(SMOKE_SERVER, segment.resolution, segment.from, segment.to).all<RollupRow>();
    return result.results.map(historyPointFromRollupRow);
  }
  const points: HistoryPoint[] = [];
  for (let day = utcDayStart(segment.from); day <= segment.to; day += DAY_MS) {
    const key = chunkKey(SMOKE_SERVER, day);
    let cached = chunkCache.get(key);
    if (!cached) {
      const object = await env.HISTORY.get(key);
      if (!object) continue;
      cached = decodeChunk(await object.arrayBuffer());
      chunkCache.set(key, cached);
    }
    points.push(...cached);
  }
  return points;
}

export default {
  async fetch(request: Request, env: SmokeEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return Response.json({ ok: true });
    if (url.pathname === '/smoke/schema' && request.method === 'POST') {
      await createHistorySchema(env.DB);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/smoke/seed' && request.method === 'POST') {
      const counts = await seed(env);
      return Response.json({ ok: true, now: SMOKE_NOW, ...counts });
    }
    if (url.pathname === '/smoke/history') {
      const hours = Number(url.searchParams.get('hours') ?? HISTORY_RANGES[0]!.hours);
      const plan = planHistory({
        id: SMOKE_SERVER,
        hours,
        now: SMOKE_NOW,
        availability: {
          raw: [{ from: SMOKE_NOW - 48 * HOUR_MS, to: SMOKE_NOW }],
          '1m': [{ from: SMOKE_NOW - 30 * DAY_MS, to: SMOKE_NOW }],
          '5m': [{ from: SMOKE_NOW - YEAR_MS, to: SMOKE_NOW }],
          '1h': [{ from: fiveYearsAgo(SMOKE_NOW), to: SMOKE_NOW }],
        },
      });
      const response = await queryHistory(plan, (segment) => loadSegment(env, segment));
      return Response.json({ ...response, segments: plan.segments.map(({ resolution, from, to }) => ({ resolution, from, to })) });
    }
    return new Response('Not found', { status: 404 });
  },
};
