import type { HistoryPoint, Sample } from '../src/shared/types.ts';
import { HISTORY_RANGES } from '../src/shared/types.ts';
import {
  DAY_MS,
  HOUR_MS,
  chunkKey,
  createHistorySchema,
  createRollupReducer,
  downsample,
  encodeChunk,
  encodeRollupChunk,
  monthKey,
  sampleRecord,
  utcDayStart,
  writeRollupChunks,
  writeSampleChunks,
} from '../src/storage/index.ts';
import { createHistoryWriter, queryHistory } from '../src/storage/api.ts';
import type { HistoryEnv, HistoryWriter } from '../src/storage/api.ts';
import type { RollupChunkRow, SampleChunkRow } from '../src/storage/index.ts';

const SMOKE_NOW = Date.UTC(2026, 11, 6, 12, 30);
const SMOKE_SERVER = 'smoke-server';
const YEAR_MS = 365 * DAY_MS;
let writer: HistoryWriter | null = null;

function fiveYearsAgo(now: number): number {
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() - 5);
  return utcDayStart(date.getTime());
}

function getWriter(env: HistoryEnv): HistoryWriter {
  if (!writer) writer = createHistoryWriter(env);
  return writer;
}

function sampleAt(ts: number): Sample {
  const minute = Math.floor((ts - (SMOKE_NOW - YEAR_MS)) / 60_000);
  const wave = Math.sin(minute / 90);
  return {
    ts,
    metrics: {
      cpu: 12 + 6 * wave + (minute % 17) / 10,
      load_avg: `${(0.4 + wave * 0.2).toFixed(2)} 0.35 0.30`,
      net_in_speed: Math.round(20_000 + 12_000 * wave),
      net_out_speed: Math.round(12_000 + 6_000 * wave),
      net_rx: 1_000_000_000 + minute * 20_000,
      net_tx: 2_000_000_000 + minute * 12_000,
      ram_used: Math.round(420 + 60 * wave),
      swap_used: 63,
      disk_used: 5_905 + (minute % 7),
      disk: { read_bps: 1_000, write_bps: 8_000, read_iops: 0.4, write_iops: 1.5, await_ms: 0.5, util: 2 },
      processes: 115 + (minute % 8),
      tcp_conn: 15 + (minute % 5),
      udp_conn: 6,
      boot_time: 1_700_000_000_000,
      ping_ct: Math.round(150 + wave * 8),
      ping_cu: Math.round(170 + wave * 6),
      ping_cm: Math.round(190 + wave * 10),
      ping_bd: null,
      loss_ct: 0,
      loss_cu: 0,
      loss_cm: minute % 120 === 0 ? 100 : 0,
      loss_bd: null,
    },
  };
}

async function seed(env: HistoryEnv): Promise<Record<string, number>> {
  await createHistorySchema(env.DB);
  let cursor: string | undefined;
  do {
    const existing = await env.HISTORY.list({ prefix: 'hist/', cursor });
    for (const object of existing.objects) await env.HISTORY.delete(object.key);
    cursor = existing.truncated ? existing.cursor : undefined;
  } while (cursor);
  const start = SMOKE_NOW - YEAR_MS;
  const currentDay = utcDayStart(SMOKE_NOW);
  const currentHour = Math.floor(SMOKE_NOW / HOUR_MS) * HOUR_MS;
  const reducer = createRollupReducer(['1m']);
  const minuteBuckets: Array<{ ts: number; n: number }> = [];
  const rawHours = new Map<number, Sample[]>();
  const fiveMinuteDays = new Map<number, HistoryPoint[]>();
  const dailyHours = new Map<number, HistoryPoint[]>();

  const addMinute = (bucket: (typeof minuteBuckets)[number]) => {
    minuteBuckets.push(bucket);
    if (minuteBuckets.length >= 5 && minuteBuckets[0]!.ts % 300_000 === 0) {
      const five = downsample(minuteBuckets.splice(0, 5), 300_000)[0]!;
      const day = utcDayStart(five.ts);
      const buckets = fiveMinuteDays.get(day) ?? [];
      buckets.push(five);
      fiveMinuteDays.set(day, buckets);
    }
  };

  for (let ts = start; ts < SMOKE_NOW; ts += 60_000) {
    const sample = sampleAt(ts);
    if (ts >= currentDay) getWriter(env).append(SMOKE_SERVER, [sample]);
    if (ts >= currentHour) continue;
    if (ts >= SMOKE_NOW - 48 * HOUR_MS) {
      const hour = Math.floor(ts / HOUR_MS) * HOUR_MS;
      const samples = rawHours.get(hour) ?? [];
      samples.push(sample);
      rawHours.set(hour, samples);
    }
    for (const bucket of reducer.push(sample)) addMinute(bucket);
  }
  for (const bucket of reducer.closeCurrent()) addMinute(bucket);
  if (minuteBuckets.length) {
    const five = downsample(minuteBuckets, 300_000)[0]!;
    const day = utcDayStart(five.ts);
    const buckets = fiveMinuteDays.get(day) ?? [];
    buckets.push(five);
    fiveMinuteDays.set(day, buckets);
  }
  for (const [day, buckets] of fiveMinuteDays) {
    if (day >= currentDay || buckets.length === 0) continue;
    for (let index = 0; index < buckets.length; index += 12) {
      const hour = downsample(buckets.slice(index, index + 12), HOUR_MS)[0];
      if (!hour) continue;
      const hours = dailyHours.get(day) ?? [];
      hours.push(hour);
      dailyHours.set(day, hours);
    }
  }

  for (let ts = fiveYearsAgo(SMOKE_NOW); ts < start; ts += HOUR_MS) {
    const hour = Math.floor(ts / HOUR_MS);
    const point: HistoryPoint = { ts, n: 60, cpu: 10 + (hour % 20), cpu_max: 20 + (hour % 30), load_avg: '0.10 0.20 0.30', net_in_speed: 20_000 + (hour % 1_000), net_in_speed_max: 40_000 + (hour % 2_000), net_rx_delta: 1_200_000, net_tx_delta: 720_000, ping_ct: 150 + (hour % 20), ping_ct_max: 180 + (hour % 20), loss_ct: 0 };
    const day = utcDayStart(ts);
    const hours = dailyHours.get(day) ?? [];
    hours.push(point);
    dailyHours.set(day, hours);
  }

  const sampleRows: SampleChunkRow[] = [...rawHours].map(([chunkTs, samples]) => ({ server_id: SMOKE_SERVER, chunk_ts: chunkTs, n: samples.length, data: encodeChunk('samples', samples.map(sampleRecord)) }));
  const rollupRows: RollupChunkRow[] = [...fiveMinuteDays].filter(([day, buckets]) => day < currentDay && buckets.length).map(([chunkTs, buckets]) => ({ server_id: SMOKE_SERVER, resolution: '5m', chunk_ts: chunkTs, n: buckets.length, data: encodeRollupChunk(buckets) }));
  await writeSampleChunks(env.DB, sampleRows);
  await writeRollupChunks(env.DB, rollupRows);

  const monthly = new Map<number, HistoryPoint[]>();
  for (const [day, hours] of dailyHours) {
    if (day >= currentDay) continue;
    await env.HISTORY.put(chunkKey(SMOKE_SERVER, day), encodeRollupChunk(hours.sort((a, b) => a.ts - b.ts)));
    const month = Date.UTC(new Date(day).getUTCFullYear(), new Date(day).getUTCMonth(), 1);
    const points = monthly.get(month) ?? [];
    points.push(...hours);
    monthly.set(month, points);
  }
  for (const [month, points] of monthly) {
    if (month >= Date.UTC(new Date(SMOKE_NOW).getUTCFullYear(), new Date(SMOKE_NOW).getUTCMonth(), 1)) continue;
    await env.HISTORY.put(monthKey(SMOKE_SERVER, month), encodeRollupChunk(points.sort((a, b) => a.ts - b.ts)));
  }
  await getWriter(env).tick(SMOKE_NOW);
  return { sampleChunks: sampleRows.length, rollupChunks: rollupRows.length, dailyObjects: dailyHours.size, monthlyObjects: monthly.size };
}

export default {
  async fetch(request: Request, env: HistoryEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return Response.json({ ok: true });
    if (url.pathname === '/smoke/schema' && request.method === 'POST') {
      await createHistorySchema(env.DB);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/smoke/seed' && request.method === 'POST') return Response.json({ ok: true, now: SMOKE_NOW, ...await seed(env) });
    if (url.pathname === '/smoke/history') {
      const hours = Number(url.searchParams.get('hours') ?? HISTORY_RANGES[0]!.hours);
      const currentHour = Math.floor(SMOKE_NOW / HOUR_MS) * HOUR_MS;
      const open = url.searchParams.get('open') === '0' ? undefined : getWriter(env).openPoints(SMOKE_SERVER, currentHour, SMOKE_NOW);
      const response = await queryHistory(env, { id: SMOKE_SERVER, hours, now: SMOKE_NOW, open });
      return Response.json(response);
    }
    return new Response('Not found', { status: 404 });
  },
};
