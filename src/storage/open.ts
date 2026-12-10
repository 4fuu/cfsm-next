import { DAY_MS, HOUR_MS, decodeChunk, decodeRollupChunk, encodeChunk, encodeRollupChunk, sampleFromRecord, sampleRecord } from './codec.ts';
import type { StoredSample } from './codec.ts';
import { downsample } from './rollup.ts';
import type { ReducerSnapshot, RollupBucket } from './rollup.ts';

/**
 * The Hub's own SQLite storage, as far as the history engine uses it. It is
 * synchronous and survives the Hub being evicted, so it holds everything that
 * has been accepted but not yet written to a closed chunk.
 */
export interface OpenStore {
  rows(sql: string, ...params: (string | number | null | Uint8Array)[]): Record<string, unknown>[];
  transaction<T>(closure: () => T): T;
}

export interface OpenServerState {
  latest: StoredSample | null;
  lastSampleTs: number;
  /** The first new sample of the last report taken, so a resend of it is told apart from new data. */
  reportFirstTs: number;
  lastRawTs: number;
  reducer: ReducerSnapshot | null;
}

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS history_open_hours (server_id TEXT NOT NULL, hour INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (server_id, hour)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS history_open_minute_hours (server_id TEXT NOT NULL, hour INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (server_id, hour)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS history_open_state (server_id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS history_open_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
];

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function bytes(value: unknown): Uint8Array | ArrayBuffer {
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return value;
  throw new TypeError('chunk is not a byte array');
}

function parseSample(value: unknown): StoredSample | null {
  const parsed = record(value);
  if (!parsed || typeof parsed.ts !== 'number' || !Number.isFinite(parsed.ts) || !record(parsed.metrics)) return null;
  return parsed as unknown as StoredSample;
}

function parseBucket(value: unknown): RollupBucket | null {
  const parsed = record(value);
  if (!parsed || typeof parsed.ts !== 'number' || !Number.isFinite(parsed.ts)) return null;
  return parsed as unknown as RollupBucket;
}

function parseState(value: unknown): OpenServerState | null {
  const parsed = record(value);
  if (!parsed || typeof parsed.lastSampleTs !== 'number' || typeof parsed.lastRawTs !== 'number') return null;
  return {
    latest: parseSample(parsed.latest),
    lastSampleTs: parsed.lastSampleTs,
    reportFirstTs: typeof parsed.reportFirstTs === 'number' ? parsed.reportFirstTs : 0,
    lastRawTs: parsed.lastRawTs,
    reducer: record(parsed.reducer) as unknown as ReducerSnapshot | null,
  };
}

function decodeSamples(value: unknown): StoredSample[] {
  return decodeChunk('samples', bytes(value)).map(sampleFromRecord);
}

function decodeMinutes(value: unknown): RollupBucket[] {
  return decodeRollupChunk(bytes(value));
}

export class OpenHistory {
  private readonly store: OpenStore;

  constructor(store: OpenStore) {
    this.store = store;
    for (const sql of SCHEMA) store.rows(sql);
    this.migrateLegacy();
  }

  /**
   * Earlier versions kept one row per sample and one per closed minute. Each
   * period is packed into one row now, so what a deployed Hub still holds open
   * is carried over once and the old tables are dropped.
   */
  private migrateLegacy(): void {
    const tables = new Set(this.store.rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => String(row.name)));
    const samples = tables.has('history_open_samples');
    const minutes = tables.has('history_open_minutes');
    if (!samples && !minutes) return;
    this.store.transaction(() => {
      if (samples) {
        const grouped = new Map<string, StoredSample[]>();
        for (const row of this.store.rows('SELECT server_id, data FROM history_open_samples')) {
          let parsed: unknown;
          try { parsed = JSON.parse(String(row.data)); } catch { continue; }
          const sample = parseSample(parsed);
          if (!sample) continue;
          const serverId = String(row.server_id);
          const list = grouped.get(serverId) ?? [];
          list.push(sample);
          grouped.set(serverId, list);
        }
        for (const [serverId, list] of grouped) this.putSamples(serverId, list);
      }
      if (minutes) {
        const grouped = new Map<string, RollupBucket[]>();
        for (const row of this.store.rows('SELECT server_id, data FROM history_open_minutes')) {
          let parsed: unknown;
          try { parsed = JSON.parse(String(row.data)); } catch { continue; }
          const bucket = parseBucket(parsed);
          if (!bucket) continue;
          const serverId = String(row.server_id);
          const list = grouped.get(serverId) ?? [];
          list.push(bucket);
          grouped.set(serverId, list);
        }
        for (const [serverId, list] of grouped) this.putMinutes(serverId, list);
      }
      this.store.rows('DROP TABLE IF EXISTS history_open_samples');
      this.store.rows('DROP TABLE IF EXISTS history_open_minutes');
    });
  }

  transaction<T>(closure: () => T): T {
    return this.store.transaction(closure);
  }

  servers(): string[] {
    const ids = new Set<string>();
    for (const table of ['history_open_state', 'history_open_hours', 'history_open_minute_hours']) {
      for (const row of this.store.rows(`SELECT DISTINCT server_id FROM ${table}`)) ids.add(String(row.server_id));
    }
    return [...ids].sort();
  }

  state(serverId: string): OpenServerState | null {
    const row = this.store.rows('SELECT data FROM history_open_state WHERE server_id = ?', serverId)[0];
    return row ? parseState(JSON.parse(String(row.data)) as unknown) : null;
  }

  saveState(serverId: string, state: OpenServerState): void {
    this.store.rows(
      'INSERT INTO history_open_state (server_id, data) VALUES (?, ?) ON CONFLICT(server_id) DO UPDATE SET data = excluded.data',
      serverId,
      JSON.stringify(state),
    );
  }

  /** Adds the samples to their UTC hours; one row holds every sample of an hour. */
  putSamples(serverId: string, samples: readonly StoredSample[]): void {
    if (samples.length === 0) return;
    const hours = new Map<number, StoredSample[]>();
    for (const sample of samples) {
      const hour = Math.floor(sample.ts / HOUR_MS) * HOUR_MS;
      const list = hours.get(hour) ?? [];
      list.push(sample);
      hours.set(hour, list);
    }
    for (const [hour, added] of hours) {
      const merged = new Map<number, StoredSample>();
      const row = this.store.rows('SELECT data FROM history_open_hours WHERE server_id = ? AND hour = ?', serverId, hour)[0];
      if (row) for (const sample of decodeSamples(row.data)) merged.set(sample.ts, sample);
      for (const sample of added) merged.set(sample.ts, sample);
      const ordered = [...merged.values()].sort((left, right) => left.ts - right.ts);
      this.store.rows(
        'INSERT INTO history_open_hours (server_id, hour, data) VALUES (?, ?, ?) ON CONFLICT(server_id, hour) DO UPDATE SET data = excluded.data',
        serverId,
        hour,
        encodeChunk('samples', ordered.map(sampleRecord)),
      );
    }
  }

  samples(serverId: string, from: number, to: number): StoredSample[] {
    const rows = this.store.rows(
      'SELECT data FROM history_open_hours WHERE server_id = ? AND hour >= ? AND hour <= ? ORDER BY hour',
      serverId,
      Math.floor(from / HOUR_MS) * HOUR_MS,
      to,
    );
    const samples: StoredSample[] = [];
    for (const row of rows) {
      for (const sample of decodeSamples(row.data)) {
        if (sample.ts >= from && sample.ts <= to) samples.push(sample);
      }
    }
    return samples.sort((left, right) => left.ts - right.ts);
  }

  /** The UTC hours that still hold samples before `before`, oldest first. */
  sampleHours(serverId: string, before: number): number[] {
    return this.store.rows('SELECT hour FROM history_open_hours WHERE server_id = ? AND hour < ? ORDER BY hour', serverId, before)
      .map((row) => Number(row.hour));
  }

  /** Drops whole hour rows, which is how a closing hour is released. */
  deleteSamples(serverId: string, from: number, to: number): void {
    this.store.rows(
      'DELETE FROM history_open_hours WHERE server_id = ? AND hour >= ? AND hour <= ?',
      serverId,
      Math.floor(from / HOUR_MS) * HOUR_MS,
      Math.floor(to / HOUR_MS) * HOUR_MS,
    );
  }

  /** Adds closed minutes to their UTC hour; one row holds every minute of an hour. */
  putMinutes(serverId: string, buckets: readonly RollupBucket[]): void {
    if (buckets.length === 0) return;
    const hours = new Map<number, RollupBucket[]>();
    for (const bucket of buckets) {
      const hour = Math.floor(bucket.ts / HOUR_MS) * HOUR_MS;
      const list = hours.get(hour) ?? [];
      list.push(bucket);
      hours.set(hour, list);
    }
    for (const [hour, added] of hours) {
      const merged = new Map<number, RollupBucket>();
      const row = this.store.rows('SELECT data FROM history_open_minute_hours WHERE server_id = ? AND hour = ?', serverId, hour)[0];
      if (row) for (const bucket of decodeMinutes(row.data)) merged.set(bucket.ts, bucket);
      for (const bucket of added) {
        const earlier = merged.get(bucket.ts);
        merged.set(bucket.ts, earlier ? downsample([earlier, bucket], 60_000)[0]! : bucket);
      }
      const ordered = [...merged.values()].sort((left, right) => left.ts - right.ts);
      this.store.rows(
        'INSERT INTO history_open_minute_hours (server_id, hour, data) VALUES (?, ?, ?) ON CONFLICT(server_id, hour) DO UPDATE SET data = excluded.data',
        serverId,
        hour,
        encodeRollupChunk(ordered),
      );
    }
  }

  minutes(serverId: string, from: number, to: number): RollupBucket[] {
    const rows = this.store.rows(
      'SELECT data FROM history_open_minute_hours WHERE server_id = ? AND hour >= ? AND hour <= ? ORDER BY hour',
      serverId,
      Math.floor(from / HOUR_MS) * HOUR_MS,
      to,
    );
    const buckets: RollupBucket[] = [];
    for (const row of rows) {
      for (const bucket of decodeMinutes(row.data)) {
        if (bucket.ts >= from && bucket.ts <= to) buckets.push(bucket);
      }
    }
    return buckets.sort((left, right) => left.ts - right.ts);
  }

  /** The UTC days that still hold minutes before `before`, oldest first. */
  minuteDays(serverId: string, before: number): number[] {
    const days = new Set<number>();
    for (const row of this.store.rows('SELECT hour FROM history_open_minute_hours WHERE server_id = ? AND hour < ?', serverId, before)) {
      days.add(Math.floor(Number(row.hour) / DAY_MS) * DAY_MS);
    }
    return [...days].sort((left, right) => left - right);
  }

  /** Drops whole day spans of minute rows, which is how a closing day is released. */
  deleteMinutes(serverId: string, from: number, to: number): void {
    this.store.rows(
      'DELETE FROM history_open_minute_hours WHERE server_id = ? AND hour >= ? AND hour < ?',
      serverId,
      Math.floor(from / DAY_MS) * DAY_MS,
      Math.floor(to / DAY_MS) * DAY_MS + DAY_MS,
    );
  }

  forget(serverId: string): void {
    this.store.transaction(() => {
      for (const table of ['history_open_hours', 'history_open_minute_hours', 'history_open_state']) {
        this.store.rows(`DELETE FROM ${table} WHERE server_id = ?`, serverId);
      }
    });
  }

  meta(key: string): string | null {
    const row = this.store.rows('SELECT value FROM history_open_meta WHERE key = ?', key)[0];
    return row ? String(row.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.store.rows(
      'INSERT INTO history_open_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }
}
