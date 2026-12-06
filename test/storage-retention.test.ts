import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, encodeChunk, encodeRollupChunk, sampleRecord, utcDayStart } from '../src/storage/codec.ts';
import { RETENTION, planRetention } from '../src/storage/retention.ts';
import type { R2ObjectRef } from '../src/storage/retention.ts';

const SERVERS = Array.from({ length: 6 }, (_, index) => `server-${index + 1}`);
const NOW = Date.UTC(2026, 11, 6, 12);

function bucket(ts: number) {
  return { ts, n: 60, cpu: 10, cpu_max: 20, load_avg: '0.10 0.20 0.30', net_rx_delta: 1_000 };
}

test('retention jobs delete bounded chunk rows and expired R2 objects', () => {
  const objects: R2ObjectRef[] = Array.from({ length: 100 }, (_, index) => ({
    key: `hist/server-1/2020-01-${String((index % 28) + 1).padStart(2, '0')}.bin`,
    lastModified: Date.UTC(2020, 0, 1) + index,
  }));
  const confirmedThrough = Object.fromEntries(SERVERS.map((serverId) => [serverId, NOW]));
  const plan = planRetention({ now: NOW, serverIds: SERVERS, r2Objects: objects, r2ConfirmedThrough: confirmedThrough });
  assert.equal(plan.d1.length, 8);
  assert.ok(plan.d1.every((statement) => statement.params.length <= 100));
  assert.ok(plan.d1.every((statement) => statement.sql.includes('LIMIT ?')));
  assert.equal(plan.r2Deletes.length, 50);
});

test('five simulated years stay at the chunk retention sizes', () => {
  const start = Date.UTC(2026, 11, 6);
  const now = Date.UTC(2031, 11, 6);
  const sampleBytes = encodeChunk('samples', Array.from({ length: 60 }, (_, index) => sampleRecord({ ts: start + index * 60_000, metrics: { cpu: 10, load_avg: '0.10 0.20 0.30', net_rx: 1_000 + index } }))).length;
  const fiveMinuteBytes = encodeRollupChunk(Array.from({ length: 288 }, (_, index) => bucket(start + index * 300_000))).length;
  const dailyBytes = encodeRollupChunk(Array.from({ length: 24 }, (_, index) => bucket(start + index * 3_600_000))).length;
  const monthlyBytes = encodeRollupChunk(Array.from({ length: 744 }, (_, index) => bucket(start + index * 3_600_000))).length;
  let rawRows = 0;
  let fiveMinuteRows = 0;
  let temporaryHourlyRows = 0;
  const dailyObjects = new Map<string, R2ObjectRef>();
  const monthlyObjects = new Map<string, R2ObjectRef>();
  const confirmedThrough = Object.fromEntries(SERVERS.map((serverId) => [serverId, 0]));

  for (let day = start; day < now; day += DAY_MS) {
    rawRows += SERVERS.length * 24;
    fiveMinuteRows += SERVERS.length;
    temporaryHourlyRows += SERVERS.length;
    for (const serverId of SERVERS) {
      confirmedThrough[serverId] = day + DAY_MS;
      dailyObjects.set(`hist/${serverId}/${new Date(day).toISOString().slice(0, 10)}.bin`, { key: `hist/${serverId}/${new Date(day).toISOString().slice(0, 10)}.bin`, lastModified: day });
    }
    const date = new Date(day);
    if (date.getUTCDate() === 1) {
      for (const serverId of SERVERS) {
        const key = `hist/${serverId}/${date.toISOString().slice(0, 7)}.bin`;
        monthlyObjects.set(key, { key, lastModified: day });
      }
    }
    const plan = planRetention({ now: day + DAY_MS, serverIds: SERVERS, r2ConfirmedThrough: confirmedThrough, r2Objects: [...dailyObjects.values(), ...monthlyObjects.values()] });
    const rawExpiredPerServer = day + DAY_MS - start > RETENTION.rawHours * 3_600_000 ? 24 : 0;
    rawRows = Math.max(0, rawRows - SERVERS.length * Math.min(500, rawExpiredPerServer));
    fiveMinuteRows = Math.max(0, fiveMinuteRows - SERVERS.length * Math.min(500, day + DAY_MS - start > RETENTION.fiveMinuteDays * DAY_MS ? 1 : 0));
    if (plan.d1.some((statement) => statement.sql.includes("resolution = '1h'"))) temporaryHourlyRows = 0;
    for (const key of plan.r2Deletes) {
      dailyObjects.delete(key);
      monthlyObjects.delete(key);
    }
  }

  const report = {
    raw: { rows: rawRows, bytes: rawRows * sampleBytes },
    '5m': { rows: fiveMinuteRows, bytes: fiveMinuteRows * fiveMinuteBytes },
    '1h': { temporaryD1Rows: temporaryHourlyRows, dailyObjects: dailyObjects.size, monthlyObjects: monthlyObjects.size, bytes: dailyObjects.size * dailyBytes + monthlyObjects.size * monthlyBytes },
  };
  console.log(`[retention-5y] ${JSON.stringify(report)}`);
  assert.equal(rawRows, SERVERS.length * RETENTION.rawHours);
  assert.ok(fiveMinuteRows >= SERVERS.length * RETENTION.fiveMinuteDays);
  assert.ok(fiveMinuteRows <= SERVERS.length * (RETENTION.fiveMinuteDays + 1));
  assert.equal(temporaryHourlyRows, 0);
  assert.ok(dailyObjects.size <= SERVERS.length * 366);
  assert.ok(monthlyObjects.size <= SERVERS.length * 61);
});
