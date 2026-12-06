import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROBE_KEYS } from '../src/shared/types.ts';
import type { HistoryPoint, Metrics, Sample } from '../src/shared/types.ts';
import { RESOLUTION_STEPS, downsample, rollup } from '../src/storage/rollup.ts';
import type { RollupBucket, RollupResolution } from '../src/storage/rollup.ts';

function randomSource(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function num(value: unknown): number | undefined {
  if (value === undefined || value === null || value === false || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function reference(samples: Sample[], resolution: RollupResolution): HistoryPoint[] {
  const step = RESOLUTION_STEPS[resolution];
  const ordered = [...samples].sort((a, b) => a.ts - b.ts);
  const groups = new Map<number, Sample[]>();
  for (const sample of ordered) {
    const ts = Math.floor(sample.ts / step) * step;
    const group = groups.get(ts) ?? [];
    group.push(sample);
    groups.set(ts, group);
  }
  const deltas = new Map<Sample, { rx: number; tx: number }>();
  for (let index = 0; index < ordered.length; index += 1) {
    const sample = ordered[index]!;
    const previous = ordered[index - 1];
    const rx = num(sample.metrics.net_rx);
    const tx = num(sample.metrics.net_tx);
    const sameBoot = previous && String(previous.metrics.boot_time ?? '') === String(sample.metrics.boot_time ?? '');
    const previousRx = previous ? num(previous.metrics.net_rx) : undefined;
    const previousTx = previous ? num(previous.metrics.net_tx) : undefined;
    deltas.set(sample, {
      rx: sameBoot && rx !== undefined && previousRx !== undefined && rx >= previousRx ? rx - previousRx : 0,
      tx: sameBoot && tx !== undefined && previousTx !== undefined && tx >= previousTx ? tx - previousTx : 0,
    });
  }

  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([ts, group]) => {
    const point: Record<string, unknown> = { ts, n: group.length };
    const averages: Array<[keyof HistoryPoint, keyof Metrics]> = [
      ['cpu', 'cpu'], ['ram_used', 'ram_used'], ['swap_used', 'swap_used'], ['disk_used', 'disk_used'],
      ['net_in_speed', 'net_in_speed'], ['net_out_speed', 'net_out_speed'], ['processes', 'processes'],
      ['tcp_conn', 'tcp_conn'], ['udp_conn', 'udp_conn'],
    ];
    for (const [target, source] of averages) {
      const values = group.map((sample) => num(sample.metrics[source])).filter((value): value is number => value !== undefined);
      if (values.length) point[target] = values.reduce((sum, value) => sum + value, 0) / values.length;
    }
    const maxima: Array<[keyof HistoryPoint, keyof Metrics]> = [
      ['cpu_max', 'cpu'], ['ram_used_max', 'ram_used'],
      ['net_in_speed_max', 'net_in_speed'], ['net_out_speed_max', 'net_out_speed'],
    ];
    for (const [target, source] of maxima) {
      const values = group.map((sample) => num(sample.metrics[source])).filter((value): value is number => value !== undefined);
      if (values.length) point[target] = Math.max(...values);
    }
    for (const key of ['util', 'read_bps', 'write_bps', 'read_iops', 'write_iops', 'await_ms'] as const) {
      const values = group.map((sample) => num(sample.metrics.disk?.[key])).filter((value): value is number => value !== undefined);
      if (values.length) point[`disk_${key}`] = values.reduce((sum, value) => sum + value, 0) / values.length;
    }

    const loads = group.map((sample) => String(sample.metrics.load_avg ?? '').split(/\s+/).map(num));
    if (loads.some((load) => load.length === 3 && load.every((value) => value !== undefined))) {
      point.load_avg = [0, 1, 2].map((index) => {
        const values = loads.map((load) => load[index]).filter((value): value is number => value !== undefined);
        return (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2);
      }).join(' ');
    }

    for (const key of PROBE_KEYS) {
      const configured = group.filter((sample) => sample.metrics[`ping_${key}`] !== false && sample.metrics[`ping_${key}`] !== undefined);
      const latencies = configured.map((sample) => num(sample.metrics[`ping_${key}`])).filter((value): value is number => value !== undefined);
      if (latencies.length) {
        point[`ping_${key}`] = latencies.reduce((sum, value) => sum + value, 0) / latencies.length;
        if (key === 'ct' || key === 'cu' || key === 'cm' || key === 'bd') point[`ping_${key}_max`] = Math.max(...latencies);
      } else if (configured.length) {
        point[`ping_${key}`] = null;
      }
      if (configured.length) {
        const losses = configured.map((sample) => {
          if (sample.metrics[`ping_${key}`] === null) return 100;
          const loss = sample.metrics[`loss_${key}`];
          if (loss === false || loss === undefined) return 0;
          if (loss === null) return 100;
          return Math.max(0, Math.min(100, num(loss) ?? 0));
        });
        point[`loss_${key}`] = losses.reduce((sum, value) => sum + value, 0) / losses.length;
      }
    }
    point.net_rx_delta = group.reduce((sum, sample) => sum + deltas.get(sample)!.rx, 0);
    point.net_tx_delta = group.reduce((sum, sample) => sum + deltas.get(sample)!.tx, 0);
    return point as unknown as HistoryPoint;
  });
}

function compare(actual: HistoryPoint[], expected: HistoryPoint[]): void {
  assert.equal(actual.length, expected.length);
  for (let index = 0; index < expected.length; index += 1) {
    const a = actual[index]!;
    const b = expected[index]!;
    assert.equal(a.ts, b.ts);
    assert.equal(a.n, b.n);
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (key === 'ts' || key === 'n' || key.endsWith('_n')) continue;
      const left = a[key as keyof HistoryPoint];
      const right = b[key as keyof HistoryPoint];
      if (typeof left === 'number' && typeof right === 'number') {
        assert.ok(Math.abs(left - right) <= 1e-8 * Math.max(1, Math.abs(right)), `${key}: ${left} != ${right}`);
      } else {
        assert.deepEqual(left, right, key);
      }
    }
  }
}

function randomStream(seed: number): Sample[] {
  const random = randomSource(seed);
  let ts = Date.UTC(2026, 0, 1);
  let rx = 1_000_000;
  let tx = 2_000_000;
  let boot = 1_700_000_000_000;
  const samples: Sample[] = [];
  for (let index = 0; index < 120; index += 1) {
    ts += 1_000 + Math.floor(random() * 90_000);
    if (random() < 0.08) rx = Math.floor(random() * 1_000);
    else rx += Math.floor(random() * 100_000);
    if (random() < 0.08) tx = Math.floor(random() * 1_000);
    else tx += Math.floor(random() * 100_000);
    if (random() < 0.05) boot += 1;
    const metrics: Metrics = {
      cpu: String(10 + random() * 80),
      ram_used: 100 + random() * 1_000,
      swap_used: random() * 100,
      disk_used: 1_000 + random() * 10_000,
      disk: { util: random() * 100, read_bps: random() * 10_000 },
      net_in_speed: random() * 1_000_000,
      net_out_speed: random() * 1_000_000,
      net_rx: String(rx),
      net_tx: tx,
      processes: 10 + Math.floor(random() * 100),
      tcp_conn: Math.floor(random() * 100),
      udp_conn: Math.floor(random() * 20),
      load_avg: `${random().toFixed(2)} ${random().toFixed(2)} ${random().toFixed(2)}`,
      boot_time: boot,
    };
    for (const key of PROBE_KEYS) {
      const probe = random();
      metrics[`ping_${key}`] = probe < 0.1 ? false : probe < 0.25 ? null : Math.round(1 + random() * 500);
      metrics[`loss_${key}`] = probe < 0.1 ? false : probe < 0.25 ? null : Math.round(random() * 100);
    }
    samples.push({ ts, metrics });
  }
  for (let index = samples.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [samples[index], samples[other]] = [samples[other]!, samples[index]!];
  }
  return samples;
}

test('rollup matches a naive reference over random out-of-order streams', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const samples = randomStream(seed);
    for (const resolution of ['1m', '5m', '1h'] as const) {
      compare(rollup(samples, resolution), reference(samples, resolution));
    }
  }
});

test('network deltas skip counter resets and boot-time restarts', () => {
  const samples: Sample[] = [1_000, 4_000, 100, 3_000, 5_000].map((rx, index) => ({
    ts: index * 60_000,
    metrics: { net_rx: rx, net_tx: rx * 2, boot_time: index < 3 ? 'boot-a' : 'boot-b' },
  }));
  const [bucket] = rollup(samples, '5m');
  assert.equal(bucket?.n, 5);
  assert.equal(bucket?.net_rx_delta, 5_000);
  assert.equal(bucket?.net_tx_delta, 10_000);
});

test('downsampling aggregates buckets and retains spikes', () => {
  const points: HistoryPoint[] = [
    { ts: 0, n: 1, cpu: 1, net_in_speed: 10 },
    { ts: 60_000, n: 1, cpu: 100, net_in_speed: 90 },
    { ts: 120_000, n: 1, cpu: 2, net_in_speed: 20 },
  ];
  const [point] = downsample(points, 300_000);
  assert.equal(point?.cpu, 103 / 3);
  assert.equal(point?.cpu_max, 100);
  assert.equal(point?.net_in_speed, 40);
  assert.equal(point?.net_in_speed_max, 90);
  assert.equal(point?.n, 3);
});

test('rollup downsampling weights probes by configured samples', () => {
  const buckets: RollupBucket[] = [
    { ts: 0, n: 2, ping_ct: 10, ping_ct_n: 1, loss_ct: 50, loss_ct_n: 2 },
    { ts: 60_000, n: 3, ping_ct: 30, ping_ct_n: 3, loss_ct: 0, loss_ct_n: 3 },
  ];
  const [point] = downsample(buckets, 300_000);
  assert.equal(point?.ping_ct, 25);
  assert.equal(point?.loss_ct, 20);
  assert.equal(point?.ping_ct_n, 4);
  assert.equal(point?.loss_ct_n, 5);
});
