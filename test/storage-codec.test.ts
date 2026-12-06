import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROBE_KEYS } from '../src/shared/types.ts';
import type { HistoryPoint, Sample } from '../src/shared/types.ts';
import {
  CHUNK_VERSION,
  chunkKey,
  decodeChunk,
  decodeRollupChunk,
  describeChunk,
  encodeChunk,
  encodeRollupChunk,
  monthKey,
  sampleFromRecord,
  sampleRecord,
} from '../src/storage/codec.ts';

function randomSource(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomSample(ts: number, random: () => number): Sample {
  const metrics: Sample['metrics'] = {
    cpu: random() * 100,
    load_avg: `${random().toFixed(2)} ${random().toFixed(2)} ${random().toFixed(2)}`,
    net_in_speed: random() * 1_000_000,
    net_out_speed: random() * 1_000_000,
    net_rx: Math.floor(random() * 1e12),
    net_tx: Math.floor(random() * 1e12),
    ram_used: random() * 10_000,
    ram_total: 16_384,
    swap_used: random() * 1_000,
    swap_total: 4_096,
    disk_used: random() * 100_000,
    disk_total: 200_000,
    disk: { read_bps: random() * 1e6, write_bps: random() * 1e6, read_iops: random() * 100, write_iops: random() * 100, await_ms: random() * 10, util: random() * 100 },
    processes: Math.floor(random() * 1_000),
    tcp_conn: Math.floor(random() * 1_000),
    udp_conn: Math.floor(random() * 100),
    boot_time: String(Math.floor(random() * 1e12)),
  };
  for (const key of PROBE_KEYS) {
    const value = random();
    metrics[`ping_${key}`] = value < 0.1 ? false : value < 0.2 ? null : Math.round(random() * 500);
    metrics[`loss_${key}`] = value < 0.1 ? false : value < 0.2 ? null : Math.round(random() * 100);
  }
  return { ts, metrics };
}

function compareSample(actual: Sample, expected: Sample): void {
  assert.equal(actual.ts, expected.ts);
  assert.equal(actual.metrics.load_avg, expected.metrics.load_avg);
  assert.equal(actual.metrics.boot_time, expected.metrics.boot_time);
  assert.ok(Math.abs(Number(actual.metrics.net_rx) - Number(expected.metrics.net_rx)) < 0.01);
  assert.ok(Math.abs(Number(actual.metrics.cpu) - Number(expected.metrics.cpu)) < 0.001);
  for (const key of PROBE_KEYS) {
    assert.deepEqual(actual.metrics[`ping_${key}`], expected.metrics[`ping_${key}`]);
    assert.deepEqual(actual.metrics[`loss_${key}`], expected.metrics[`loss_${key}`]);
  }
}

test('sample chunks round-trip random data and all eight probes', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const random = randomSource(seed);
    const samples = Array.from({ length: 60 }, (_, index) => randomSample(Date.UTC(2026, 0, 1) + index * 10_000, random));
    const encoded = encodeChunk('samples', samples.map(sampleRecord));
    const decoded = decodeChunk('samples', encoded).map(sampleFromRecord);
    assert.equal(encoded[0], CHUNK_VERSION);
    assert.equal(decoded.length, samples.length);
    for (let index = 0; index < samples.length; index += 1) compareSample(decoded[index]!, samples[index]!);
    assert.ok(describeChunk(encoded).fields.some((field) => field.name === 'ping_node_4' && field.type === 'f32'));
  }
});

test('rollup chunks carry counts, maxima, loss, and nullable probes', () => {
  const random = randomSource(9);
  const points: HistoryPoint[] = Array.from({ length: 24 }, (_, hour) => {
    const point: HistoryPoint = { ts: Date.UTC(2026, 0, 1) + hour * 3_600_000, n: 60, cpu: random() * 100, cpu_max: random() * 100, load_avg: '0.10 0.20 0.30' };
    for (const key of PROBE_KEYS) {
      point[`ping_${key}`] = random() < 0.2 ? null : random() * 500;
      point[`loss_${key}`] = random() * 100;
    }
    return point;
  });
  const decoded = decodeRollupChunk(encodeRollupChunk(points));
  assert.equal(decoded.length, points.length);
  assert.equal(decoded[0]!.ping_node_4, points[0]!.ping_node_4 === null ? null : Math.fround(points[0]!.ping_node_4!));
  assert.equal(decoded[0]!.loss_node_4, Math.fround(points[0]!.loss_node_4!));
});

test('chunk codec rejects a version mismatch and a truncated object', () => {
  const encoded = encodeChunk('samples', [sampleRecord(randomSample(Date.UTC(2026, 0, 1), randomSource(7)))]);
  const wrongVersion = encoded.slice();
  wrongVersion[0] = CHUNK_VERSION + 1;
  assert.throws(() => decodeChunk('samples', wrongVersion), /unsupported chunk version/);
  assert.throws(() => decodeChunk('samples', encoded.subarray(0, encoded.length - 1)), /truncated chunk/);
});

test('chunk keys use UTC days and months and reject path separators', () => {
  assert.equal(chunkKey('server-1', Date.UTC(2026, 11, 6, 23, 59)), 'hist/server-1/2026-12-06.bin');
  assert.equal(monthKey('server-1', Date.UTC(2026, 11, 6)), 'hist/server-1/2026-12.bin');
  assert.throws(() => chunkKey('a/b', Date.now()), /cannot contain/);
});
