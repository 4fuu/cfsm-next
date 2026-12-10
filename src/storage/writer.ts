import type { HistoryPoint, Sample } from '../shared/types.ts';
import { PROBE_KEYS } from '../shared/types.ts';
import { DAY_MS, HOUR_MS, checkpointRecordTypes, decodeChunk, decodeRollupChunk, encodeChunk, encodeRollupChunk, sampleFromRecord, sampleRecord, utcDayStart, utcMonthStart } from './codec.ts';
import type { StoredSample } from './codec.ts';
import { rollupChunkStatements, sampleChunkStatements } from './d1.ts';
import type { RollupChunkRow, SampleChunkRow, SqlStatement } from './d1.ts';
import { createRollupReducer, downsample, rollup } from './rollup.ts';
import type { RollupBucket, RollupReducer } from './rollup.ts';
import { planRetention, retentionCutoffs } from './retention.ts';
import { MissingHistoryChunk, getHistoryChunk, historyChunkKey, putHistoryChunk } from './r2.ts';
import { OpenHistory } from './open.ts';
import type { OpenServerState, OpenStore } from './open.ts';

export const RAW_SAMPLE_INTERVAL_MS = 10_000;
/**
 * How often a server's open hour rows and current state are written while
 * reports keep arriving. A report that arrives after this long is written at
 * once; faster reports share one row per period instead of writing a row each.
 */
export const OPEN_WRITE_INTERVAL_MS = 60_000;
/**
 * A report this long after the previous one is written at once, so the idle
 * and hidden cadences stay durable before their acknowledgement. Only faster
 * reports, which keep the Hub awake, share the rows.
 */
const SLOW_REPORT_INTERVAL_MS = 30_000;
/** Hour chunks closed by one tick, so a tick stays inside D1's per-invocation query limit. */
const MAX_HOUR_CLOSES_PER_TICK = 200;
const LEGACY_IMPORTED = 'legacy_checkpoints_imported';
const REPAIR_QUEUE = 'rollup_repair_queue';
const REPAIR_PLANNED = 'rollup_repair_planned_at';

interface ServerState {
  latest: StoredSample | null;
  lastSampleTs: number;
  reportFirstTs: number;
  lastRawTs: number;
  /** Metrics of samples the raw thinning dropped, to ride the next retained sample. */
  carried: Sample['metrics'];
  reducer: RollupReducer;
  pendingSamples: StoredSample[];
  pendingMinutes: RollupBucket[];
  flushedAt: number;
}

export interface HistoryEnv {
  DB: D1Database;
  HISTORY_BUCKET?: R2Bucket;
}

export interface HistoryWriterEnv extends HistoryEnv {
  OPEN: OpenStore;
}

export interface TickOptions {
  maxAgeDays?: number;
  maxBytes?: number;
  /** Applies the retention limits on this tick instead of waiting for the next hour. */
  retentionNow?: boolean;
}

export interface TickReport {
  sampleChunks: number;
  rollupChunks: number;
  repairedDays: number;
  evictedChunks: number;
  evictedBytes: number;
}

interface ChunkRow {
  data: ArrayBuffer;
  r2_key: string | null;
}

function emptyState(): ServerState {
  return {
    latest: null,
    lastSampleTs: 0,
    reportFirstTs: 0,
    lastRawTs: 0,
    carried: {},
    reducer: createRollupReducer(['1m']),
    pendingSamples: [],
    pendingMinutes: [],
    flushedAt: 0,
  };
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

function mergeSamples(stored: readonly StoredSample[], added: readonly StoredSample[]): StoredSample[] {
  if (stored.length === 0) return [...added];
  const byTs = new Map(stored.map((sample) => [sample.ts, sample]));
  for (const sample of added) if (!byTs.has(sample.ts)) byTs.set(sample.ts, sample);
  return [...byTs.values()].sort((left, right) => left.ts - right.ts);
}

export class HistoryWriter {
  private readonly states = new Map<string, ServerState>();
  private readonly open: OpenHistory;
  private readonly env: HistoryWriterEnv;
  private lastRetentionHour = 0;
  private repair: Array<[string, number]> = [];
  private repairPlannedDay = 0;

  constructor(env: HistoryWriterEnv) {
    this.env = env;
    this.open = new OpenHistory(env.OPEN);
  }

  /** Brings over what a Hub that still wrote D1 checkpoints held open, once. */
  async restore(): Promise<void> {
    if (!this.open.meta(LEGACY_IMPORTED)) {
      let rows: Array<{ server_id: string; data: ArrayBuffer }> = [];
      try {
        const servers = new Set((await this.env.DB.prepare('SELECT id FROM servers').all<{ id: string }>()).results.map((row) => String(row.id)));
        rows = (await this.env.DB.prepare('SELECT server_id, data FROM checkpoints').all<{ server_id: string; data: ArrayBuffer }>()).results
          .filter((row) => servers.has(String(row.server_id)));
      } catch {
        // A database that never held checkpoints has nothing to bring over.
      }
      const types = checkpointRecordTypes();
      for (const row of rows) {
        const serverId = String(row.server_id);
        if (this.open.state(serverId)) continue;
        try {
          let latest: StoredSample | null = null;
          const samples: StoredSample[] = [];
          for (const record of decodeChunk('checkpoint', row.data)) {
            if (Number(record.type) === types.latest) latest = sampleFromRecord(record);
            else if (Number(record.type) === types.raw) samples.push(sampleFromRecord(record));
          }
          this.open.transaction(() => {
            this.open.putSamples(serverId, samples);
            this.open.saveState(serverId, {
              latest,
              lastSampleTs: latest?.ts ?? 0,
              reportFirstTs: 0,
              lastRawTs: samples.reduce((newest, sample) => Math.max(newest, sample.ts), 0),
              reducer: null,
            });
          });
        } catch (error) {
          console.error('[history] an old checkpoint could not be read', serverId, error instanceof Error ? error.message : String(error));
        }
      }
      this.open.setMeta(LEGACY_IMPORTED, '1');
    }
  }

  /** Drops a server that no longer exists, so its open samples are never written. */
  forget(serverId: string): void {
    this.states.delete(serverId);
    this.open.forget(serverId);
  }

  private memoryState(serverId: string): ServerState {
    let state = this.states.get(serverId);
    if (!state) {
      state = emptyState();
      const saved = this.open.state(serverId);
      if (saved) {
        state.latest = saved.latest;
        state.lastSampleTs = saved.lastSampleTs;
        state.reportFirstTs = saved.reportFirstTs;
        state.lastRawTs = saved.lastRawTs;
        if (saved.reducer) state.reducer.restore(saved.reducer);
      }
      this.states.set(serverId, state);
    }
    return state;
  }

  appendInMemory(serverId: string, samples: readonly StoredSample[]): void {
    const state = this.memoryState(serverId);
    const ordered = [...samples].sort((left, right) => left.ts - right.ts);
    const newest = ordered.at(-1);
    if (!newest) return;
    if (state.reportFirstTs > 0 && newest.ts <= state.lastSampleTs && ordered[0]!.ts >= state.reportFirstTs) return;
    // The idle and hidden cadences are slow enough that the Hub may be
    // evicted between reports; their samples are written before the reply.
    const slow = newest.ts - state.lastSampleTs >= SLOW_REPORT_INTERVAL_MS;
    // Nothing in the report is newer than what is stored, and it is not the
    // last report again: the agent's clock was set back, so what it sends from
    // now on is new.
    if (newest.ts <= state.lastSampleTs) {
      state.lastSampleTs = 0;
      state.lastRawTs = 0;
      state.carried = {};
    }
    let first: StoredSample | undefined;
    for (const sample of ordered) {
      if (!Number.isFinite(sample.ts)) throw new TypeError('sample.ts must be finite');
      // A report that repeats the last one, because its acknowledgement was
      // lost, carries that report's samples ahead of the new ones.
      if (sample.ts <= state.lastSampleTs) continue;
      state.lastSampleTs = sample.ts;
      if (state.lastRawTs === 0 || sample.ts - state.lastRawTs >= RAW_SAMPLE_INTERVAL_MS) {
        // A fast frame usually crosses the interval boundary, so a full
        // report's disk, socket and process figures would otherwise almost
        // never reach the raw tier: they ride the next retained sample.
        const carried = Object.keys(state.carried).length > 0;
        state.pendingSamples.push(carried ? { ...sample, metrics: { ...state.carried, ...sample.metrics } } : sample);
        state.carried = {};
        state.lastRawTs = sample.ts;
      } else {
        state.carried = { ...state.carried, ...sample.metrics };
      }
      state.latest = sample;
      state.pendingMinutes.push(...state.reducer.push(sample));
      first ??= sample;
    }
    if (first) state.reportFirstTs = first.ts;
    this.flush(serverId, state, slow);
  }

  /** Writes every accepted increment that is still only in memory. */
  flushPending(): void {
    for (const [serverId, state] of this.states) this.flush(serverId, state, true);
  }

  /**
   * Writes what the Hub still holds in memory when its period is about to
   * close, and otherwise only once per interval. The writer that just started
   * has nothing durable, so its first report is written before it is answered.
   */
  flushDue(now: number): void {
    for (const [serverId, state] of this.states) this.flush(serverId, state, false, now);
  }

  /** When the next report still only in memory is due, or null when nothing is waiting. */
  nextFlushAt(now: number): number | null {
    let earliest: number | null = null;
    for (const state of this.states.values()) {
      if (state.pendingSamples.length === 0 && state.pendingMinutes.length === 0) continue;
      const at = state.flushedAt === 0 ? now : state.flushedAt + OPEN_WRITE_INTERVAL_MS;
      if (earliest === null || at < earliest) earliest = at;
    }
    return earliest;
  }

  /** Whether a day that was planned for rebuild is still waiting. */
  hasQueuedRepair(): boolean {
    return this.repair.length > 0;
  }

  /** Writes the accepted increments to the Hub's storage; a failure leaves them pending for the next attempt. */
  private flush(serverId: string, state: ServerState, force = false, now = Date.now()): void {
    const rows = state.pendingSamples.length + state.pendingMinutes.length;
    if (rows === 0) return;
    const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const currentDay = utcDayStart(now);
    // A backfilled sample can belong to an hour or day that has already
    // closed, so it cannot wait for the usual interval.
    const closes = state.pendingSamples.some((sample) => sample.ts < currentHour)
      || state.pendingMinutes.some((bucket) => bucket.ts < currentDay);
    if (!force && !closes && state.flushedAt !== 0 && now - state.flushedAt < OPEN_WRITE_INTERVAL_MS) return;
    const saved: OpenServerState = {
      latest: state.latest,
      lastSampleTs: state.lastSampleTs,
      reportFirstTs: state.reportFirstTs,
      lastRawTs: state.lastRawTs,
      reducer: state.reducer.snapshot(),
    };
    try {
      this.open.transaction(() => {
        this.open.putSamples(serverId, state.pendingSamples);
        this.open.putMinutes(serverId, state.pendingMinutes);
        this.open.saveState(serverId, saved);
      });
    } catch (error) {
      console.error('[history] open state write failed', error instanceof Error ? error.message : String(error));
      return;
    }
    state.pendingSamples = [];
    state.pendingMinutes = [];
    state.flushedAt = now;
  }

  openPointsSync(serverId: string, from: number, to: number): HistoryPoint[] {
    const samples = mergeSamples(this.open.samples(serverId, from, to), this.memoryState(serverId).pendingSamples.filter((sample) => sample.ts >= from && sample.ts <= to));
    return samples.map(sampleHistoryPoint);
  }

  openMinutesSync(serverId: string, from: number, to: number): RollupBucket[] {
    const state = this.memoryState(serverId);
    const current = state.reducer.current();
    const inRange = (bucket: RollupBucket) => bucket.ts >= from && bucket.ts <= to;
    return downsample([
      ...this.open.minutes(serverId, from, to),
      ...state.pendingMinutes.filter(inRange),
      ...(current && inRange(current) ? [current] : []),
    ], 60_000);
  }

  latestSync(serverId: string): StoredSample | null {
    return this.memoryState(serverId).latest;
  }

  /** Increments that did not reach the Hub's storage yet, or a day still waiting to be rebuilt. */
  hasPendingWork(): boolean {
    if (this.repair?.length) return true;
    for (const state of this.states.values()) {
      if (state.pendingSamples.length || state.pendingMinutes.length) return true;
    }
    return false;
  }

  /** Whether the days to rebuild have not been looked for yet today. */
  repairDue(now: number): boolean {
    return this.repairPlannedDay !== utcDayStart(now) && utcDayStart(Number(this.open.meta(REPAIR_PLANNED))) !== utcDayStart(now);
  }

  /**
   * The newest sample in the stored raw chunks. A Hub that starts before its
   * first report (a fresh deploy, or right after a data import) has no
   * `latest` of its own, and the newest raw hour still carries the last report.
   */
  async latestStored(serverId: string): Promise<StoredSample | null> {
    const row = await this.env.DB.prepare('SELECT data, r2_key FROM sample_chunks WHERE server_id = ? ORDER BY chunk_ts DESC LIMIT 1')
      .bind(serverId)
      .first<ChunkRow>();
    if (!row) return null;
    let bytes: Uint8Array | ArrayBuffer;
    try {
      bytes = await this.chunkData(row);
    } catch (error) {
      if (error instanceof MissingHistoryChunk) return null;
      throw error;
    }
    let newest: StoredSample | null = null;
    for (const record of decodeChunk('samples', bytes)) {
      const sample = sampleFromRecord(record);
      if (!newest || sample.ts > newest.ts) newest = sample;
    }
    return newest;
  }

  private async chunkData(row: ChunkRow): Promise<Uint8Array | ArrayBuffer> {
    if (!row.r2_key) return row.data;
    if (!this.env.HISTORY_BUCKET) throw new Error('History chunk references R2 but HISTORY_BUCKET is not configured');
    return getHistoryChunk(this.env.HISTORY_BUCKET, row.r2_key);
  }

  private async readSamples(serverId: string, hour: number): Promise<StoredSample[]> {
    const row = await this.env.DB.prepare('SELECT data, r2_key FROM sample_chunks WHERE server_id = ? AND chunk_ts = ?')
      .bind(serverId, hour)
      .first<ChunkRow>();
    if (!row) return [];
    return decodeChunk('samples', await this.chunkData(row)).map(sampleFromRecord);
  }

  /** Where a rollup chunk's bytes are, from the index alone. */
  private async rollupLocation(serverId: string, resolution: '5m' | '1h', chunkTs: number): Promise<string | null> {
    const row = await this.env.DB.prepare('SELECT r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = ? AND chunk_ts = ?')
      .bind(serverId, resolution, chunkTs)
      .first<{ r2_key: string | null }>();
    return row?.r2_key ?? null;
  }

  private async readRollup(serverId: string, resolution: '5m' | '1h', chunkTs: number): Promise<{ buckets: RollupBucket[]; r2Key: string | null } | null> {
    const row = await this.env.DB.prepare('SELECT data, r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = ? AND chunk_ts = ?')
      .bind(serverId, resolution, chunkTs)
      .first<ChunkRow>();
    if (!row) return null;
    try {
      return { buckets: decodeRollupChunk(await this.chunkData(row)), r2Key: row.r2_key };
    } catch (error) {
      // The chunk is being replaced, so only its object matters.
      if (error instanceof MissingHistoryChunk) return { buckets: [], r2Key: row.r2_key };
      throw error;
    }
  }

  /** A closed day's five-minute buckets, or none when the chunk's object is gone and the day is written afresh. */
  private async earlierBuckets(row: ChunkRow, serverId: string, day: number): Promise<RollupBucket[]> {
    try {
      return decodeRollupChunk(await this.chunkData(row));
    } catch (error) {
      if (!(error instanceof MissingHistoryChunk)) throw error;
      console.error('[history] five-minute chunk missing from R2, rebuilt from what arrived since', serverId, day);
      return [];
    }
  }

  /** The raw chunks between two times, per server, as hour starts. */
  private async rawHours(from: number, to: number): Promise<Map<string, number[]>> {
    const rows = await this.env.DB.prepare('SELECT server_id, chunk_ts FROM sample_chunks WHERE chunk_ts >= ? AND chunk_ts < ?')
      .bind(from, to)
      .all<{ server_id: string; chunk_ts: number }>();
    const hours = new Map<string, number[]>();
    for (const row of rows.results) {
      const serverId = String(row.server_id);
      const list = hours.get(serverId) ?? [];
      list.push(Number(row.chunk_ts));
      hours.set(serverId, list);
    }
    return hours;
  }

  /**
   * A day's five-minute buckets from the places the day is stored minute by
   * minute and raw: the minutes the Hub holds, and the raw chunks of the
   * hours that have none.
   */
  private async buildDay(serverId: string, day: number, rawHours: readonly number[]): Promise<RollupBucket[]> {
    const minutes = this.open.minutes(serverId, day, day + DAY_MS - 1);
    const covered = new Set(minutes.map((bucket) => Math.floor(bucket.ts / HOUR_MS) * HOUR_MS));
    for (const hour of rawHours) {
      if (hour >= day && hour < day + DAY_MS && !covered.has(hour)) minutes.push(...rollup(await this.readSamples(serverId, hour), '1m'));
    }
    return downsample(minutes, 300_000);
  }

  /**
   * Rollup chunks are small and read for as long as they are kept, so they
   * stay in D1; only the raw tier goes to R2. A chunk that an earlier Hub put
   * in R2 is brought back with it, and its object removed.
   */
  private async writeRollup(rows: RollupChunkRow[], fromR2: ReadonlyArray<RollupChunkRow & { r2_key: string }> = []): Promise<void> {
    if (rows.length === 0) return;
    await execute(this.env.DB, rollupChunkStatements(rows));
    await execute(this.env.DB, fromR2.map((row) => ({ sql: 'UPDATE rollup_chunks SET r2_key = NULL WHERE server_id = ? AND resolution = ? AND chunk_ts = ?', params: [row.server_id, row.resolution, row.chunk_ts] })));
    for (const row of fromR2) {
      if (this.env.HISTORY_BUCKET) await this.env.HISTORY_BUCKET.delete(row.r2_key);
    }
  }

  /**
   * A month's hourly buckets. A day whose five-minute chunk is still stored
   * is summed up again, so data that arrived after the month closed is
   * counted; the other days keep the hourly buckets they were closed with.
   */
  private async closeMonth(serverId: string, month: number): Promise<void> {
    const monthEnd = Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1);
    const rows = await this.env.DB.prepare("SELECT chunk_ts, data, r2_key FROM rollup_chunks WHERE server_id = ? AND resolution = '5m' AND chunk_ts >= ? AND chunk_ts < ? ORDER BY chunk_ts")
      .bind(serverId, month, monthEnd)
      .all<ChunkRow & { chunk_ts: number }>();
    const days = new Set<number>();
    const five: RollupBucket[] = [];
    for (const row of rows.results) {
      try {
        five.push(...decodeRollupChunk(await this.chunkData(row)));
        days.add(utcDayStart(Number(row.chunk_ts)));
      } catch (error) {
        // A day that cannot be read keeps the hourly buckets it was closed with.
        if (!(error instanceof MissingHistoryChunk)) throw error;
        console.error('[history] five-minute chunk missing from R2, its hours are kept from the hourly chunk', serverId, row.chunk_ts);
      }
    }
    const earlier = await this.readRollup(serverId, '1h', month);
    const kept = (earlier?.buckets ?? []).filter((bucket) => !days.has(utcDayStart(bucket.ts)));
    if (five.length === 0 && kept.length === 0) return;
    const hours = downsample([...kept, ...five], HOUR_MS);
    const data = encodeRollupChunk(hours);
    const row: RollupChunkRow = { server_id: serverId, resolution: '1h', chunk_ts: month, n: hours.length, data, bytes: data.length };
    const inR2 = earlier?.r2Key;
    await this.writeRollup([row], inR2 ? [{ ...row, r2_key: inR2 }] : []);
  }

  /** A month gets its hourly chunk once it is over; the open month is read from its five-minute chunks. */
  private async closeClosedMonth(serverId: string, day: number, now: number): Promise<void> {
    const month = utcMonthStart(day);
    if (month < utcMonthStart(now)) await this.closeMonth(serverId, month);
  }

  /**
   * Writes the samples of every hour that is over into its chunk. The index
   * of the hours being closed is read once for all servers, so a tick stays
   * inside D1's per-invocation query limit.
   */
  private async closeHours(serverIds: readonly string[], now: number, report: TickReport): Promise<void> {
    const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    const closing: Array<[string, number]> = [];
    for (const serverId of serverIds) {
      for (const hour of this.open.sampleHours(serverId, currentHour)) closing.push([serverId, hour]);
    }
    if (closing.length === 0) return;
    const first = Math.min(...closing.map(([, hour]) => hour));
    const storedRows = await this.env.DB.prepare('SELECT DISTINCT server_id, chunk_ts FROM sample_chunks WHERE chunk_ts >= ? AND chunk_ts < ?')
      .bind(first, currentHour)
      .all<{ server_id: string; chunk_ts: number }>();
    const stored = new Set(storedRows.results.map((row) => `${row.server_id}\0${Number(row.chunk_ts)}`));
    const rows: SampleChunkRow[] = [];
    const pending = closing.slice(0, MAX_HOUR_CLOSES_PER_TICK);
    for (const [serverId, hour] of pending) {
      const samples = this.open.samples(serverId, hour, hour + HOUR_MS - 1);
      if (samples.length === 0) continue;
      let earlier: StoredSample[] = [];
      if (stored.has(`${serverId}\0${hour}`)) {
        try {
          earlier = await this.readSamples(serverId, hour);
        } catch (error) {
          // What the lost chunk held cannot be brought back; the samples that arrived since are still written.
          if (!(error instanceof MissingHistoryChunk)) throw error;
          console.error('[history] raw chunk missing from R2, replaced by the samples that arrived since', serverId, hour);
        }
      }
      const merged = mergeSamples(earlier, samples);
      const data = encodeChunk('samples', merged.map(sampleRecord));
      rows.push({ server_id: serverId, chunk_ts: hour, n: merged.length, data, bytes: data.length });
    }
    if (rows.length === 0) return;
    if (this.env.HISTORY_BUCKET) {
      for (const row of rows) {
        const key = historyChunkKey(row.server_id, row.chunk_ts);
        await putHistoryChunk(this.env.HISTORY_BUCKET, key, row.data);
        row.r2_key = key;
      }
    }
    await execute(this.env.DB, sampleChunkStatements(rows));
    for (const [serverId, hour] of pending) this.open.deleteSamples(serverId, hour, hour + HOUR_MS - 1);
    report.sampleChunks += rows.length;
  }

  /**
   * Sums each day that is over into its five-minute chunk. Its minutes are
   * summed with the raw chunks of the hours that have none, and with the
   * day's earlier chunk when the day has closed before and data arrived
   * after. The minutes are dropped only once the chunk is written.
   */
  private async closeDays(serverIds: readonly string[], now: number, report: TickReport): Promise<void> {
    const currentDay = utcDayStart(now);
    const closing: Array<[string, number]> = [];
    for (const serverId of serverIds) {
      const state = this.memoryState(serverId);
      // The minute a server stopped reporting in belongs to a day that is closing too.
      const current = state.reducer.snapshot().current;
      if (current && current.ts < currentDay) {
        state.pendingMinutes.push(...state.reducer.closeCurrent());
        this.flush(serverId, state, true);
      }
      for (const day of this.open.minuteDays(serverId, currentDay)) closing.push([serverId, day]);
    }
    if (closing.length === 0) return;
    const first = Math.min(...closing.map(([, day]) => day));
    const earlierRows = await this.env.DB.prepare("SELECT server_id, chunk_ts, data, r2_key FROM rollup_chunks WHERE resolution = '5m' AND chunk_ts >= ? AND chunk_ts < ?")
      .bind(first, currentDay)
      .all<ChunkRow & { server_id: string; chunk_ts: number }>();
    const earlier = new Map(earlierRows.results.map((row) => [`${row.server_id}\0${Number(row.chunk_ts)}`, row]));
    const rawHours = await this.rawHours(first, currentDay);
    const rows: RollupChunkRow[] = [];
    const fromR2: Array<RollupChunkRow & { r2_key: string }> = [];
    for (const [serverId, day] of closing) {
      const fresh = await this.buildDay(serverId, day, rawHours.get(serverId) ?? []);
      const previous = earlier.get(`${serverId}\0${day}`);
      const five = previous ? downsample([...await this.earlierBuckets(previous, serverId, day), ...fresh], 300_000) : fresh;
      if (five.length > 0) {
        const data = encodeRollupChunk(five);
        const row: RollupChunkRow = { server_id: serverId, resolution: '5m', chunk_ts: day, n: five.length, data, bytes: data.length };
        rows.push(row);
        if (previous?.r2_key) fromR2.push({ ...row, r2_key: previous.r2_key });
        report.rollupChunks += 1;
      }
    }
    await this.writeRollup(rows, fromR2);
    for (const [serverId, day] of closing) this.open.deleteMinutes(serverId, day, day + DAY_MS - 1);
    for (const [serverId, day] of closing) await this.closeClosedMonth(serverId, day, now);
  }

  /** Closes every month that has five-minute days but no hourly chunk of its own. */
  private async closeMonths(now: number): Promise<void> {
    const rows = await this.env.DB.prepare('SELECT server_id, resolution, chunk_ts FROM rollup_chunks WHERE chunk_ts < ?')
      .bind(utcMonthStart(now))
      .all<{ server_id: string; resolution: '5m' | '1h'; chunk_ts: number }>();
    const fiveMinute = new Map<string, Set<number>>();
    const hourly = new Set<string>();
    for (const row of rows.results) {
      const serverId = String(row.server_id);
      const month = utcMonthStart(Number(row.chunk_ts));
      if (row.resolution === '1h') hourly.add(`${serverId}\0${month}`);
      else (fiveMinute.get(serverId) ?? fiveMinute.set(serverId, new Set()).get(serverId)!).add(month);
    }
    for (const [serverId, months] of fiveMinute) {
      for (const month of months) {
        if (!hourly.has(`${serverId}\0${month}`)) await this.closeMonth(serverId, month);
      }
    }
  }

  /**
   * Rebuilds the five-minute chunks that an earlier Hub lost, from the raw
   * chunks of the same days while those are still stored. The days to rebuild
   * are looked for once a day, and one is rebuilt a tick, so a day of large
   * chunks stays inside the per-invocation limits.
   */
  private async repairDays(now: number, report: TickReport): Promise<void> {
    if (this.repairPlannedDay !== utcDayStart(now)) {
      if (this.repairDue(now)) {
        await this.planRepair(now);
        this.open.setMeta(REPAIR_PLANNED, String(now));
      }
      this.repair = JSON.parse(this.open.meta(REPAIR_QUEUE) ?? '[]') as Array<[string, number]>;
      this.repairPlannedDay = utcDayStart(now);
    }
    const next = this.repair[0];
    if (!next) return;
    const [serverId, day] = next;
    this.repair.shift();
    this.open.setMeta(REPAIR_QUEUE, JSON.stringify(this.repair));
    try {
      const five = await this.buildDay(serverId, day, (await this.rawHours(day, day + DAY_MS)).get(serverId) ?? []);
      if (five.length > 0) {
        const data = encodeRollupChunk(five);
        const row: RollupChunkRow = { server_id: serverId, resolution: '5m', chunk_ts: day, n: five.length, data, bytes: data.length };
        const inR2 = await this.rollupLocation(serverId, '5m', day);
        await this.writeRollup([row], inR2 ? [{ ...row, r2_key: inR2 }] : []);
        report.rollupChunks += 1;
        await this.closeClosedMonth(serverId, day, now);
      }
      report.repairedDays += 1;
    } catch (error) {
      console.error('[history] rollup rebuild failed', serverId, day, error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * A day is rebuilt when it has raw hours but a five-minute chunk with fewer
   * buckets than one hour holds, which is what a Hub that lost its open state
   * left behind. The oldest days go first: they are the first the raw tier drops.
   */
  private async planRepair(now: number): Promise<void> {
    const currentDay = utcDayStart(now);
    const firstDay = utcDayStart(now - 2 * DAY_MS);
    const raw = await this.rawHours(firstDay, currentDay);
    const lost = await this.env.DB.prepare("SELECT server_id, chunk_ts FROM rollup_chunks WHERE resolution = '5m' AND chunk_ts >= ? AND chunk_ts < ? AND n < 12")
      .bind(firstDay, currentDay)
      .all<{ server_id: string; chunk_ts: number }>();
    const queue: Array<[string, number]> = [];
    for (const row of lost.results) {
      const serverId = String(row.server_id);
      const day = Number(row.chunk_ts);
      if ((raw.get(serverId) ?? []).some((hour) => utcDayStart(hour) === day)) queue.push([serverId, day]);
    }
    queue.sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]));
    this.open.setMeta(REPAIR_QUEUE, JSON.stringify(queue));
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

  /**
   * Gives up what has a coarser copy first, so every span stays readable at
   * some resolution: the raw chunks, which the five-minute chunks summarise;
   * then the five-minute chunks of months that have their hourly chunk; and
   * only then the rest, oldest first.
   */
  private async evictOldest(maxBytes: number): Promise<{ chunks: number; bytes: number }> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError('maxBytes must be a positive integer');
    let chunks = 0;
    let bytes = 0;
    while (true) {
      const total = await this.retainedBytes();
      if (total <= maxBytes) break;
      const rows = await this.env.DB.prepare(`SELECT kind, server_id, resolution, chunk_ts, bytes, r2_key FROM (
        SELECT 'sample' AS kind, server_id, NULL AS resolution, chunk_ts, bytes, r2_key, 0 AS stage FROM sample_chunks
        UNION ALL
        SELECT 'rollup' AS kind, server_id, resolution, chunk_ts, bytes, r2_key,
          CASE WHEN resolution = '5m' AND EXISTS (
            SELECT 1 FROM rollup_chunks hourly WHERE hourly.server_id = rollup_chunks.server_id AND hourly.resolution = '1h'
              AND hourly.chunk_ts = CAST(strftime('%s', strftime('%Y-%m-01', rollup_chunks.chunk_ts / 1000, 'unixepoch')) AS INTEGER) * 1000
          ) THEN 1 ELSE 2 END AS stage
        FROM rollup_chunks
      ) ORDER BY stage, chunk_ts ASC, server_id ASC, kind ASC LIMIT 500`)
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

  async tick(now: number, options: TickOptions = {}): Promise<TickReport> {
    if (!Number.isFinite(now)) throw new TypeError('now must be finite');
    const report: TickReport = { sampleChunks: 0, rollupChunks: 0, repairedDays: 0, evictedChunks: 0, evictedBytes: 0 };
    // What is still in memory is written before its hour or day is read for a
    // close; the rest waits for its interval.
    this.flushDue(now);
    const serverIds = this.open.servers();

    await this.closeHours(serverIds, now, report);
    await this.closeDays(serverIds, now, report);
    await this.closeMonths(now);
    await this.repairDays(now, report);

    const retentionHour = Math.floor(now / HOUR_MS) * HOUR_MS;
    if (retentionHour > this.lastRetentionHour || options.retentionNow) {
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
