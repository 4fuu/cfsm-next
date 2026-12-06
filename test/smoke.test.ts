import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE_SERVERS, fixtureHistory } from './fixtures.ts';

test('fixtures load and carry the live payload shape', () => {
  assert.equal(FIXTURE_SERVERS.length, 5);
  const s = FIXTURE_SERVERS[0]!;
  assert.ok(s.id && s.name && Array.isArray(s.ping) && Array.isArray(s.loss));
  assert.equal(typeof s.ping_ct, 'number');
  assert.equal(typeof s.loss_ct, 'number');
});

test('fixture history is deterministic', () => {
  const a = fixtureHistory('abc', 1, 60_000);
  const b = fixtureHistory('abc', 1, 60_000);
  assert.deepEqual(a, b);
  assert.equal(a.points.length, 61);
});
