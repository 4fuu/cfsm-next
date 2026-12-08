import { downsample } from './rollup.ts';
import type { ReducerSnapshot, RollupBucket } from './rollup.ts';
import { DAY_MS, HOUR_MS } from './codec.ts';
import type { StoredSample } from './codec.ts';

/**
 * The Hub's own SQLite storage, as far as the history engine uses it. It is
 * synchronous and survives the Hub being evicted, so it holds everything that
 * has been accepted but not yet written to a closed chunk.
 */
export interface OpenStore {
  rows(sql: string, ...params: (string | number | null)[]): Record<string, unknown>[];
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

// 3 bound parameters a row: 33 rows a statement, under the store's limit of 100.
const ROWS_PER_STATEMENT = 33;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS history_open_samples (server_id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (server_id, ts)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS history_open_minutes (server_id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (server_id, ts)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS history_open_state (server_id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS history_open_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID',
];

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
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

export class OpenHistory {
  private readonly store: OpenStore;

  constructor(store: OpenStore) {
    this.store = store;
    for (const sql of SCHEMA) store.rows(sql);
  }

  transaction<T>(closure: () => T): T {
    return this.store.transaction(closure);
  }

  servers(): string[] {
    const ids = new Set<string>();
    for (const table of ['history_open_state', 'history_open_samples', 'history_open_minutes']) {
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

  putSamples(serverId: string, samples: readonly StoredSample[]): void {
    for (let offset = 0; offset < samples.length; offset += ROWS_PER_STATEMENT) {
      const page = samples.slice(offset, offset + ROWS_PER_STATEMENT);
      const params: (string | number | null)[] = [];
      for (const sample of page) params.push(serverId, sample.ts, JSON.stringify(sample));
      this.store.rows(
        `INSERT INTO history_open_samples (server_id, ts, data) VALUES ${page.map(() => '(?, ?, ?)').join(', ')} ON CONFLICT(server_id, ts) DO UPDATE SET data = excluded.data`,
        ...params,
      );
    }
  }

  samples(serverId: string, from: number, to: number): StoredSample[] {
    const rows = this.store.rows('SELECT ts, data FROM history_open_samples WHERE server_id = ? AND ts >= ? AND ts <= ? ORDER BY ts', serverId, from, to);
    const samples: StoredSample[] = [];
    for (const row of rows) {
      const sample = parseSample(JSON.parse(String(row.data)) as unknown);
      if (sample) samples.push(sample);
    }
    return samples;
  }

  /** The UTC hours that still hold samples before `before`, oldest first. */
  sampleHours(serverId: string, before: number): number[] {
    const hours = new Set<number>();
    for (const row of this.store.rows('SELECT ts FROM history_open_samples WHERE server_id = ? AND ts < ?', serverId, before)) {
      hours.add(Math.floor(Number(row.ts) / HOUR_MS) * HOUR_MS);
    }
    return [...hours].sort((left, right) => left - right);
  }

  deleteSamples(serverId: string, from: number, to: number): void {
    this.store.rows('DELETE FROM history_open_samples WHERE server_id = ? AND ts >= ? AND ts <= ?', serverId, from, to);
  }

  /** Adds closed minutes. A minute that is already stored, closed in two parts, is merged with the new part. */
  putMinutes(serverId: string, buckets: readonly RollupBucket[]): void {
    if (buckets.length === 0) return;
    const stored = new Map<number, RollupBucket>();
    for (const row of this.store.rows(
      'SELECT ts, data FROM history_open_minutes WHERE server_id = ? AND ts >= ? AND ts <= ?',
      serverId,
      Math.min(...buckets.map((bucket) => bucket.ts)),
      Math.max(...buckets.map((bucket) => bucket.ts)),
    )) {
      const bucket = parseBucket(JSON.parse(String(row.data)) as unknown);
      if (bucket) stored.set(Number(row.ts), bucket);
    }
    const merged = buckets.map((bucket) => {
      const earlier = stored.get(bucket.ts);
      return earlier ? downsample([earlier, bucket], 60_000)[0]! : bucket;
    });
    for (let offset = 0; offset < merged.length; offset += ROWS_PER_STATEMENT) {
      const page = merged.slice(offset, offset + ROWS_PER_STATEMENT);
      const params: (string | number | null)[] = [];
      for (const bucket of page) params.push(serverId, bucket.ts, JSON.stringify(bucket));
      this.store.rows(
        `INSERT INTO history_open_minutes (server_id, ts, data) VALUES ${page.map(() => '(?, ?, ?)').join(', ')} ON CONFLICT(server_id, ts) DO UPDATE SET data = excluded.data`,
        ...params,
      );
    }
  }

  minutes(serverId: string, from: number, to: number): RollupBucket[] {
    const rows = this.store.rows('SELECT ts, data FROM history_open_minutes WHERE server_id = ? AND ts >= ? AND ts <= ? ORDER BY ts', serverId, from, to);
    const buckets: RollupBucket[] = [];
    for (const row of rows) {
      const bucket = parseBucket(JSON.parse(String(row.data)) as unknown);
      if (bucket) buckets.push(bucket);
    }
    return buckets;
  }

  /** The UTC days that still hold minutes before `before`, oldest first. */
  minuteDays(serverId: string, before: number): number[] {
    const days = new Set<number>();
    for (const row of this.store.rows('SELECT ts FROM history_open_minutes WHERE server_id = ? AND ts < ?', serverId, before)) {
      days.add(Math.floor(Number(row.ts) / DAY_MS) * DAY_MS);
    }
    return [...days].sort((left, right) => left - right);
  }

  deleteMinutes(serverId: string, from: number, to: number): void {
    this.store.rows('DELETE FROM history_open_minutes WHERE server_id = ? AND ts >= ? AND ts <= ?', serverId, from, to);
  }

  forget(serverId: string): void {
    this.store.transaction(() => {
      for (const table of ['history_open_samples', 'history_open_minutes', 'history_open_state']) {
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
