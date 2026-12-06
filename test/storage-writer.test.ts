import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { DAY_MS, HOUR_MS, decodeRollupChunk } from '../src/storage/codec.ts';
import { HISTORY_SCHEMA_SQL } from '../src/storage/d1.ts';
import { createHistoryWriter, queryHistory } from '../src/storage/api.ts';
import type { HistoryEnv, HistoryWriter } from '../src/storage/api.ts';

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

function env() {
  const db = new D1Adapter();
  return { db, binding: { DB: db } as unknown as HistoryEnv };
}

function sample(ts: number, cpu: number) {
  return { ts, metrics: { cpu, load_avg: '0.10 0.20 0.30', net_rx: 1_000 + ts / 1_000, net_tx: 2_000 + ts / 1_000, boot_time: 'boot' } };
}

test('append is memory-only and checkpoints restore the open hour', async () => {
  const { db, binding } = env();
  const now = Date.UTC(2026, 0, 1, 12);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  writer.append('server', [sample(now, 1), sample(now + 60_000, 2)]);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get() as { n: number }).n, 0);
  await writer.tick(now);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get() as { n: number }).n, 1);
  await writer.append('server', [sample(now + 120_000, 3)]);
  await writer.tick(now + 9 * 60_000);
  assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get() as { n: number }).n, 1);
  await writer.tick(now + 10 * 60_000);
  assert.equal((db.db.prepare('SELECT ts FROM checkpoints').get() as { ts: number }).ts, now + 10 * 60_000);
  const restarted = createHistoryWriter(binding);
  await restarted.restore();
  assert.equal(restarted.latest('server')?.metrics.cpu, 3);
  const open = restarted.openPoints('server', now, now + 3_600_000);
  assert.deepEqual(open.map((point) => point.cpu), [1, 2, 3]);
  const history = await queryHistory(binding, { id: 'server', hours: 1, now: now + 10 * 60_000, open });
  assert.equal(history.resolution, 'raw');
  assert.deepEqual(history.points.map((point) => point.cpu), [1, 2, 3]);
});

test('tick keeps the open hourly month in the checkpoint', async () => {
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
  assert.equal(history.points[0]?.n, 1_440);
});

test('a closed month is one hourly D1 row and serves ranges longer than a year', async () => {
  const { db, binding } = env();
  const start = Date.UTC(2026, 0, 1);
  const writer = createHistoryWriter(binding);
  await writer.restore();
  const samples = Array.from({ length: 31 * 1_440 }, (_, index) => sample(start + index * 60_000, index % 100));
  writer.append('server', samples);
  await writer.tick(Date.UTC(2026, 1, 1));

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

async function seedClosedDays(binding: HistoryEnv, count: number): Promise<HistoryWriter> {
  const writer = createHistoryWriter(binding);
  await writer.restore();
  const start = Date.UTC(2026, 0, 1);
  for (let day = 0; day < count; day += 1) {
    const dayStart = start + day * DAY_MS;
    writer.append('server', Array.from({ length: 1_440 }, (_, minute) => sample(dayStart + minute * 60_000, minute % 100)));
    await writer.tick(dayStart + DAY_MS + HOUR_MS);
  }
  return writer;
}

test('query fills the current day from checkpoints and still reports real holes', async () => {
  const liveEnv = env();
  const liveWriter = await seedClosedDays(liveEnv.binding, 5);
  const currentDay = Date.UTC(2026, 0, 6);
  const now = currentDay + 12.5 * HOUR_MS;
  liveWriter.append('server', Array.from({ length: 750 }, (_, minute) => sample(currentDay + minute * 60_000, minute % 100)));
  await liveWriter.tick(now);
  const open = liveWriter.openPoints('server', currentDay + 12 * HOUR_MS, now);
  for (const supplied of [open, undefined]) {
    const response = await queryHistory(liveEnv.binding, { id: 'server', hours: 96, now, open: supplied });
    assert.deepEqual(response.gaps, []);
    assert.equal(response.points.at(-1)?.n, 5);
  }

  const holeEnv = env();
  const holeWriter = await seedClosedDays(holeEnv.binding, 5);
  const beforeHole = Array.from({ length: 600 }, (_, minute) => sample(currentDay + minute * 60_000, minute % 100));
  const afterHole = Array.from({ length: 30 }, (_, minute) => sample(currentDay + (720 + minute) * 60_000, minute % 100));
  holeWriter.append('server', [...beforeHole, ...afterHole]);
  await holeWriter.tick(now);
  const response = await queryHistory(holeEnv.binding, { id: 'server', hours: 96, now });
  assert.ok(response.gaps.some((gap) => gap.from === currentDay + 10 * HOUR_MS && gap.to === currentDay + 12 * HOUR_MS));
});
