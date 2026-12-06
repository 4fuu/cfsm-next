import type { HistoryPoint, HistoryResolution, Sample } from '../shared/types.ts';
import { PROBE_KEYS } from '../shared/types.ts';
import {
  DAY_MS,
  HOUR_MS,
  checkpointRecordTypes,
  chunkKey,
  decodeChunk,
  encodeChunk,
  encodeRollupChunk,
  monthKey,
  sampleFromRecord,
  sampleRecord,
  utcDayStart,
} from './codec.ts';
import type { ChunkRecord } from './codec.ts';
import {
  checkpointStatements,
  historyStateStatements,
  readCheckpoint,
  readHistoryState,
  rollupChunkStatements,
  sampleChunkStatements,
} from './d1.ts';
import type { CheckpointRow, HistoryStateRow, RollupChunkRow, SampleChunkRow, SqlStatement } from './d1.ts';
import { createRollupReducer, downsample } from './rollup.ts';
import type { BucketStateSnapshot, NumericHistoryKey, ReducerSnapshot, RollupBucket, RollupReducer } from './rollup.ts';
import { planRetention } from './retention.ts';

const TYPES = checkpointRecordTypes();
const CHECKPOINT_INTERVAL_MS = 10 * 60_000;

interface ServerState {
  latest: Sample | null;
  rawHours: Map<number, Sample[]>;
  minuteReducer: RollupReducer;
  minuteBuckets: RollupBucket[];
  fiveMinuteDays: Map<number, RollupBucket[]>;
  hourlyDays: Map<number, RollupBucket[]>;
  lastCheckpointTs: number;
  r2WrittenThrough: number;
  r2ConfirmedThrough: number;
}

export interface HistoryWriterEnv {
  DB: D1Database;
  HISTORY: R2Bucket;
}

export interface TickReport {
  checkpoints: number;
  sampleChunks: number;
  rollupChunks: number;
  r2Writes: number;
  retained: number;
}

function emptyState(): ServerState {
  return {
    latest: null,
    rawHours: new Map(),
    minuteReducer: createRollupReducer(['1m']),
    minuteBuckets: [],
    fiveMinuteDays: new Map(),
    hourlyDays: new Map(),
    lastCheckpointTs: 0,
    r2WrittenThrough: 0,
    r2ConfirmedThrough: 0,
  };
}

function encodeCheckpoint(state: ServerState): Uint8Array {
  const records: ChunkRecord[] = [];
  if (state.latest) records.push({ type: TYPES.latest, ...sampleRecord(state.latest) });
  for (const samples of state.rawHours.values()) {
    for (const sample of samples) records.push({ type: TYPES.raw, ...sampleRecord(sample) });
  }
  const snapshot = state.minuteReducer.snapshot();
  if (snapshot.current) records.push(...stateRecords(snapshot));
  if (snapshot.previous) {
    records.push({
      type: TYPES.previous,
      ts: state.latest?.ts ?? 0,
      net_rx: snapshot.previous.rx,
      net_tx: snapshot.previous.tx,
      boot_time: snapshot.previous.boot,
    });
  }
  for (const buckets of state.fiveMinuteDays.values()) {
    for (const bucket of buckets) records.push({ type: TYPES.fiveMinute, ...bucket });
  }
  for (const buckets of state.hourlyDays.values()) {
    for (const bucket of buckets) records.push({ type: TYPES.hourly, ...bucket });
  }
  return encodeChunk('checkpoint', records);
}

function stateRecords(snapshot: ReducerSnapshot): ChunkRecord[] {
  const current = snapshot.current!;
  const base = { type: TYPES.state, step: snapshot.step, bucket_ts: current.ts };
  const records: ChunkRecord[] = [{ ...base, field: 'n', count: current.n }];
  for (const [field, sum] of current.sums) records.push({ ...base, field, sum, count: current.counts.find(([key]) => key === field)?.[1] });
  for (const [field, max] of current.maxes) records.push({ ...base, field, max });
  for (const field of current.nulls) records.push({ ...base, field, count: 0 });
  for (const [field, sum] of current.lossSums) records.push({ ...base, field: `loss_${field}`, sum, count: current.lossCounts.find(([key]) => key === field)?.[1] });
  for (const field of [0, 1, 2] as const) {
    if (current.loadCounts[field]) records.push({ ...base, field: `load_${field}`, sum: current.loadSums[field], count: current.loadCounts[field] });
  }
  records.push({ ...base, field: 'net_rx_delta', sum: current.netRxDelta });
  records.push({ ...base, field: 'net_tx_delta', sum: current.netTxDelta });
  return records;
}

function restoreCheckpoint(bytes: Uint8Array | ArrayBuffer, state: ServerState, checkpointTs: number): void {
  const records = decodeChunk('checkpoint', bytes);
  const snapshot: BucketStateSnapshot = {
    ts: 0, n: 0, sums: [], counts: [], maxes: [], nulls: [], lossSums: [], lossCounts: [],
    loadSums: [0, 0, 0], loadCounts: [0, 0, 0], netRxDelta: 0, netTxDelta: 0,
  };
  let previous: ReducerSnapshot['previous'] = null;
  for (const record of records) {
    const type = Number(record.type);
    if (type === TYPES.latest) state.latest = sampleFromRecord(record);
    else if (type === TYPES.raw) {
      const sample = sampleFromRecord(record);
      const hour = Math.floor(sample.ts / HOUR_MS) * HOUR_MS;
      const samples = state.rawHours.get(hour) ?? [];
      samples.push(sample);
      state.rawHours.set(hour, samples);
    } else if (type === TYPES.previous) {
      previous = {
        rx: typeof record.net_rx === 'number' ? record.net_rx : undefined,
        tx: typeof record.net_tx === 'number' ? record.net_tx : undefined,
        boot: typeof record.boot_time === 'string' ? record.boot_time : '',
      };
    } else if (type === TYPES.fiveMinute || type === TYPES.hourly) {
      const bucket = record as unknown as RollupBucket;
      const days = type === TYPES.fiveMinute ? state.fiveMinuteDays : state.hourlyDays;
      const day = utcDayStart(bucket.ts);
      const buckets = days.get(day) ?? [];
      buckets.push(bucket);
      days.set(day, buckets);
    } else if (type === TYPES.state) {
      snapshot.ts = Number(record.bucket_ts);
      const field = String(record.field);
      if (field === 'n') snapshot.n = Number(record.count);
      else if (field.startsWith('loss_')) {
        const key = field.slice(5) as typeof PROBE_KEYS[number];
        snapshot.lossSums.push([key, Number(record.sum)]);
        snapshot.lossCounts.push([key, Number(record.count)]);
      } else if (field.startsWith('load_')) {
        const index = Number(field.slice(5)) as 0 | 1 | 2;
        snapshot.loadSums[index] = Number(record.sum);
        snapshot.loadCounts[index] = Number(record.count);
      } else if (field === 'net_rx_delta') snapshot.netRxDelta = Number(record.sum);
      else if (field === 'net_tx_delta') snapshot.netTxDelta = Number(record.sum);
      else if (record.max !== undefined) snapshot.maxes.push([field as NumericHistoryKey, Number(record.max)]);
      else if (record.sum !== undefined) {
        snapshot.sums.push([field as NumericHistoryKey, Number(record.sum)]);
        snapshot.counts.push([field as NumericHistoryKey, Number(record.count)]);
      } else snapshot.nulls.push(field as BucketStateSnapshot['nulls'][number]);
    }
  }
  if (snapshot.ts) state.minuteReducer.restore({ step: 60_000, current: snapshot, previous });
  state.lastCheckpointTs = checkpointTs;
}

function addMinute(state: ServerState, bucket: RollupBucket): void {
  const last = state.minuteBuckets[state.minuteBuckets.length - 1];
  if (last && bucket.ts !== last.ts + 60_000) {
    for (const pending of state.minuteBuckets) addFiveMinute(state, downsample([pending], 300_000)[0]!);
    state.minuteBuckets = [];
  }
  state.minuteBuckets.push(bucket);
  if (state.minuteBuckets.length === 5 && state.minuteBuckets[0]!.ts % 300_000 === 0) {
    const five = downsample(state.minuteBuckets, 300_000)[0]!;
    state.minuteBuckets = [];
    addFiveMinute(state, five);
  }
}

function addFiveMinute(state: ServerState, bucket: RollupBucket): void {
  const day = utcDayStart(bucket.ts);
  const buckets = state.fiveMinuteDays.get(day) ?? [];
  buckets.push(bucket);
  state.fiveMinuteDays.set(day, buckets);
  if (buckets.length % 12 === 0 && buckets[0]!.ts % HOUR_MS === 0) {
    const hour = downsample(buckets.slice(-12), HOUR_MS)[0]!;
    addHour(state, hour);
  }
}

function addHour(state: ServerState, bucket: RollupBucket): void {
  const day = utcDayStart(bucket.ts);
  const buckets = state.hourlyDays.get(day) ?? [];
  buckets.push(bucket);
  state.hourlyDays.set(day, buckets);
}

function flushDay(state: ServerState, day: number): void {
  const dayEnd = day + DAY_MS;
  const current = state.minuteReducer.snapshot().current;
  if (current && current.ts < dayEnd) {
    for (const bucket of state.minuteReducer.closeCurrent()) addMinute(state, bucket);
  }
  const minutes = state.minuteBuckets.filter((bucket) => bucket.ts < dayEnd);
  state.minuteBuckets = state.minuteBuckets.filter((bucket) => bucket.ts >= dayEnd);
  if (minutes.length) addFiveMinute(state, downsample(minutes, 300_000)[0]!);
  const five = state.fiveMinuteDays.get(day);
  if (five?.length && five.length % 12 !== 0) {
    addHour(state, downsample(five.slice(-(five.length % 12)), HOUR_MS)[0]!);
  }
}

async function execute(db: D1Database, statements: SqlStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += 50) {
    await db.batch(statements.slice(offset, offset + 50).map((statement) => db.prepare(statement.sql).bind(...statement.params)));
  }
}

async function listObjects(bucket: R2Bucket): Promise<Array<{ key: string; lastModified: number }>> {
  const objects: Array<{ key: string; lastModified: number }> = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: 'hist/', cursor });
    objects.push(...page.objects.map((object) => ({ key: object.key, lastModified: object.uploaded.getTime() })));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

export function sampleHistoryPoint(sample: Sample): HistoryPoint {
  const record = sampleRecord(sample);
  const point: HistoryPoint = { ts: sample.ts, n: 1 };
  for (const key of ['cpu', 'ram_used', 'ram_total', 'swap_used', 'swap_total', 'disk_used', 'disk_total', 'net_in_speed', 'net_out_speed', 'net_rx', 'net_tx', 'disk_read_bps', 'disk_write_bps', 'disk_read_iops', 'disk_write_iops', 'disk_await_ms', 'disk_util', 'processes', 'tcp_conn', 'udp_conn'] as const) {
    const value = record[key];
    if (typeof value === 'number') point[key] = value;
  }
  if (typeof record.load_avg === 'string') point.load_avg = record.load_avg;
  for (const key of PROBE_KEYS) {
    const ping = record[`ping_${key}`];
    const loss = record[`loss_${key}`];
    if (ping === null || (typeof ping === 'number' && ping >= 0)) point[`ping_${key}`] = ping;
    if (loss === null || (typeof loss === 'number' && loss >= 0)) point[`loss_${key}`] = loss;
  }
  return point;
}

export class HistoryWriter {
  private readonly states = new Map<string, ServerState>();
  private readonly knownServerIds = new Set<string>();
  private readonly env: HistoryWriterEnv;
  private readonly checkpointIntervalMs: number;

  constructor(env: HistoryWriterEnv, checkpointIntervalMs = CHECKPOINT_INTERVAL_MS) {
    if (!Number.isSafeInteger(checkpointIntervalMs) || checkpointIntervalMs <= 0) throw new RangeError('checkpoint interval must be positive');
    this.env = env;
    this.checkpointIntervalMs = checkpointIntervalMs;
  }

  trackServers(serverIds: readonly string[]): void {
    for (const serverId of serverIds) this.knownServerIds.add(serverId);
  }

  private memoryState(serverId: string): ServerState {
    this.knownServerIds.add(serverId);
    let state = this.states.get(serverId);
    if (!state) {
      state = emptyState();
      this.states.set(serverId, state);
    }
    return state;
  }

  async restore(): Promise<void> {
    for (const table of ['servers', 'checkpoints', 'history_state']) {
      try {
        const rows = await this.env.DB.prepare(`SELECT ${table === 'servers' ? 'id' : 'server_id'} AS server_id FROM ${table}`).all<{ server_id: string }>();
        for (const row of rows.results) this.knownServerIds.add(String(row.server_id));
      } catch {
        // A missing optional table must not prevent the Hub from starting.
      }
    }
    await Promise.all([...this.knownServerIds].map((serverId) => this.state(serverId)));
  }

  appendInMemory(serverId: string, samples: readonly Sample[]): void {
    const state = this.memoryState(serverId);
    const ordered = [...samples].sort((a, b) => a.ts - b.ts);
    for (const sample of ordered) {
      if (!Number.isFinite(sample.ts)) throw new TypeError('sample.ts must be finite');
      const hour = Math.floor(sample.ts / HOUR_MS) * HOUR_MS;
      const raw = state.rawHours.get(hour) ?? [];
      raw.push(sample);
      state.rawHours.set(hour, raw);
      state.latest = sample;
      for (const bucket of state.minuteReducer.push(sample)) addMinute(state, bucket);
    }
  }

  openPointsSync(serverId: string, from: number, to: number): HistoryPoint[] {
    const state = this.states.get(serverId);
    if (!state) return [];
    return [...state.rawHours.values()].flat()
      .filter((sample) => sample.ts >= from && sample.ts <= to)
      .sort((a, b) => a.ts - b.ts)
      .map(sampleHistoryPoint);
  }

  private async state(serverId: string): Promise<ServerState> {
    this.knownServerIds.add(serverId);
    const existing = this.states.get(serverId);
    if (existing) return existing;
    const [checkpoint, history] = await Promise.all([readCheckpoint(this.env.DB, serverId), readHistoryState(this.env.DB, serverId)]);
    const state = emptyState();
    if (checkpoint) restoreCheckpoint(checkpoint.data, state, checkpoint.ts);
    state.r2WrittenThrough = history?.r2_written_through ?? 0;
    state.r2ConfirmedThrough = history?.r2_confirmed_through ?? 0;
    this.states.set(serverId, state);
    return state;
  }

  async append(serverId: string, samples: readonly Sample[]): Promise<void> {
    await this.state(serverId);
    this.appendInMemory(serverId, samples);
  }

  async readOpen(serverId: string, from: number, to: number, resolution: HistoryResolution, step = 300_000): Promise<HistoryPoint[]> {
    const state = await this.state(serverId);
    const samples = [...state.rawHours.values()].flat().filter((sample) => sample.ts >= from && sample.ts <= to).sort((a, b) => a.ts - b.ts);
    const points = samples.map(sampleHistoryPoint);
    return resolution === 'raw' ? points : downsample(points, step);
  }

  async tick(now: number): Promise<TickReport> {
    if (!Number.isFinite(now)) throw new TypeError('now must be finite');
    const report: TickReport = { checkpoints: 0, sampleChunks: 0, rollupChunks: 0, r2Writes: 0, retained: 0 };
    const sampleRows: SampleChunkRow[] = [];
    const rollupRows: RollupChunkRow[] = [];
    const rawDone: Array<[string, number]> = [];
    const rollupDone: Array<[string, number]> = [];
    const stateRows: HistoryStateRow[] = [];
    const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const currentDay = utcDayStart(now);

    for (const serverId of this.knownServerIds) {
      const state = await this.state(serverId);
      const writtenBefore = state.r2WrittenThrough;
      const confirmedBefore = state.r2ConfirmedThrough;
      for (const [hour, samples] of state.rawHours) {
        if (hour >= currentHour || samples.length === 0) continue;
        sampleRows.push({ server_id: serverId, chunk_ts: hour, n: samples.length, data: encodeChunk('samples', samples.map(sampleRecord)) });
        rawDone.push([serverId, hour]);
      }
      for (const day of [...state.fiveMinuteDays.keys()].sort((a, b) => a - b)) {
        if (day >= currentDay) continue;
        flushDay(state, day);
        const five = state.fiveMinuteDays.get(day) ?? [];
        const hours = state.hourlyDays.get(day) ?? [];
        if (five.length === 0 && hours.length === 0) continue;
        rollupRows.push({ server_id: serverId, resolution: '5m', chunk_ts: day, n: five.length, data: encodeRollupChunk(five) });
        rollupRows.push({ server_id: serverId, resolution: '1h', chunk_ts: day, n: hours.length, data: encodeRollupChunk(hours) });
        rollupDone.push([serverId, day]);
        const dayEnd = day + DAY_MS;
        try {
          if (state.r2WrittenThrough < dayEnd) {
            await this.env.HISTORY.put(chunkKey(serverId, day), encodeRollupChunk(hours));
            state.r2WrittenThrough = Math.max(state.r2WrittenThrough, dayEnd);
            state.r2ConfirmedThrough = Math.max(state.r2ConfirmedThrough, dayEnd);
            report.r2Writes += 1;
          }
          const monthEnd = new Date(Date.UTC(new Date(day).getUTCFullYear(), new Date(day).getUTCMonth() + 1, 1)).getTime();
          if (monthEnd <= now && state.r2WrittenThrough < monthEnd) {
            const month = new Date(day).toISOString().slice(0, 7);
            const monthHours = [...state.hourlyDays.entries()].filter(([hourDay]) => new Date(hourDay).toISOString().slice(0, 7) === month).flatMap(([, buckets]) => buckets);
            await this.env.HISTORY.put(monthKey(serverId, day), encodeRollupChunk(monthHours));
            state.r2WrittenThrough = Math.max(state.r2WrittenThrough, monthEnd);
            state.r2ConfirmedThrough = Math.max(state.r2ConfirmedThrough, monthEnd);
            report.r2Writes += 1;
          }
        } catch {
          // The temporary 1h row remains and the next tick retries the object.
        }
      }
      if (state.r2WrittenThrough !== writtenBefore || state.r2ConfirmedThrough !== confirmedBefore) {
        stateRows.push({ server_id: serverId, checkpoint_ts: state.lastCheckpointTs, r2_written_through: state.r2WrittenThrough, r2_confirmed_through: state.r2ConfirmedThrough });
      }
    }

    await execute(this.env.DB, [...sampleChunkStatements(sampleRows), ...rollupChunkStatements(rollupRows), ...historyStateStatements(stateRows)]);
    report.sampleChunks = sampleRows.length;
    report.rollupChunks = rollupRows.length;
    for (const [serverId, hour] of rawDone) this.states.get(serverId)!.rawHours.delete(hour);
    for (const [serverId, day] of rollupDone) this.states.get(serverId)!.fiveMinuteDays.delete(day);

    const checkpoints: CheckpointRow[] = [];
    for (const [serverId, state] of this.states) {
      if (now - state.lastCheckpointTs < this.checkpointIntervalMs) continue;
      checkpoints.push({ server_id: serverId, ts: now, data: encodeCheckpoint(state) });
    }
    if (checkpoints.length) {
      await execute(this.env.DB, checkpointStatements(checkpoints));
      for (const checkpoint of checkpoints) this.states.get(checkpoint.server_id)!.lastCheckpointTs = checkpoint.ts;
      report.checkpoints = checkpoints.length;
    }

    if (now % HOUR_MS === 0) {
      const confirmed = Object.fromEntries([...this.states].map(([serverId, state]) => [serverId, state.r2ConfirmedThrough]));
      const retention = planRetention({ now, serverIds: [...this.knownServerIds], r2ConfirmedThrough: confirmed, r2Objects: await listObjects(this.env.HISTORY) });
      await execute(this.env.DB, retention.d1);
      for (const key of retention.r2Deletes) await this.env.HISTORY.delete(key);
      report.retained = retention.r2Deletes.length;
    }
    return report;
  }
}
