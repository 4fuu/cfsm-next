import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROBE_KEYS } from '../src/shared/types.ts';
import type { HistoryPoint, Sample } from '../src/shared/types.ts';
import type { StoredSample } from '../src/storage/codec.ts';
import {
  CHUNK_VERSION,
  decodeChunk,
  decodeRollupChunk,
  describeChunk,
  encodeChunk,
  encodeRollupChunk,
  sampleFromRecord,
  sampleRecord,
  utcMonthStart,
} from '../src/storage/codec.ts';

const LEGACY_SAMPLE_V2 = 'AvoA3QAnAQABAAAABQAAAAECBQAIAAIBDQAEAAMGEQAYAAQBKQAEAAUBLQAEAAYCMQAIAAcCOQAIAAgBQQAEAAkBRQAEAAoBSQAEAAsBTQAEAAwBUQAEAA0BVQAEAA4BWQAEAA8BXQAEABABYQAEABEBZQAEABIBaQAEABMBbQAEABQFcQAEABUFdQAEABYFeQAEABcGfQAgABgBnQAEABkBoQAEABoBpQAEABsBqQAEABwBrQAEAB0BsQAEAB4BtQAEAB8BuQAEACABvQAEACEBwQAEACIBxQAEACMByQAEACQBzQAEACUB0QAEACYB1QAEACcB2QAEAIcZgAEAAACgmrMkekIAAEhBMC4xMCAwLjIwIDAuMzAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARAAAgEQAAAAAAAAAAAAAoEEAAMhCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABZDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function randomSource(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomSample(ts: number, random: () => number): StoredSample {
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
    cpu_cores: 4,
    cpu_info: 'AMD EPYC 7K62 48-Core Processor',
    gpu_info: [{ id: 'gpu-0', name: 'Test GPU', info: 1, mem_used: 128, mem_total: 256 }],
    arch: 'amd64',
    os: 'Ubuntu 26.04.1 LTS',
    kernel_version: '7.0.0-44-generic',
    ip_v4: '192.0.2.10',
    ip_v6: '2001:db8::10',
  };
  for (const key of PROBE_KEYS) {
    const value = random();
    metrics[`ping_${key}`] = value < 0.1 ? false : value < 0.2 ? null : Math.round(random() * 500);
    metrics[`loss_${key}`] = value < 0.1 ? false : value < 0.2 ? null : Math.round(random() * 100);
  }
  return { ts, metrics, agentVersion: 'v1.1.4' };
}

function compareSample(actual: StoredSample, expected: StoredSample): void {
  assert.equal(actual.ts, expected.ts);
  assert.equal(actual.metrics.load_avg, expected.metrics.load_avg);
  assert.equal(actual.metrics.boot_time, expected.metrics.boot_time);
  assert.ok(Math.abs(Number(actual.metrics.net_rx) - Number(expected.metrics.net_rx)) < 0.01);
  assert.ok(Math.abs(Number(actual.metrics.cpu) - Number(expected.metrics.cpu)) < 0.001);
  assert.equal(actual.agentVersion, expected.agentVersion);
  assert.equal(actual.metrics.cpu_cores, expected.metrics.cpu_cores);
  assert.equal(actual.metrics.cpu_info, expected.metrics.cpu_info);
  assert.deepEqual(actual.metrics.gpu_info, expected.metrics.gpu_info);
  assert.equal(actual.metrics.arch, expected.metrics.arch);
  assert.equal(actual.metrics.os, expected.metrics.os);
  assert.equal(actual.metrics.kernel_version, expected.metrics.kernel_version);
  assert.equal(actual.metrics.ip_v4, expected.metrics.ip_v4);
  assert.equal(actual.metrics.ip_v6, expected.metrics.ip_v6);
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

test('sample chunks written by version 2 still decode', () => {
  const bytes = Buffer.from(LEGACY_SAMPLE_V2, 'base64');
  assert.equal(bytes[0], 2);
  const decoded = sampleFromRecord(decodeChunk('samples', bytes)[0]!);
  assert.equal(decoded.ts, Date.UTC(2026, 11, 6, 12));
  assert.equal(decoded.metrics.cpu, 12.5);
  assert.equal(decoded.metrics.ram_total, 1_024);
  assert.equal(decoded.metrics.disk_total, 100);
  assert.equal(decoded.metrics.os, undefined);
  assert.equal(decoded.agentVersion, undefined);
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

test('UTC month starts ignore the day and time', () => {
  assert.equal(utcMonthStart(Date.UTC(2026, 11, 6, 23, 59)), Date.UTC(2026, 11, 1));
  assert.throws(() => utcMonthStart(Number.NaN), /must be finite/);
});
