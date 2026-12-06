import type { HistoryPoint, Sample } from '../src/shared/types.ts';
import { HISTORY_RANGES } from '../src/shared/types.ts';
import {
  DAY_MS,
  HOUR_MS,
  HistoryWriter,
  chunkKey,
  createHistorySchema,
  createRollupReducer,
  decodeChunk,
  decodeRollupChunk,
  downsample,
  encodeChunk,
  encodeRollupChunk,
  monthKey,
  planHistory,
  queryHistory,
  sampleFromRecord,
  sampleRecord,
  utcDayStart,
  writeRollupChunks,
  writeSampleChunks,
} from '../src/storage/index.ts';
import type { HistoryWriterEnv, RollupChunkRow, SampleChunkRow, TierSegment } from '../src/storage/index.ts';

const SMOKE_NOW = Date.UTC(2026, 11, 6, 12, 30);
const SMOKE_SERVER = 'smoke-server';
const YEAR_MS = 365 * DAY_MS;
let writer: HistoryWriter | null = null;

function fiveYearsAgo(now: number): number {
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() - 5);
  return utcDayStart(date.getTime());
}

function getWriter(env: HistoryWriterEnv): HistoryWriter {
  if (!writer) {
    writer = new HistoryWriter(env);
    writer.trackServers([SMOKE_SERVER]);
  }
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

function samplePoint(sample: Sample): HistoryPoint {
  const record = sampleRecord(sample);
  const point: HistoryPoint = { ts: sample.ts, n: 1 };
  for (const key of ['cpu', 'ram_used', 'swap_used', 'disk_used', 'net_in_speed', 'net_out_speed', 'net_rx', 'net_tx', 'disk_read_bps', 'disk_write_bps', 'disk_read_iops', 'disk_write_iops', 'disk_await_ms', 'disk_util', 'processes', 'tcp_conn', 'udp_conn'] as const) {
    const value = record[key];
    if (typeof value === 'number') point[key] = value;
  }
  if (typeof record.load_avg === 'string') point.load_avg = record.load_avg;
  for (const key of ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'] as const) {
    const ping = record[`ping_${key}`];
    const loss = record[`loss_${key}`];
    if (ping === null || (typeof ping === 'number' && ping >= 0)) point[`ping_${key}`] = ping;
    if (loss === null || (typeof loss === 'number' && loss >= 0)) point[`loss_${key}`] = loss;
  }
  return point;
}

async function seed(env: HistoryWriterEnv): Promise<Record<string, number>> {
  await createHistorySchema(env.DB);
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
    if (ts >= currentHour) {
      await getWriter(env).append(SMOKE_SERVER, [sample]);
      continue;
    }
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
  return { sampleChunks: sampleRows.length, rollupChunks: rollupRows.length, dailyObjects: dailyHours.size, monthlyObjects: monthly.size };
}

async function loadSegment(env: HistoryWriterEnv, segment: TierSegment): Promise<HistoryPoint[]> {
  if (segment.resolution === 'raw') {
    const firstHour = Math.floor(segment.from / HOUR_MS) * HOUR_MS;
    const rows = await env.DB.prepare('SELECT data FROM sample_chunks WHERE server_id = ? AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts').bind(SMOKE_SERVER, firstHour, segment.to).all<{ data: ArrayBuffer }>();
    const points = rows.results.flatMap((row) => decodeChunk('samples', row.data).map(sampleFromRecord).map(samplePoint));
    const openHour = Math.floor(SMOKE_NOW / HOUR_MS) * HOUR_MS;
    if (segment.to >= openHour) points.push(...await getWriter(env).readOpen(SMOKE_SERVER, Math.max(segment.from, openHour), Math.min(segment.to, SMOKE_NOW), 'raw'));
    return points;
  }
  if (segment.resolution === '5m') {
    const firstDay = utcDayStart(segment.from);
    const rows = await env.DB.prepare("SELECT data FROM rollup_chunks WHERE server_id = ? AND resolution = '5m' AND chunk_ts >= ? AND chunk_ts <= ? ORDER BY chunk_ts").bind(SMOKE_SERVER, firstDay, segment.to).all<{ data: ArrayBuffer }>();
    return rows.results.flatMap((row) => decodeRollupChunk(row.data));
  }
  const points: HistoryPoint[] = [];
  const firstMonth = Date.UTC(new Date(segment.from).getUTCFullYear(), new Date(segment.from).getUTCMonth(), 1);
  const lastMonth = Date.UTC(new Date(segment.to).getUTCFullYear(), new Date(segment.to).getUTCMonth(), 1);
  for (let month = firstMonth; month <= lastMonth; month += 28 * DAY_MS) {
    const date = new Date(month);
    const normalized = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const object = await env.HISTORY.get(monthKey(SMOKE_SERVER, normalized));
    if (object) {
      points.push(...decodeRollupChunk(await object.arrayBuffer()));
      continue;
    }
    for (let day = normalized; day < Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1); day += DAY_MS) {
      const daily = await env.HISTORY.get(chunkKey(SMOKE_SERVER, day));
      if (daily) points.push(...decodeRollupChunk(await daily.arrayBuffer()));
    }
  }
  return points;
}

export default {
  async fetch(request: Request, env: HistoryWriterEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return Response.json({ ok: true });
    if (url.pathname === '/smoke/schema' && request.method === 'POST') {
      await createHistorySchema(env.DB);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/smoke/seed' && request.method === 'POST') return Response.json({ ok: true, now: SMOKE_NOW, ...await seed(env) });
    if (url.pathname === '/smoke/history') {
      const hours = Number(url.searchParams.get('hours') ?? HISTORY_RANGES[0]!.hours);
      const plan = planHistory({
        id: SMOKE_SERVER,
        hours,
        now: SMOKE_NOW,
        availability: {
          raw: [{ from: SMOKE_NOW - 48 * HOUR_MS, to: SMOKE_NOW }],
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
