import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaChart, barHistogram, latencyStrip, lineChart, niceScale } from '../src/render/charts.ts';

const points = [
  { ts: 0, value: 0 },
  { ts: 60_000, value: 50 },
  { ts: 120_000, value: 100 },
];

test('chart output is deterministic', () => {
  const series = [{ key: 'cpu', label: 'CPU', points }];
  assert.equal(lineChart(series), lineChart(series));
  assert.equal(areaChart(series), areaChart(series));
});

test('nice scale contains the data and has ordered ticks', () => {
  const scale = niceScale(12, 98, 4);
  assert.ok(scale.min <= 12);
  assert.ok(scale.max >= 98);
  assert.ok(scale.max > scale.min);
  assert.deepEqual(scale.ticks, [...scale.ticks].sort((a, b) => a - b));
  assert.equal(scale.ticks[0], scale.min);
  assert.equal(scale.ticks.at(-1), scale.max);
});

test('line chart maps values to the declared plot scales', () => {
  const svg = lineChart([{ key: 'v', label: 'V', points }], { width: 200, height: 100, min: 0, max: 100, directLabels: false });
  assert.match(svg, /M48\.00 68\.00/);
  assert.match(svg, /L184\.00 16\.00/);
  assert.match(svg, /viewBox="0 0 200 100"/);
});

test('explicit gaps break the line instead of bridging missing data', () => {
  const svg = lineChart([{ key: 'v', label: 'V', points }], {
    gaps: [{ from: 60_000, to: 60_000 }],
    directLabels: false,
  });
  assert.equal((svg.match(/class="line"/g) ?? []).length, 2);
  assert.doesNotMatch(svg, /L104\.00 42\.00 L160\.00 16\.00/);
});

test('missing intervals also break the line', () => {
  const svg = lineChart([{ key: 'v', label: 'V', points: [points[0]!, points[2]!] }], {
    step: 60_000,
    directLabels: false,
  });
  assert.equal((svg.match(/class="line"/g) ?? []).length, 2);
});

test('empty chart input renders an explicit empty state', () => {
  const svg = lineChart([], { title: 'Empty' });
  assert.match(svg, /No data/);
  assert.doesNotMatch(svg, /class="line"/);
  assert.match(svg, /aria-label="Empty"/);
});

test('area chart closes each filled segment', () => {
  const svg = areaChart([{ key: 'v', label: 'V', points }], { directLabels: false });
  assert.match(svg, /class="area"/);
  assert.match(svg, / Z"/);
});

test('latency strip preserves false, null, and numeric probe states', () => {
  const svg = latencyStrip([
    { ts: 0, ct: 10, cu: null, cm: false },
    { ts: 1, ct: 200, cu: 20, cm: false },
  ], ['ct', 'cu', 'cm'], { ct: 'CT', cu: 'CU', cm: 'CM', bd: 'BGP', node_1: 'N1', node_2: 'N2', node_3: 'N3', node_4: 'N4' });
  assert.match(svg, /strip-gap/);
  assert.match(svg, /strip-cell online/);
  assert.match(svg, /strip-cell accent/);
  assert.doesNotMatch(svg, />CM</);
});

test('bar histogram renders bars, omits gaps, and handles empty input', () => {
  const svg = barHistogram([{ key: 'r', label: 'Read', values: [0, 10, null] }], { times: [0, 1, 2], title: 'Disk' });
  assert.equal((svg.match(/class="bar"/g) ?? []).length, 2);
  const gapped = barHistogram([{ key: 'r', label: 'Read', values: [10, 20, 30] }], { times: [0, 1, 2], gaps: [{ from: 1, to: 1 }], title: 'Disk' });
  assert.equal((gapped.match(/class="bar"/g) ?? []).length, 2);
  assert.match(barHistogram([], { times: [], title: 'Disk' }), /No data/);
});
