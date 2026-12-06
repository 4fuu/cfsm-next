import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHUNK_FIELDS,
  CHUNK_VERSION,
  chunkKey,
  decodeChunk,
  describeChunk,
  encodeChunk,
} from '../src/storage/codec.ts';
import type { HistoryPoint } from '../src/shared/types.ts';

function randomSource(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomPoint(ts: number, random: () => number): HistoryPoint {
  const point: Record<string, unknown> = { ts, n: 1 + Math.floor(random() * 600) };
  for (const field of CHUNK_FIELDS) {
    if (field.name === 'n') continue;
    if (random() < 0.2) continue;
    if (field.type === 'utf8') {
      point.load_avg = `${random().toFixed(2)} ${random().toFixed(2)} ${random().toFixed(2)}`;
    } else if (field.name.startsWith('ping_') || field.name.startsWith('loss_')) {
      point[field.name] = random() < 0.15 ? null : random() * 1_000;
    } else {
      point[field.name] = (random() - 0.5) * 1_000_000_000;
    }
  }
  return point as unknown as HistoryPoint;
}

test('chunk codec round-trips random hourly data and preserves omitted fields', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const random = randomSource(seed);
    const day = Date.UTC(2024, 1, 29);
    const points = Array.from({ length: 24 }, (_, hour) => randomPoint(day + hour * 3_600_000, random));
    const encoded = encodeChunk(points);
    assert.equal(encoded[0], CHUNK_VERSION);
    assert.deepEqual(decodeChunk(encoded), points);
    assert.equal(describeChunk(encoded).length, CHUNK_FIELDS.length);
    assert.ok(describeChunk(encoded).some((field) => field.name === 'load_avg' && field.type === 'utf8'));
  }
});

test('chunk codec rejects a version mismatch and a truncated object', () => {
  const point = randomPoint(Date.UTC(2026, 0, 1), randomSource(7));
  const encoded = encodeChunk([point]);
  const wrongVersion = encoded.slice();
  wrongVersion[0] = CHUNK_VERSION + 1;
  assert.throws(() => decodeChunk(wrongVersion), /unsupported chunk version/);
  assert.throws(() => decodeChunk(encoded.subarray(0, encoded.length - 1)), /truncated chunk/);
});

test('chunk keys use the UTC day and reject path separators', () => {
  assert.equal(chunkKey('server-1', Date.UTC(2026, 11, 6, 23, 59)), 'hist/server-1/2026-12-06.bin');
  assert.throws(() => chunkKey('a/b', Date.now()), /cannot contain/);
});
