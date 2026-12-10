import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { DAY_MS, HOUR_MS, decodeRollupChunk, encodeChunk, encodeRollupChunk, sampleRecord, utcDayStart } from '../src/storage/codec.ts';
import { HISTORY_SCHEMA_SQL } from '../src/storage/d1.ts';
import { createHistoryWriter, queryHistory } from '../src/storage/api.ts';
import type { HistoryEnv, HistoryWriter, HistoryWriterEnv } from '../src/storage/api.ts';
import { ObjectStorage } from './object-storage.ts';

class D1Adapter {
  readonly db = new DatabaseSync(':memory:');

  constructor() {
    this.db.exec(HISTORY_SCHEMA_SQL);
    this.db.exec("CREATE TABLE servers (id TEXT PRIMARY KEY); INSERT INTO servers VALUES ('server')");
  }

  prepare(sql: string) {
    const statement = this.db.prepare(sql);
    let params: SQLInputValue[] = [];
    const bound = {
      bind(...values: SQLInputValue[]) {
        params = values;
        return bound;
      },
      async run() {
        const result = statement.run(...params);
        return { success: true, results: [], meta: { changes: Number(result.changes) } };
      },
      async all() {
        return { success: true, results: statement.all(...params), meta: {} };
      },
      async first() {
        return statement.get(...params) ?? null;
      },
    };
    return bound;
  }

  async batch(statements: Array<{ run(): Promise<unknown> }>) {
    return Promise.all(statements.map((statement) => statement.run()));
  }
}

class MemoryR2Bucket {
  readonly objects = new Map<string, Uint8Array>();

  async put(key: string, value: Uint8Array) {
    this.objects.set(key, new Uint8Array(value));
  }

  async get(key: string) {
    const value = this.objects.get(key);
    return value ? { arrayBuffer: async () => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) } : null;
  }

  async delete(key: string) {
    this.objects.delete(key);
  }
}

function env(bucket?: MemoryR2Bucket, open = new ObjectStorage()) {
  const db = new D1Adapter();
  const binding = {
    DB: db,
    OPEN: open,
    ...(bucket ? { HISTORY_BUCKET: bucket as unknown as R2Bucket } : {}),
  } as unknown as HistoryWriterEnv;
  return { db, binding, open };
}

function sample(ts: number, cpu: number) {
  return { ts, metrics: { cpu, load_avg: '0.10 0.20 0.30', net_rx: 1_000 + ts / 1_000, net_tx: 2_000 + ts / 1_000, boot_time: 'boot' } };
}

function chunkCounts(db: D1Adapter): { samples: number; fiveMinute: Record<string, number>; hourly: Record<string, number> } {
  const sum = (sql: string) => Object.fromEntries((db.db.prepare(sql).all() as Array<{ day: number; total: number }>).map((row) => [new Date(Number(row.day)).toISOString().slice(5, 10), Number(row.total)]));
  return {
    samples: (db.db.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM sample_chunks').get() as { n: number }).n,
    fiveMinute: sum("SELECT chunk_ts AS day, n AS total FROM rollup_chunks WHERE resolution = '5m'"),
    hourly: sum("SELECT chunk_ts AS day, n AS total FROM rollup_chunks WHERE resolution = '1h'"),
  };
}

test('append touches only the Hub storage, and a restarted writer keeps what was accepted', async () => {
  const { db, binding } = env();
  const now = Date.UTC(2026, 0, 1, 12);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(now, 1), sample(now + 60_000, 2)]);
  await writer.tick(now);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 0);

  const restarted = createHistoryWriter(binding);
  await restarted.restore();
  assert.equal(restarted.latest('server')?.metrics.cpu, 2);
  const open = restarted.openPoints('server', now, now + 3_600_000);
  assert.deepEqual(open.map((point) => point.cpu), [1, 2]);
  const history = await queryHistory(binding, { id: 'server', hours: 1, now: now + 10 * 60_000, open, openMinutes: restarted.openMinutes('server', now, now + 3_600_000) });
  assert.equal(history.resolution, 'raw');
  assert.deepEqual(history.points.map((point) => point.cpu), [1, 2]);
});

test('reports that arrive within a minute share one open hour row', async (t) => {
  const start = Date.UTC(2026, 0, 1, 12);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { binding, open } = env();
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(start, 1)]);
  writer.append('server', [sample(start + 10_000, 2)]);
  assert.equal(writer.hasPendingWork(), true);

  const beforeFlush = createHistoryWriter(binding);
  await beforeFlush.restore();
  assert.deepEqual(beforeFlush.openPoints('server', start, start + HOUR_MS).map((point) => point.cpu), [1]);
  assert.equal((open.db.prepare('SELECT COUNT(*) AS n FROM history_open_hours').get() as { n: number }).n, 1);

  // The Hub's alarm writes what has waited its minute.
  t.mock.timers.tick(60_000);
  await writer.tick(start + 60_000);
  const afterFlush = createHistoryWriter(binding);
  await afterFlush.restore();
  assert.deepEqual(afterFlush.openPoints('server', start, start + HOUR_MS).map((point) => point.cpu), [1, 2]);
  assert.equal((open.db.prepare('SELECT COUNT(*) AS n FROM history_open_hours').get() as { n: number }).n, 1);
});

test('a report 30 seconds after the previous one is written before it is answered', async (t) => {
  const start = Date.UTC(2026, 0, 1, 12);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { binding } = env();
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(start, 1)]);
  writer.append('server', [sample(start + 30_000, 2)]);
  assert.equal(writer.hasPendingWork(), false);

  const restarted = createHistoryWriter(binding);
  await restarted.restore();
  assert.deepEqual(restarted.openPoints('server', start, start + HOUR_MS).map((point) => point.cpu), [1, 2]);
});

test('a Hub that kept one row per sample and minute migrates to packed open rows', async () => {
  const open = new ObjectStorage();
  open.db.exec(`
    CREATE TABLE history_open_samples (server_id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (server_id, ts)) WITHOUT ROWID;
    CREATE TABLE history_open_minutes (server_id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (server_id, ts)) WITHOUT ROWID;
  `);
  const start = Date.UTC(2026, 0, 1, 12);
  const insertSample = open.db.prepare('INSERT INTO history_open_samples (server_id, ts, data) VALUES (?, ?, ?)');
  insertSample.run('server', start, JSON.stringify(sample(start, 1)));
  insertSample.run('server', start + 10_000, JSON.stringify(sample(start + 10_000, 2)));
  open.db.prepare('INSERT INTO history_open_minutes (server_id, ts, data) VALUES (?, ?, ?)')
    .run('server', start, JSON.stringify({ ts: start, n: 2, cpu: 1.5 }));

  const { binding } = env(undefined, open);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  assert.deepEqual(writer.openPoints('server', start, start + HOUR_MS).map((point) => point.cpu), [1, 2]);
  assert.deepEqual(writer.openMinutes('server', start, start + HOUR_MS).map((bucket) => [bucket.n, bucket.cpu]), [[2, 1.5]]);
  const names = (open.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'history_open_%'").all() as Array<{ name: string }>).map((row) => row.name);
  assert.equal(names.includes('history_open_samples'), false);
  assert.equal(names.includes('history_open_minutes'), false);
});

test('closed chunks live in R2 while D1 keeps the readable index', async () => {
  const bucket = new MemoryR2Bucket();
  const { db, binding } = env(bucket);
  const start = Date.UTC(2026, 0, 1, 12);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(start, 1), sample(start + 60_000, 2)]);
  await writer.tick(start + HOUR_MS);

  const row = db.db.prepare('SELECT data, r2_key, bytes FROM sample_chunks').get() as { data: Uint8Array; r2_key: string | null; bytes: number };
  assert.equal(row.data.length, 0);
  assert.ok(row.r2_key);
  assert.ok(row.bytes > 0);
  assert.equal(bucket.objects.size, 1);
  assert.equal((await writer.latestStored('server'))?.metrics.cpu, 2);

  const history = await queryHistory(binding, { id: 'server', hours: 1, now: start + HOUR_MS });
  assert.equal(history.resolution, 'raw');
  assert.deepEqual(history.points.map((point) => point.cpu), [1, 2]);
});

test('retention removes expired R2 objects after deleting their D1 index rows', async () => {
  const bucket = new MemoryR2Bucket();
  const { db, binding } = env(bucket);
  const now = Date.UTC(2026, 0, 3, 12);
  const oldTs = Date.UTC(2026, 0, 1, 11);
  const key = 'history/v1/samples/server/1767274800000.bin';
  bucket.objects.set(key, new Uint8Array([1, 2, 3]));
  db.db.prepare('INSERT INTO sample_chunks (server_id, chunk_ts, n, data, r2_key) VALUES (?, ?, 1, ?, ?)')
    .run('server', oldTs, new Uint8Array(), key);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  await writer.tick(now);
  assert.equal(bucket.objects.size, 0);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 0);
});

test('retention runs on the first tick of an hour and again when a settings save asks for it', async () => {
  const { db, binding } = env();
  const now = Date.UTC(2026, 0, 3, 12, 7);
  const expiredTs = Math.floor((now - 49 * HOUR_MS) / HOUR_MS) * HOUR_MS;
  const insert = db.db.prepare('INSERT INTO sample_chunks (server_id, chunk_ts, n, data) VALUES (?, ?, 1, ?)');
  insert.run('server', expiredTs, encodeChunk('samples', [sampleRecord(sample(expiredTs, 1))]));
  const writer = createHistoryWriter(binding);
  await writer.restore();
  await writer.tick(now);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 0);

  insert.run('server', expiredTs, encodeChunk('samples', [sampleRecord(sample(expiredTs, 2))]));
  await writer.tick(now + 60_000);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 1);
  await writer.tick(now + 120_000, { retentionNow: true });
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 0);
});

test('size retention gives up the raw chunks before any rollup, oldest first', async () => {
  const bucket = new MemoryR2Bucket();
  const { db, binding } = env(bucket);
  const now = Date.UTC(2026, 0, 3, 12);
  const day = Date.UTC(2026, 0, 2);
  const insertSample = db.db.prepare('INSERT INTO sample_chunks (server_id, chunk_ts, n, data, r2_key, bytes) VALUES (?, ?, 1, ?, ?, 60)');
  const insertRollup = db.db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data, bytes) VALUES (?, '5m', ?, 12, ?, 60)");
  insertRollup.run('server', day, encodeRollupChunk([{ ts: day, n: 1, cpu: 1 }]));
  const hours = [Date.UTC(2026, 0, 3, 9), Date.UTC(2026, 0, 3, 10), Date.UTC(2026, 0, 3, 11)];
  for (const hour of hours) {
    const key = `history/v1/samples/server/${hour}.bin`;
    bucket.objects.set(key, new Uint8Array(60));
    insertSample.run('server', hour, new Uint8Array(), key);
  }
  const writer = createHistoryWriter(binding);
  await writer.restore();
  const report = await writer.tick(now, { maxAgeDays: 30, maxBytes: 150 });

  assert.equal(report.evictedChunks, 2);
  const raw = (db.db.prepare('SELECT chunk_ts FROM sample_chunks').all() as Array<{ chunk_ts: number }>).map((row) => row.chunk_ts);
  assert.deepEqual(raw, [hours[2]]);
  assert.deepEqual([...bucket.objects.keys()], [`history/v1/samples/server/${hours[2]}.bin`]);
  assert.equal((db.db.prepare("SELECT COUNT(*) AS n FROM rollup_chunks WHERE resolution = '5m'").get() as { n: number }).n, 1);

  await writer.tick(now, { maxAgeDays: 30, maxBytes: 100, retentionNow: true });
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 0);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM rollup_chunks').get() as { n: number }).n, 1);
  await writer.tick(now, { maxAgeDays: 30, maxBytes: 10, retentionNow: true });
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM rollup_chunks').get() as { n: number }).n, 0);
});

test('size retention keeps the five-minute days of a month that has no hourly copy yet', async () => {
  const { db, binding } = env();
  const now = Date.UTC(2026, 2, 15, 12);
  const maxAgeDays = 90;
  const openMonth = Date.UTC(2026, 2, 1);
  const closedMonth = Date.UTC(2026, 1, 1);
  const insert = db.db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data, bytes) VALUES (?, ?, ?, 12, ?, 60)");
  insert.run('server', '1h', closedMonth, encodeRollupChunk([{ ts: closedMonth, n: 1 }]));
  insert.run('server', '5m', closedMonth + 5 * DAY_MS, encodeRollupChunk([{ ts: closedMonth, n: 1 }]));
  insert.run('server', '5m', openMonth + 5 * DAY_MS, encodeRollupChunk([{ ts: openMonth, n: 1 }]));
  const writer = createHistoryWriter(binding);
  await writer.restore();
  // The limit leaves room for two of the three chunks.
  await writer.tick(now, { maxAgeDays, maxBytes: 120 });

  const left = (db.db.prepare('SELECT resolution, chunk_ts FROM rollup_chunks ORDER BY chunk_ts').all() as Array<{ resolution: string; chunk_ts: number }>)
    .map((row) => [row.resolution, row.chunk_ts]);
  assert.deepEqual(left, [['1h', closedMonth], ['5m', openMonth + 5 * DAY_MS]]);
});

test('raw history keeps a ten-second cadence while the Hub holds every sample for the rollups', async () => {
  const { binding } = env();
  const start = Date.UTC(2026, 0, 1, 12);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', Array.from({ length: 11 }, (_, index) => sample(start + index * 2_000, index)));
  assert.equal(writer.hasPendingWork(), false);
  assert.equal(writer.latest('server')?.metrics.cpu, 10);
  assert.deepEqual(writer.openPoints('server', start, start + 30_000).map((point) => point.cpu), [0, 5, 10]);
  // The minute in progress already reads as a bucket of its own.
  assert.deepEqual(writer.openMinutes('server', start, start + 60_000).map((bucket) => bucket.n), [11]);
  writer.append('server', [sample(start + 61_000, 11)]);
  assert.deepEqual(writer.openMinutes('server', start, start + 2 * 60_000).map((bucket) => [bucket.n, bucket.cpu]), [[11, 5], [1, 11]]);
});

test('fields only a full report carries ride the next retained raw sample', async () => {
  const { binding } = env();
  const start = Date.UTC(2026, 0, 1, 12);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  // Fast frames every two seconds; the full report lands between boundaries,
  // so the thinning drops it as a sample of its own.
  for (let index = 0; index < 16; index++) {
    writer.append('server', [sample(start + index * 2_000, index)]);
    if (index === 2) {
      writer.append('server', [{ ts: start + 5_678, metrics: { cpu: 99, disk_used: 9_000, tcp_conn: 20, udp_conn: 5, processes: 120 } }]);
    }
  }
  const open = writer.openPoints('server', start, start + 40_000);
  assert.deepEqual(open.map((point) => point.ts - start), [0, 10_000, 20_000, 30_000]);
  assert.equal(open[0]!.disk_used, undefined);
  assert.equal(open[1]!.disk_used, 9_000);
  assert.equal(open[1]!.tcp_conn, 20);
  assert.equal(open[1]!.processes, 120);
  // The retained sample's own readings win over the carried ones.
  assert.equal(open[1]!.cpu, 5);
  // The carry is consumed once, not repeated onto every later sample.
  assert.equal(open[2]!.disk_used, undefined);
});

test('a day closes into five-minute buckets that a restarted Hub still sums up into an hourly month', async () => {
  const { db, binding } = env();
  const start = Date.UTC(2026, 0, 1);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', Array.from({ length: 1_440 }, (_, minute) => sample(start + minute * 60_000, minute % 100)));
  await writer.tick(start + DAY_MS + HOUR_MS);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM sample_chunks').get() as { n: number }).n, 24);
  const rollups = db.db.prepare('SELECT resolution, n FROM rollup_chunks ORDER BY resolution').all() as Array<{ resolution: string; n: number }>;
  assert.deepEqual(rollups.map(({ resolution, n }) => [resolution, n]), [['5m', 288]]);

  const restarted = createHistoryWriter(binding);
  await restarted.restore();
  const history = await queryHistory(binding, { id: 'server', hours: 43_800, now: start + DAY_MS + HOUR_MS });
  assert.equal(history.resolution, '1h');
  assert.equal(history.points.reduce((sum, point) => sum + (point.n ?? 0), 0), 1_440);
});

test('a closed month is one hourly D1 row and serves ranges longer than a year', async () => {
  const { db, binding } = env();
  const start = Date.UTC(2026, 0, 1);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  const samples = Array.from({ length: 31 * 1_440 }, (_, index) => sample(start + index * 60_000, index % 100));
  writer.append('server', samples);
  for (let tick = 0; tick < 4; tick += 1) await writer.tick(Date.UTC(2026, 1, 1), { maxAgeDays: 3_650 });

  const rows = db.db.prepare("SELECT chunk_ts, n, data FROM rollup_chunks WHERE resolution = '1h'").all() as Array<{ chunk_ts: number; n: number; data: Uint8Array }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.chunk_ts, start);
  assert.equal(rows[0]!.n, 744);
  assert.equal(decodeRollupChunk(rows[0]!.data).length, 744);
  assert.equal((db.db.prepare("SELECT COUNT(*) AS n FROM rollup_chunks WHERE resolution = '5m'").get() as { n: number }).n, 31);

  const history = await queryHistory(binding, { id: 'server', hours: 43_800, now: Date.UTC(2026, 1, 1) });
  assert.equal(history.resolution, '1h');
  assert.equal(history.points.reduce((sum, point) => sum + (point.n ?? 0), 0), samples.length);
});

/**
 * The Hub is evicted whenever it is quiet for a while, so with reports five
 * minutes apart it starts afresh for nearly every report. Nothing it accepted
 * may depend on the Hub staying in memory.
 */
test('a Hub that restarts between its reports loses no sample and keeps every rollup', async () => {
  const { db, binding } = env();
  const start = Date.UTC(2026, 11, 6, 14);
  let writer: HistoryWriter = createHistoryWriter(binding);
  await writer.restore();
  let pending: ReturnType<typeof sample>[] = [];
  let sinceReport = 0;
  let lifetime = 0;
  const end = start + 34 * HOUR_MS;
  for (let now = start, index = 0; now < end; now += 2_000, index += 1) {
    pending.push(sample(now, index));
    sinceReport += 2_000;
    lifetime += 2_000;
    if (sinceReport >= 5 * 60_000) {
      writer.append('server', pending);
      pending = [];
      sinceReport = 0;
    }
    if ((now - start) % (5 * 60_000) === 4 * 60_000 + 58_000) await writer.tick(now);
    if (lifetime >= 7 * 60_000) {
      writer = createHistoryWriter(binding);
      await writer.restore();
      lifetime = 0;
    }
  }
  writer.append('server', pending);
  await writer.tick(end + 5 * 60_000);

  // Ten hours of the first day and a whole second day, one stored sample every ten seconds.
  assert.deepEqual(chunkCounts(db), { samples: 12_240, fiveMinute: { '12-06': 120, '12-07': 288 }, hourly: {} });
  const history = await queryHistory(binding, { id: 'server', hours: 72, now: end + 5 * 60_000 });
  assert.equal(history.resolution, '5m');
  assert.ok(history.gaps.every((gap) => gap.to <= start || gap.from >= end));
  assert.equal(history.points.reduce((sum, point) => sum + (point.n ?? 0), 0), 61_200);
});

test('samples that arrive after their hour and day closed are added to the closed chunks', async () => {
  const { db, binding } = env();
  const start = Date.UTC(2026, 0, 1, 10);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(start, 1), sample(start + 60_000, 2)]);
  await writer.tick(start + 3 * HOUR_MS);
  assert.equal(chunkCounts(db).samples, 2);

  // An agent that could not reach the Hub for a while sends what it sampled
  // in the meantime, and some of it belongs to the hour that closed meanwhile.
  writer.append('server', [sample(start + 120_000, 3), sample(start + 180_000, 4)]);
  await writer.tick(start + 3 * HOUR_MS);
  assert.equal((db.db.prepare('SELECT n FROM sample_chunks').get() as { n: number }).n, 4);
  await writer.tick(start + DAY_MS + HOUR_MS);
  const five = db.db.prepare("SELECT n FROM rollup_chunks WHERE resolution = '5m'").get() as { n: number };
  assert.equal(five.n, 1);
});

test('a day whose five-minute chunk an earlier Hub lost is rebuilt from its raw hours', async () => {
  const { db, binding } = env();
  const day = Date.UTC(2026, 11, 5);
  const earlier = createHistoryWriter(binding);
  await earlier.restore();
  earlier.append('server', Array.from({ length: 3 * 360 }, (_, index) => sample(day + index * 10_000, 20)));
  await earlier.tick(day + 4 * HOUR_MS);
  assert.equal(chunkCounts(db).samples, 1_080);
  // What a Hub that lost its open state left of that day: a single bucket that is really an hour.
  db.db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data, bytes) VALUES (?, '5m', ?, 1, ?, 573)")
    .run('server', day, encodeRollupChunk([{ ts: day, n: 1_080, cpu: 99 }]));

  const later = createHistoryWriter({ ...binding, OPEN: new ObjectStorage() } as HistoryWriterEnv);
  await later.restore();
  const report = await later.tick(day + DAY_MS + 6 * HOUR_MS);
  assert.equal(report.repairedDays, 1);
  const five = db.db.prepare("SELECT n, data FROM rollup_chunks WHERE resolution = '5m'").get() as { n: number; data: Uint8Array };
  const buckets = decodeRollupChunk(five.data);
  assert.equal(five.n, 36);
  assert.equal(buckets.reduce((sum, bucket) => sum + bucket.n, 0), 1_080);
  assert.deepEqual([...new Set(buckets.map((bucket) => bucket.cpu))], [20]);
  assert.equal((await later.tick(day + DAY_MS + 6 * HOUR_MS)).repairedDays, 0);
});

test('a report that is sent again after a lost acknowledgement is stored once', async () => {
  const { binding } = env();
  const start = Date.UTC(2026, 0, 1, 12);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  const report = [sample(start, 1), sample(start + 10_000, 2)];
  writer.append('server', report);
  writer.append('server', report);
  // The next report repeats the unacknowledged one ahead of its own samples.
  writer.append('server', [...report, sample(start + 20_000, 3)]);
  assert.deepEqual(writer.openPoints('server', start, start + HOUR_MS).map((point) => point.cpu), [1, 2, 3]);
  // The minute in progress reads as a bucket of its own before it closes.
  assert.deepEqual(writer.openMinutes('server', start, start + HOUR_MS).map((bucket) => bucket.n), [3]);

  // A clock set back is not a resend: the samples after it are new.
  writer.append('server', [sample(start - DAY_MS, 4)]);
  assert.deepEqual(writer.openPoints('server', start - DAY_MS, start + HOUR_MS).map((point) => point.cpu), [4, 1, 2, 3]);
  writer.append('server', [sample(start + 30_000, 5)]);
  assert.deepEqual(writer.openPoints('server', start - DAY_MS, start + HOUR_MS).map((point) => point.cpu), [4, 1, 2, 3, 5]);
});

test('query fills the open day from the Hub minutes and still reports real holes', async () => {
  const liveEnv = env();
  const liveWriter = await seedClosedDays(liveEnv.binding, 5);
  const currentDay = Date.UTC(2026, 0, 6);
  const now = currentDay + 12.5 * HOUR_MS;
  liveWriter.append('server', Array.from({ length: 750 }, (_, minute) => sample(currentDay + minute * 60_000, minute % 100)));
  await liveWriter.tick(now);
  const open = liveWriter.openPoints('server', currentDay + 12 * HOUR_MS, now);
  const minutes = liveWriter.openMinutes('server', currentDay, now);
  const filled = await queryHistory(liveEnv.binding, { id: 'server', hours: 96, now, open, openMinutes: minutes });
  assert.deepEqual(filled.gaps, []);
  assert.equal(filled.points.at(-1)?.n, 5);
  // Without what the Hub holds, the open day is a gap rather than silently missing.
  const bare = await queryHistory(liveEnv.binding, { id: 'server', hours: 96, now });
  assert.deepEqual(bare.gaps, [{ from: currentDay, to: now }]);

  const holeEnv = env();
  const holeWriter = await seedClosedDays(holeEnv.binding, 5);
  const beforeHole = Array.from({ length: 600 }, (_, minute) => sample(currentDay + minute * 60_000, minute % 100));
  const afterHole = Array.from({ length: 30 }, (_, minute) => sample(currentDay + (720 + minute) * 60_000, minute % 100));
  holeWriter.append('server', [...beforeHole, ...afterHole]);
  await holeWriter.tick(now);
  const response = await queryHistory(holeEnv.binding, {
    id: 'server', hours: 96, now,
    open: holeWriter.openPoints('server', currentDay, now),
    openMinutes: holeWriter.openMinutes('server', currentDay, now),
  });
  assert.ok(response.gaps.some((gap) => gap.from === currentDay + 10 * HOUR_MS && gap.to === currentDay + 12 * HOUR_MS));
});

async function seedClosedDays(binding: HistoryEnv, count: number): Promise<HistoryWriter> {
  const writer = createHistoryWriter(binding as HistoryWriterEnv);
  await writer.restore();
  const start = Date.UTC(2026, 0, 1);
  for (let day = 0; day < count; day += 1) {
    const dayStart = start + day * DAY_MS;
    writer.append('server', Array.from({ length: 1_440 }, (_, minute) => sample(dayStart + minute * 60_000, minute % 100)));
    await writer.tick(dayStart + DAY_MS + HOUR_MS);
  }
  return writer;
}

test('a Hub that still wrote D1 checkpoints brings their open samples over once', async () => {
  const { db, binding } = env();
  const hour = utcDayStart(Date.UTC(2026, 0, 4)) + 10 * HOUR_MS;
  const legacy = encodeChunk('checkpoint', [
    { type: 1, ts: hour + 60_000, cpu: 7 },
    { type: 2, ts: hour, cpu: 5 },
    { type: 2, ts: hour + 60_000, cpu: 7 },
  ]);
  db.db.prepare('CREATE TABLE checkpoints (server_id TEXT PRIMARY KEY, ts INTEGER NOT NULL, data BLOB NOT NULL) WITHOUT ROWID').run();
  db.db.prepare('INSERT INTO checkpoints (server_id, ts, data) VALUES (?, ?, ?)').run('server', hour, legacy);

  const writer = createHistoryWriter(binding);
  await writer.restore();
  assert.equal(writer.latest('server')?.metrics.cpu, 7);
  assert.deepEqual(writer.openPoints('server', hour, hour + HOUR_MS).map((point) => point.cpu), [5, 7]);
  assert.equal(writer.openPoints('server', hour - HOUR_MS, hour - 1).length, 0);
});

test('an idle fleet that wakes a fresh Hub for every report keeps each sample', async () => {
  const { db, binding } = env();
  const start = Date.UTC(2026, 11, 5);
  let writer: HistoryWriter = createHistoryWriter(binding);
  await writer.restore();
  for (let minute = 0; minute < 26 * 60; minute += 5) {
    // The Hub was evicted since the last report and starts from its own storage.
    writer = createHistoryWriter(binding);
    await writer.restore();
    writer.append('server', [sample(start + minute * 60_000, minute)]);
    if ((start + minute * 60_000) % HOUR_MS === 0) await writer.tick(start + minute * 60_000 + 1_000);
  }
  await writer.tick(start + 26 * HOUR_MS + 1_000);

  // Every report is one stored sample, so a full day is 288 five-minute buckets of one sample.
  assert.deepEqual(chunkCounts(db), { samples: 312, fiveMinute: { '12-05': 288 }, hourly: {} });
});

test('raw hours go to R2 while the rollups stay in D1, and an R2 rollup is brought back', async () => {
  const bucket = new MemoryR2Bucket();
  const { db, binding } = env(bucket);
  const start = Date.UTC(2026, 0, 1);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(start, 1), sample(start + 60_000, 2)]);
  await writer.tick(start + 2 * HOUR_MS);

  const raw = db.db.prepare('SELECT data, r2_key FROM sample_chunks').get() as { data: Uint8Array; r2_key: string };
  assert.equal(raw.data.length, 0);
  assert.deepEqual([...bucket.objects.keys()], [raw.r2_key]);

  const day = utcDayStart(start);
  const legacyKey = `history/v1/rollup/5m/server/${day}.bin`;
  bucket.objects.set(legacyKey, encodeRollupChunk([{ ts: start, n: 1, cpu: 1 }]));
  db.db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data, r2_key, bytes) VALUES (?, '5m', ?, 1, ?, ?, 573)")
    .run('server', day, new Uint8Array(), legacyKey);
  const restarted = createHistoryWriter(binding);
  await restarted.restore();
  restarted.append('server', [sample(start + 125 * 60_000, 3)]);
  await restarted.tick(start + DAY_MS + HOUR_MS);

  const five = db.db.prepare("SELECT n, length(data) AS bytes, r2_key FROM rollup_chunks WHERE resolution = '5m'").get() as { n: number; bytes: number; r2_key: string | null };
  assert.deepEqual({ n: five.n, inD1: five.bytes > 0, r2: five.r2_key }, { n: 2, inD1: true, r2: null });
  assert.equal(bucket.objects.has(legacyKey), false);

  // The month closes a month later, into D1 as well.
  await restarted.tick(Date.UTC(2026, 1, 2));
  const hourly = db.db.prepare("SELECT length(data) AS bytes, r2_key FROM rollup_chunks WHERE resolution = '1h'").get() as { bytes: number; r2_key: string | null };
  assert.deepEqual({ inD1: hourly.bytes > 0, r2: hourly.r2_key }, { inD1: true, r2: null });
});

test('a chunk whose R2 object is gone is left out of reads instead of failing them', async () => {
  const bucket = new MemoryR2Bucket();
  const { db, binding } = env(bucket);
  const start = Date.UTC(2026, 0, 1, 10);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(start, 1), sample(start + HOUR_MS + 60_000, 2)]);
  await writer.tick(start + 2 * HOUR_MS);
  assert.equal(bucket.objects.size, 2);
  bucket.objects.delete(`history/v1/samples/server/${start}.bin`);

  const history = await queryHistory(binding, { id: 'server', hours: 3, now: start + 2 * HOUR_MS });
  assert.deepEqual(history.points.map((point) => point.cpu), [2]);
  // The hour whose object is gone reads as a gap that ends where the kept hour's data begins.
  assert.ok(history.gaps.some((gap) => gap.from < start && gap.to === start + HOUR_MS + 60_000));
});

test('a lost day is rebuilt even when the object of its earlier chunk is gone', async () => {
  const bucket = new MemoryR2Bucket();
  const { db, binding } = env(bucket);
  const day = Date.UTC(2026, 11, 5);
  const earlier = createHistoryWriter(binding);
  await earlier.restore();
  earlier.append('server', [sample(day, 20)]);
  await earlier.tick(day + 4 * HOUR_MS);
  const lostKey = `history/v1/rollup/5m/server/${day}.bin`;
  db.db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data, r2_key, bytes) VALUES (?, '5m', ?, 1, ?, ?, 573)")
    .run('server', day, new Uint8Array(), lostKey);

  const later = createHistoryWriter({ ...binding, OPEN: new ObjectStorage() } as HistoryWriterEnv);
  await later.restore();
  const report = await later.tick(day + DAY_MS + 6 * HOUR_MS);
  assert.equal(report.repairedDays, 1);
  const five = db.db.prepare("SELECT n, r2_key FROM rollup_chunks WHERE resolution = '5m'").get() as { n: number; r2_key: string | null };
  assert.deepEqual({ n: five.n, r2: five.r2_key }, { n: 1, r2: null });
});
