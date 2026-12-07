import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_RANGES } from '../src/shared/types.ts';
import type { HistoryPoint } from '../src/shared/types.ts';
import {
  HISTORY_POINT_CAPS,
  RAW_STEP_MS,
  findGaps,
  planHistory,
  queryHistory,
} from '../src/storage/tiers.ts';
import type { HistoryLoader, TierAvailability, TierSegment } from '../src/storage/tiers.ts';

const NOW = Date.UTC(2026, 11, 6, 12, 34, 56);
const FULL_AVAILABILITY: TierAvailability = {
  raw: [{ from: NOW - 48 * 3_600_000, to: NOW }],
  '1m': [{ from: NOW - 30 * 86_400_000, to: NOW }],
  '5m': [{ from: NOW - 365 * 86_400_000, to: NOW }],
  '1h': [{ from: NOW - 5 * 365 * 86_400_000, to: NOW }],
};

function sourcePoints(segment: TierSegment): HistoryPoint[] {
  const step = segment.resolution === 'raw' ? 60_000 : segment.step;
  const points: HistoryPoint[] = [];
  for (let ts = Math.ceil(segment.from / step) * step; ts <= segment.to; ts += step) {
    points.push({ ts, n: 1, cpu: 10 + (ts / 3_600_000) % 20, net_in_speed: ts % 100_000 });
  }
  return points;
}

const load: HistoryLoader = async (segment) => sourcePoints(segment);

test('every selectable and legacy range chooses a tier and honours its point cap', async () => {
  const expected: Record<number, string> = {
    0.167: 'raw', 0.5: 'raw', 1: 'raw', 6: 'raw', 12: 'raw', 24: 'raw', 48: 'raw',
    96: '5m', 168: '5m', 720: '5m', 2160: '1h', 8760: '1h', 43800: '1h',
  };
  for (const range of HISTORY_RANGES) {
    const plan = planHistory({ id: 'server', hours: range.hours, now: NOW, availability: FULL_AVAILABILITY });
    assert.equal(plan.resolution, expected[range.hours], range.label);
    const response = await queryHistory(plan, load);
    assert.equal(response.resolution, expected[range.hours], range.label);
    assert.ok(response.points.length <= HISTORY_POINT_CAPS[response.resolution], `${range.label}: ${response.points.length}`);
    assert.ok(response.points.length > 0, range.label);
    assert.deepEqual(response.gaps, [], range.label);
  }
});

test('a range spanning raw and five-minute coverage stitches by timestamp', async () => {
  const hours = 6;
  const availability: TierAvailability = {
    raw: [{ from: NOW - 2 * 3_600_000, to: NOW }],
    '5m': [{ from: NOW - hours * 3_600_000, to: NOW }],
  };
  const plan = planHistory({ id: 'server', hours, now: NOW, availability });
  assert.deepEqual(plan.segments.map((segment) => segment.resolution), ['5m', 'raw']);
  const response = await queryHistory(plan, load);
  assert.equal(response.resolution, 'raw');
  assert.equal(response.step, 300_000);
  assert.deepEqual(response.gaps, []);
  assert.equal(new Set(response.points.map((point) => point.ts)).size, response.points.length);
  assert.equal(response.points.reduce((sum, point) => sum + (point.n ?? 0), 0), 168);
});

test('a hole in coverage is returned as a gap', async () => {
  const hours = 6;
  const from = NOW - hours * 3_600_000;
  const availability: TierAvailability = {
    '5m': [
      { from, to: from + 2 * 3_600_000 },
      { from: from + 4 * 3_600_000, to: NOW },
    ],
  };
  const plan = planHistory({ id: 'server', hours, now: NOW, availability });
  assert.deepEqual(plan.gaps, [{ from: from + 2 * 3_600_000, to: from + 4 * 3_600_000 }]);
  const response = await queryHistory(plan, load);
  assert.deepEqual(response.gaps, plan.gaps);
});

test('raw gap detection tolerates the agent backoff and still finds real holes', () => {
  const points = Array.from({ length: 13 }, (_, index) => ({ ts: index * RAW_STEP_MS }));
  assert.deepEqual(findGaps(points, 0, 12 * RAW_STEP_MS, RAW_STEP_MS), []);
  assert.deepEqual(findGaps(points.filter((_, index) => index < 3 || index > 11), 0, 12 * RAW_STEP_MS, RAW_STEP_MS), [
    { from: 80_000, to: 120_000 },
  ]);
});

test('raw downsampling keeps a spike instead of sampling every Nth point', async () => {
  const hours = 1;
  const plan = planHistory({ id: 'server', hours, now: NOW, availability: FULL_AVAILABILITY });
  const spikeLoader: HistoryLoader = async (segment) => {
    const points = sourcePoints(segment);
    points[30] = { ts: points[30]!.ts, n: 1, cpu: 999 };
    return points;
  };
  const response = await queryHistory(plan, spikeLoader);
  assert.equal(Math.max(...response.points.map((point) => point.cpu_max ?? 0)), 999);
  assert.equal(plan.step, RAW_STEP_MS);
});
