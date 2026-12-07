import type { HistoryPoint, HistoryResolution, Sample } from '../shared/types.ts';
import { PROBE_KEYS } from '../shared/types.ts';
import {
  DAY_MS,
  HOUR_MS,
  checkpointRecordTypes,
  decodeChunk,
  encodeChunk,
  encodeRollupChunk,
  sampleFromRecord,
  sampleRecord,
  utcDayStart,
  utcMonthStart,
} from './codec.ts';
import type { ChunkRecord, StoredSample } from './codec.ts';
import {
  checkpointStatements,
  readCheckpoint,
  rollupChunkStatements,
  sampleChunkStatements,
} from './d1.ts';
import type { CheckpointRow, RollupChunkRow, SampleChunkRow, SqlStatement } from './d1.ts';
import { createRollupReducer, downsample } from './rollup.ts';
import type { BucketStateSnapshot, NumericHistoryKey, ReducerSnapshot, RollupBucket, RollupReducer } from './rollup.ts';
import { planRetention, retentionCutoffs } from './retention.ts';
import { getHistoryChunk, historyChunkKey, putHistoryChunk } from './r2.ts';

const TYPES = checkpointRecordTypes();
const CHECKPOINT_INTERVAL_MS = 10 * 60_000;
export const RAW_SAMPLE_INTERVAL_MS = 10_000;

interface ServerState {
  latest: StoredSample | null;
  rawHours: Map<number, Sample[]>;
  lastRawTs: number;
  minuteReducer: RollupReducer;
  minuteBuckets: RollupBucket[];
  fiveMinuteDays: Map<number, RollupBucket[]>;
  hourlyDays: Map<number, RollupBucket[]>;
  lastCheckpointTs: number;
  dirty: boolean;
}

export interface HistoryWriterEnv {
  DB: D1Database;
  HISTORY_BUCKET?: R2Bucket;
}

export interface TickOptions {
  maxAgeDays?: number;
  maxBytes?: number;
}

export interface TickReport {
  checkpoints: number;
  sampleChunks: number;
  rollupChunks: number;
  evictedChunks: number;
  evictedBytes: number;
}

function emptyState(): ServerState {
  return {
    latest: null,
    rawHours: new Map(),
    lastRawTs: 0,
    minuteReducer: createRollupReducer(['1m']),
    minuteBuckets: [],
    fiveMinuteDays: new Map(),
    hourlyDays: new Map(),
    lastCheckpointTs: 0,
    dirty: false,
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
      state.lastRawTs = Math.max(state.lastRawTs, sample.ts);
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
  private lastRetentionHour = 0;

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
    for (const table of ['servers', 'checkpoints']) {
      try {
        const rows = await this.env.DB.prepare(`SELECT ${table === 'servers' ? 'id' : 'server_id'} AS server_id FROM ${table}`).all<{ server_id: string }>();
        for (const row of rows.results) this.knownServerIds.add(String(row.server_id));
      } catch {
        // A missing optional table must not prevent the Hub from starting.
      }
    }
    await Promise.all([...this.knownServerIds].map((serverId) => this.state(serverId)));
  }

  /** Drops a server that no longer exists, so its open samples are never written. */
  forget(serverId: string): void {
    this.knownServerIds.delete(serverId);
    this.states.delete(serverId);
  }

  appendInMemory(serverId: string, samples: readonly StoredSample[]): void {
    const state = this.memoryState(serverId);
    const ordered = [...samples].sort((a, b) => a.ts - b.ts);
    for (const sample of ordered) {
      if (!Number.isFinite(sample.ts)) throw new TypeError('sample.ts must be finite');
      if (state.lastRawTs === 0 || sample.ts - state.lastRawTs >= RAW_SAMPLE_INTERVAL_MS) {
        const hour = Math.floor(sample.ts / HOUR_MS) * HOUR_MS;
        const raw = state.rawHours.get(hour) ?? [];
        raw.push(sample);
        state.rawHours.set(hour, raw);
        state.lastRawTs = sample.ts;
      }
      state.latest = sample;
      state.dirty = true;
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

  latestSync(serverId: string): StoredSample | null {
    return this.states.get(serverId)?.latest ?? null;
  }

  hasPendingWork(): boolean {
    for (const state of this.states.values()) {
      if (state.dirty || state.rawHours.size > 0 || state.fiveMinuteDays.size > 0 || state.hourlyDays.size > 0) return true;
    }
    return false;
  }

  retentionDue(now: number): boolean {
    return Math.floor(now / HOUR_MS) * HOUR_MS > this.lastRetentionHour;
  }

  /**
   * The newest sample in the stored raw chunks. A Hub that starts before its
   * first checkpoint (a fresh deploy, or right after a data import) has no
   * `latest` in memory, and the newest raw hour still carries the last report.
   */
  async latestStored(serverId: string): Promise<StoredSample | null> {
    const row = await this.env.DB.prepare('SELECT data, r2_key FROM sample_chunks WHERE server_id = ? ORDER BY chunk_ts DESC LIMIT 1')
      .bind(serverId)
      .first<{ data: ArrayBuffer; r2_key: string | null }>();
    if (!row) return null;
    if (row.r2_key && !this.env.HISTORY_BUCKET) throw new Error('History chunk references R2 but HISTORY_BUCKET is not configured');
    const data = row.r2_key ? await getHistoryChunk(this.env.HISTORY_BUCKET!, row.r2_key) : row.data;
    let newest: StoredSample | null = null;
    for (const record of decodeChunk('samples', data)) {
      const sample = sampleFromRecord(record);
      if (!newest || sample.ts > newest.ts) newest = sample;
    }
    return newest;
  }

  private async state(serverId: string): Promise<ServerState> {
    this.knownServerIds.add(serverId);
    const existing = this.states.get(serverId);
    if (existing) return existing;
    const checkpoint = await readCheckpoint(this.env.DB, serverId);
    const state = emptyState();
    if (checkpoint) restoreCheckpoint(checkpoint.data, state, checkpoint.ts);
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

  private async retentionR2Keys(now: number, maxAgeDays: number, batchSize = 500): Promise<string[]> {
    const cutoffs = retentionCutoffs(now, maxAgeDays);
    const queries = [
      { sql: 'SELECT r2_key FROM sample_chunks WHERE r2_key IS NOT NULL AND chunk_ts < ? LIMIT ?', params: [cutoffs.raw, batchSize] },
      { sql: "SELECT r2_key FROM rollup_chunks WHERE r2_key IS NOT NULL AND resolution = '5m' AND chunk_ts < ? LIMIT ?", params: [cutoffs.fiveMinute, batchSize] },
      { sql: "SELECT r2_key FROM rollup_chunks WHERE r2_key IS NOT NULL AND resolution = '1h' AND chunk_ts < ? LIMIT ?", params: [cutoffs.hourly, batchSize] },
    ];
    const keys: string[] = [];
    for (const query of queries) {
      const rows = await this.env.DB.prepare(query.sql).bind(...query.params).all<{ r2_key: string }>();
      for (const row of rows.results) if (row.r2_key) keys.push(row.r2_key);
    }
    return keys;
  }

  private async retainedBytes(): Promise<number> {
    const row = await this.env.DB.prepare(`SELECT
      (SELECT COALESCE(SUM(bytes), 0) FROM sample_chunks) +
      (SELECT COALESCE(SUM(bytes), 0) FROM rollup_chunks) AS total`).first<{ total: number | string }>();
    return Number(row?.total ?? 0);
  }

  private async evictOldest(maxBytes: number): Promise<{ chunks: number; bytes: number }> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError('maxBytes must be a positive integer');
    let chunks = 0;
    let bytes = 0;
    while (true) {
      const total = await this.retainedBytes();
      if (total <= maxBytes) break;
      const rows = await this.env.DB.prepare(`SELECT kind, server_id, resolution, chunk_ts, bytes, r2_key FROM (
        SELECT 'sample' AS kind, server_id, NULL AS resolution, chunk_ts, bytes, r2_key FROM sample_chunks
        UNION ALL
        SELECT 'rollup' AS kind, server_id, resolution, chunk_ts, bytes, r2_key FROM rollup_chunks
      ) ORDER BY chunk_ts ASC, server_id ASC, kind ASC LIMIT 500`)
        .all<{ kind: 'sample' | 'rollup'; server_id: string; resolution: '5m' | '1h' | null; chunk_ts: number; bytes: number; r2_key: string | null }>();
      if (rows.results.length === 0) break;
      let removed = 0;
      let count = 0;
      while (count < rows.results.length && total - removed > maxBytes) {
        removed += Number(rows.results[count]!.bytes || 0);
        count += 1;
      }
      const selected = rows.results.slice(0, count);
      const statements: SqlStatement[] = selected.map((row) => row.kind === 'sample'
        ? { sql: 'DELETE FROM sample_chunks WHERE server_id = ? AND chunk_ts = ?', params: [row.server_id, row.chunk_ts] }
        : { sql: 'DELETE FROM rollup_chunks WHERE server_id = ? AND resolution = ? AND chunk_ts = ?', params: [row.server_id, row.resolution, row.chunk_ts] });
      await execute(this.env.DB, statements);
      if (this.env.HISTORY_BUCKET) {
        const keys = selected.map((row) => row.r2_key).filter((key): key is string => Boolean(key));
        await Promise.all(keys.map((key) => this.env.HISTORY_BUCKET!.delete(key)));
      }
      chunks += selected.length;
      bytes += removed;
    }
    return { chunks, bytes };
  }

  resetRetention(): void {
    this.lastRetentionHour = 0;
  }

  async tick(now: number, options: TickOptions = {}): Promise<TickReport> {
    if (!Number.isFinite(now)) throw new TypeError('now must be finite');
    const report: TickReport = { checkpoints: 0, sampleChunks: 0, rollupChunks: 0, evictedChunks: 0, evictedBytes: 0 };
    const sampleRows: SampleChunkRow[] = [];
    const rollupRows: RollupChunkRow[] = [];
    const rawDone: Array<[string, number]> = [];
    const fiveMinuteDone: Array<[string, number]> = [];
    const hourlyDone: Array<[string, number]> = [];
    const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const currentDay = utcDayStart(now);
    const currentMonth = utcMonthStart(now);

    for (const serverId of this.knownServerIds) {
      const state = await this.state(serverId);
      for (const [hour, samples] of state.rawHours) {
        if (hour >= currentHour || samples.length === 0) continue;
        const data = encodeChunk('samples', samples.map(sampleRecord));
        sampleRows.push({ server_id: serverId, chunk_ts: hour, n: samples.length, data, bytes: data.length });
        rawDone.push([serverId, hour]);
      }
      for (const day of [...state.fiveMinuteDays.keys()].sort((a, b) => a - b)) {
        if (day >= currentDay) continue;
        flushDay(state, day);
        const five = state.fiveMinuteDays.get(day) ?? [];
        if (five.length > 0) {
          const data = encodeRollupChunk(five);
          rollupRows.push({ server_id: serverId, resolution: '5m', chunk_ts: day, n: five.length, data, bytes: data.length });
        }
        fiveMinuteDone.push([serverId, day]);
      }
      const closedMonths = [...new Set([...state.hourlyDays.keys()]
        .filter((day) => day < currentMonth)
        .map(utcMonthStart))].sort((a, b) => a - b);
      for (const month of closedMonths) {
        const monthEnd = Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1);
        const hours = [...state.hourlyDays.entries()]
          .filter(([day]) => day >= month && day < monthEnd)
          .sort(([left], [right]) => left - right)
          .flatMap(([, buckets]) => buckets)
          .sort((left, right) => left.ts - right.ts);
        if (hours.length === 0) continue;
        const data = encodeRollupChunk(hours);
        rollupRows.push({ server_id: serverId, resolution: '1h', chunk_ts: month, n: hours.length, data, bytes: data.length });
        hourlyDone.push([serverId, month]);
      }
    }

    if (this.env.HISTORY_BUCKET) {
      for (const row of sampleRows) {
        const key = historyChunkKey(row.server_id, row.chunk_ts);
        await putHistoryChunk(this.env.HISTORY_BUCKET, key, row.data);
        row.r2_key = key;
      }
      for (const row of rollupRows) {
        const key = historyChunkKey(row.server_id, row.chunk_ts, row.resolution);
        await putHistoryChunk(this.env.HISTORY_BUCKET, key, row.data);
        row.r2_key = key;
      }
    }

    await execute(this.env.DB, [...sampleChunkStatements(sampleRows), ...rollupChunkStatements(rollupRows)]);
    report.sampleChunks = sampleRows.length;
    report.rollupChunks = rollupRows.length;
    for (const [serverId, hour] of rawDone) {
      const state = this.states.get(serverId)!;
      state.rawHours.delete(hour);
      state.dirty = true;
    }
    for (const [serverId, day] of fiveMinuteDone) {
      const state = this.states.get(serverId)!;
      state.fiveMinuteDays.delete(day);
      state.dirty = true;
    }
    for (const [serverId, month] of hourlyDone) {
      const state = this.states.get(serverId)!;
      for (const day of state.hourlyDays.keys()) {
        if (utcMonthStart(day) === month) state.hourlyDays.delete(day);
      }
      state.dirty = true;
    }

    const checkpoints: CheckpointRow[] = [];
    for (const [serverId, state] of this.states) {
      if (!state.dirty || now - state.lastCheckpointTs < this.checkpointIntervalMs) continue;
      checkpoints.push({ server_id: serverId, ts: now, data: encodeCheckpoint(state) });
    }
    if (checkpoints.length) {
      await execute(this.env.DB, checkpointStatements(checkpoints));
      for (const checkpoint of checkpoints) {
        const state = this.states.get(checkpoint.server_id)!;
        state.lastCheckpointTs = checkpoint.ts;
        state.dirty = false;
      }
      report.checkpoints = checkpoints.length;
    }

    const retentionHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    if (retentionHour > this.lastRetentionHour) {
      const maxAgeDays = options.maxAgeDays ?? 30;
      const retention = planRetention({ now, maxAgeDays });
      const r2Keys = this.env.HISTORY_BUCKET ? await this.retentionR2Keys(now, maxAgeDays) : [];
      await execute(this.env.DB, retention.d1);
      if (r2Keys.length && this.env.HISTORY_BUCKET) {
        await Promise.all(r2Keys.map((key) => this.env.HISTORY_BUCKET!.delete(key)));
      }
      if (options.maxBytes !== undefined) {
        const evicted = await this.evictOldest(options.maxBytes);
        report.evictedChunks = evicted.chunks;
        report.evictedBytes = evicted.bytes;
      }
      this.lastRetentionHour = retentionHour;
    }
    return report;
  }
}
