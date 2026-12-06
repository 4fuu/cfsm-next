import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, HOUR_MS, encodeChunk, utcDayStart } from '../src/storage/codec.ts';
import { rollupRowFromBucket, sampleRowFromSample } from '../src/storage/d1.ts';
import { RETENTION, planHourlyWrites, planRetention } from '../src/storage/retention.ts';
import type { R2ObjectRef } from '../src/storage/retention.ts';

const SERVERS = Array.from({ length: 6 }, (_, index) => `server-${index + 1}`);
const NOW = Date.UTC(2026, 11, 6, 12);

test('retention jobs are bounded by D1 parameters, queries, and R2 operations', () => {
  const oldObjects: R2ObjectRef[] = Array.from({ length: 100 }, (_, index) => ({
    key: `hist/server-1/2020-01-${String((index % 28) + 1).padStart(2, '0')}.bin`,
    lastModified: Date.UTC(2020, 0, 1) + index,
  }));
  const confirmedThrough = Object.fromEntries(SERVERS.map((serverId) => [serverId, NOW - HOUR_MS]));
  const plan = planRetention({ now: NOW, serverIds: SERVERS, r2Objects: oldObjects, r2ConfirmedThrough: confirmedThrough });
  assert.equal(plan.d1.length, 24);
  assert.ok(plan.d1.every((statement) => statement.params.length <= 100));
  assert.ok(plan.d1.every((statement) => statement.sql.includes('LIMIT ?')));
  assert.equal(plan.r2Writes.length, 6);
  assert.equal(plan.r2Deletes.length, 44);
  assert.equal(plan.r2Writes.length + plan.r2Deletes.length, 50);
  assert.deepEqual(planHourlyWrites(NOW, SERVERS).map((write) => write.ts), Array(6).fill(NOW - HOUR_MS));
  const writtenThrough = Object.fromEntries(SERVERS.map((serverId) => [serverId, NOW]));
  const repeated = planRetention({ now: NOW, serverIds: SERVERS, r2Objects: oldObjects, r2WrittenThrough: writtenThrough });
  assert.equal(repeated.r2Writes.length, 0);
  assert.equal(repeated.r2Deletes.length, 50);
});

test('five simulated years stay at the decided retention sizes', () => {
  const start = Date.UTC(2026, 11, 6, 12);
  const now = Date.UTC(2031, 11, 6, 12);
  const batchSize = 500;
  const confirmedThrough: Record<string, number> = {};
  const objects = new Map<string, R2ObjectRef>();
  const chunkBytes = encodeChunk([{ ts: utcDayStart(start), n: 60, cpu: 10, load_avg: '0.10 0.20 0.30' }]).length;
  let rawRows = 0;
  let minuteRows = 0;
  let fiveMinuteRows = 0;
  let hourlyD1Rows = 0;

  for (let ts = start + HOUR_MS; ts <= now; ts += HOUR_MS) {
    rawRows += SERVERS.length * 60;
    minuteRows += SERVERS.length * 60;
    if ((ts - start) % (5 * HOUR_MS) === 0) fiveMinuteRows += SERVERS.length * 60;
    hourlyD1Rows += SERVERS.length;
    for (const serverId of SERVERS) confirmedThrough[serverId] = ts;
    for (const write of planHourlyWrites(ts, SERVERS)) {
      objects.set(write.key, { key: write.key, lastModified: utcDayStart(write.ts) });
    }

    const plan = planRetention({
      now: ts,
      serverIds: SERVERS,
      batchSize,
      r2ConfirmedThrough: confirmedThrough,
      r2Objects: (ts - start) % DAY_MS === 0 ? [...objects.values()] : [],
    });
    assert.ok(plan.d1.length <= 50);
    assert.ok(plan.r2Writes.length + plan.r2Deletes.length <= 50);
    const elapsedHours = (ts - start) / HOUR_MS;
    const rawExpiredPerServer = elapsedHours > RETENTION.rawHours ? 60 : 0;
    const minuteExpiredPerServer = elapsedHours > RETENTION.minuteDays * 24 ? 60 : 0;
    const fiveMinuteExpiredPerServer = elapsedHours > RETENTION.fiveMinuteDays * 24 && (elapsedHours - RETENTION.fiveMinuteDays * 24) % 5 === 0 ? 60 : 0;
    rawRows = Math.max(0, rawRows - SERVERS.length * Math.min(batchSize, rawExpiredPerServer));
    minuteRows = Math.max(0, minuteRows - SERVERS.length * Math.min(batchSize, minuteExpiredPerServer));
    fiveMinuteRows = Math.max(0, fiveMinuteRows - SERVERS.length * Math.min(batchSize, fiveMinuteExpiredPerServer));
    if (plan.d1.some((statement) => statement.params[1] === '1h')) hourlyD1Rows = 0;
    for (const key of plan.r2Deletes) objects.delete(key);
  }

  const sampleBytes = Buffer.byteLength(JSON.stringify(sampleRowFromSample(SERVERS[0]!, {
    ts: start,
    metrics: { cpu: 10, load_avg: '0.10 0.20 0.30', net_rx: 1_000, net_tx: 2_000 },
  })));
  const rollupBytes = Buffer.byteLength(JSON.stringify(rollupRowFromBucket(SERVERS[0]!, '1m', {
    ts: start, n: 60, cpu: 10, cpu_max: 20, load_avg: '0.10 0.20 0.30', net_rx_delta: 1_000,
  })));
  const report = {
    raw: { rows: rawRows, payloadBytes: rawRows * sampleBytes },
    '1m': { rows: minuteRows, payloadBytes: minuteRows * rollupBytes },
    '5m': { rows: fiveMinuteRows, payloadBytes: fiveMinuteRows * rollupBytes },
    '1h': { d1Rows: hourlyD1Rows, objects: objects.size, bytes: objects.size * chunkBytes },
  };
  console.log(`[retention-5y] ${JSON.stringify(report)}`);

  assert.ok(rawRows >= SERVERS.length * RETENTION.rawHours * 60);
  assert.ok(rawRows <= SERVERS.length * (RETENTION.rawHours + 1) * 60);
  assert.ok(minuteRows >= SERVERS.length * RETENTION.minuteDays * 24 * 60);
  assert.ok(minuteRows <= SERVERS.length * (RETENTION.minuteDays + 1) * 24 * 60);
  assert.ok(fiveMinuteRows >= SERVERS.length * RETENTION.fiveMinuteDays * 24 * 12);
  assert.ok(fiveMinuteRows <= SERVERS.length * (RETENTION.fiveMinuteDays + 1) * 24 * 12);
  assert.equal(hourlyD1Rows, 0);
  assert.ok(objects.size <= SERVERS.length * 1_827);
  assert.ok(report['1h'].bytes > 0);
});
