import { PROBE_KEYS } from '../shared/types.ts';
import type { HistoryPoint, ProbeKey, Sample } from '../shared/types.ts';

export const RESOLUTION_STEPS = {
  '1m': 60_000,
  '5m': 300_000,
  '1h': 3_600_000,
} as const;

export type RollupResolution = keyof typeof RESOLUTION_STEPS;
type ProbeCountKey = `ping_${ProbeKey}_n` | `loss_${ProbeKey}_n`;
export type RollupBucket = HistoryPoint & { n: number } & Partial<Record<ProbeCountKey, number>>;

export type NumericHistoryKey = Exclude<{
  [K in keyof HistoryPoint]-?: NonNullable<HistoryPoint[K]> extends number ? K : never;
}[keyof HistoryPoint], 'ts' | 'n'>;

type NullableHistoryKey = `ping_${ProbeKey}` | `loss_${ProbeKey}`;

const AVERAGE_FIELDS = [
  'cpu', 'ram_used', 'swap_used', 'disk_used',
  'net_in_speed', 'net_out_speed', 'processes', 'tcp_conn', 'udp_conn', 'disk_util',
  'ram_total', 'swap_total', 'disk_total',
  'disk_read_bps', 'disk_write_bps', 'disk_read_iops', 'disk_write_iops', 'disk_await_ms',
] as const satisfies readonly NumericHistoryKey[];

const MAX_FIELDS = [
  'cpu', 'ram_used', 'net_in_speed', 'net_out_speed',
] as const satisfies readonly NumericHistoryKey[];

interface BucketState {
  ts: number;
  n: number;
  sums: Map<NumericHistoryKey, number>;
  counts: Map<NumericHistoryKey, number>;
  maxes: Map<NumericHistoryKey, number>;
  nulls: Set<NullableHistoryKey>;
  lossSums: Map<ProbeKey, number>;
  lossCounts: Map<ProbeKey, number>;
  loadSums: [number, number, number];
  loadCounts: [number, number, number];
  netRxDelta: number;
  netTxDelta: number;
}

export interface BucketStateSnapshot {
  ts: number;
  n: number;
  sums: Array<[NumericHistoryKey, number]>;
  counts: Array<[NumericHistoryKey, number]>;
  maxes: Array<[NumericHistoryKey, number]>;
  nulls: NullableHistoryKey[];
  lossSums: Array<[ProbeKey, number]>;
  lossCounts: Array<[ProbeKey, number]>;
  loadSums: [number, number, number];
  loadCounts: [number, number, number];
  netRxDelta: number;
  netTxDelta: number;
}

export interface ReducerSnapshot {
  step: number;
  current: BucketStateSnapshot | null;
  previous: { rx?: number; tx?: number; boot: string } | null;
}

export interface RollupReducer {
  push(sample: Sample): RollupBucket[];
  /** The minute in progress, as it would read if it closed now. */
  current(): RollupBucket | null;
  closeCurrent(): RollupBucket[];
  end(): RollupBucket[];
  snapshot(): ReducerSnapshot;
  restore(snapshot: ReducerSnapshot): void;
}

function emptyState(ts: number): BucketState {
  return {
    ts,
    n: 0,
    sums: new Map(),
    counts: new Map(),
    maxes: new Map(),
    nulls: new Set(),
    lossSums: new Map(),
    lossCounts: new Map(),
    loadSums: [0, 0, 0],
    loadCounts: [0, 0, 0],
    netRxDelta: 0,
    netTxDelta: 0,
  };
}

function finiteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === false || value === '') return undefined;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function parseLoad(value: unknown): [number, number, number] | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const parts = String(value).trim().split(/\s+/).map(finiteNumber);
  if (parts.length !== 3 || parts.some((part) => part === undefined)) return undefined;
  return [parts[0]!, parts[1]!, parts[2]!];
}

function addAverage(state: BucketState, key: NumericHistoryKey, value: number): void {
  state.sums.set(key, (state.sums.get(key) ?? 0) + value);
  state.counts.set(key, (state.counts.get(key) ?? 0) + 1);
}

function addMaximum(state: BucketState, key: NumericHistoryKey, value: number): void {
  state.maxes.set(key, Math.max(state.maxes.get(key) ?? -Infinity, value));
}

function probeValue(value: unknown): number | null | false | undefined {
  if (value === false || value === undefined) return value;
  if (value === null || value === '') return null;
  const number = finiteNumber(value);
  return number === undefined ? null : number;
}

function rawMetric(metrics: Sample['metrics'], key: string): unknown {
  if (key.startsWith('disk_') && key !== 'disk_used' && key !== 'disk_total') {
    return metrics.disk?.[key.slice(5) as keyof NonNullable<Sample['metrics']['disk']>];
  }
  return metrics[key as keyof Sample['metrics']];
}

function addSample(state: BucketState, metrics: Sample['metrics'], rxDelta: number, txDelta: number): void {
  state.n += 1;
  state.netRxDelta += rxDelta;
  state.netTxDelta += txDelta;

  for (const key of AVERAGE_FIELDS) {
    const value = finiteNumber(rawMetric(metrics, key));
    if (value !== undefined) addAverage(state, key, value);
  }
  for (const key of MAX_FIELDS) {
    const value = finiteNumber(metrics[key]);
    if (value !== undefined) addMaximum(state, MAX_COUNTERPART[key]!, value);
  }

  const load = parseLoad(metrics.load_avg);
  if (load) {
    for (const index of [0, 1, 2] as const) {
      state.loadSums[index] += load[index];
      state.loadCounts[index] += 1;
    }
  }

  for (const key of PROBE_KEYS) {
    const ping = probeValue(metrics[`ping_${key}`]);
    if (ping === false || ping === undefined) continue;

    if (ping === null) {
      state.nulls.add(`ping_${key}`);
      state.lossSums.set(key, (state.lossSums.get(key) ?? 0) + 100);
      state.lossCounts.set(key, (state.lossCounts.get(key) ?? 0) + 1);
      continue;
    }

    addAverage(state, `ping_${key}`, ping);
    if (key === 'ct' || key === 'cu' || key === 'cm' || key === 'bd') {
      addMaximum(state, `ping_${key}_max`, ping);
    }
    const loss = probeValue(metrics[`loss_${key}`]);
    const lossPercent = loss === false || loss === undefined ? 0 : loss === null ? 100 : Math.max(0, Math.min(100, loss));
    state.lossSums.set(key, (state.lossSums.get(key) ?? 0) + lossPercent);
    state.lossCounts.set(key, (state.lossCounts.get(key) ?? 0) + 1);
  }
}

function finishState(state: BucketState): RollupBucket {
  const point: RollupBucket = { ts: state.ts, n: state.n };
  for (const [key, sum] of state.sums) {
    const count = state.counts.get(key)!;
    point[key] = sum / count;
  }
  for (const [key, max] of state.maxes) point[key] = max;
  for (const key of state.nulls) {
    if (!state.counts.has(key)) point[key] = null;
  }
  for (const key of PROBE_KEYS) {
    const pingCount = state.counts.get(`ping_${key}`);
    if (pingCount) point[`ping_${key}_n`] = pingCount;
    const lossCount = state.lossCounts.get(key);
    if (lossCount) {
      point[`loss_${key}`] = (state.lossSums.get(key) ?? 0) / lossCount;
      point[`loss_${key}_n`] = lossCount;
    }
  }
  if (state.loadCounts.some((count) => count > 0)) {
    point.load_avg = state.loadSums
      .map((sum, index) => (state.loadCounts[index] ? sum / state.loadCounts[index]! : 0).toFixed(2))
      .join(' ');
  }
  point.net_rx_delta = state.netRxDelta;
  point.net_tx_delta = state.netTxDelta;
  return point;
}

function snapshotState(state: BucketState | null): BucketStateSnapshot | null {
  if (!state) return null;
  return {
    ts: state.ts,
    n: state.n,
    sums: [...state.sums],
    counts: [...state.counts],
    maxes: [...state.maxes],
    nulls: [...state.nulls],
    lossSums: [...state.lossSums],
    lossCounts: [...state.lossCounts],
    loadSums: [...state.loadSums],
    loadCounts: [...state.loadCounts],
    netRxDelta: state.netRxDelta,
    netTxDelta: state.netTxDelta,
  };
}

function restoreState(snapshot: BucketStateSnapshot): BucketState {
  return {
    ts: snapshot.ts,
    n: snapshot.n,
    sums: new Map(snapshot.sums),
    counts: new Map(snapshot.counts),
    maxes: new Map(snapshot.maxes),
    nulls: new Set(snapshot.nulls),
    lossSums: new Map(snapshot.lossSums),
    lossCounts: new Map(snapshot.lossCounts),
    loadSums: [...snapshot.loadSums],
    loadCounts: [...snapshot.loadCounts],
    netRxDelta: snapshot.netRxDelta,
    netTxDelta: snapshot.netTxDelta,
  };
}

export function createRollupReducer(resolutions: readonly RollupResolution[]): RollupReducer {
  const steps = [...new Set(resolutions)].map((resolution) => ({
    resolution,
    step: RESOLUTION_STEPS[resolution],
    state: null as BucketState | null,
  }));
  let previous: { rx?: number; tx?: number; boot: string } | null = null;

  const close = (entry: typeof steps[number]): RollupBucket | null => {
    if (!entry.state) return null;
    const closed = finishState(entry.state);
    entry.state = null;
    return closed;
  };

  return {
    push(sample) {
      if (!Number.isFinite(sample.ts)) throw new TypeError('sample.ts must be finite');
      const rx = finiteNumber(sample.metrics.net_rx);
      const tx = finiteNumber(sample.metrics.net_tx);
      const boot = sample.metrics.boot_time === undefined ? '' : String(sample.metrics.boot_time);
      const sameBoot = previous !== null && previous.boot === boot;
      const rxDelta = rx !== undefined && previous?.rx !== undefined && sameBoot && rx >= previous.rx ? rx - previous.rx : 0;
      const txDelta = tx !== undefined && previous?.tx !== undefined && sameBoot && tx >= previous.tx ? tx - previous.tx : 0;
      previous = { rx, tx, boot };

      const closed: RollupBucket[] = [];
      for (const entry of steps) {
        const bucketTs = Math.floor(sample.ts / entry.step) * entry.step;
        if (entry.state && entry.state.ts !== bucketTs) {
          const bucket = close(entry);
          if (bucket) closed.push(bucket);
        }
        if (!entry.state) entry.state = emptyState(bucketTs);
        addSample(entry.state, sample.metrics, rxDelta, txDelta);
      }
      return closed;
    },
    current() {
      return steps[0]?.state ? finishState(steps[0].state) : null;
    },
    closeCurrent() {
      const closed: RollupBucket[] = [];
      for (const entry of steps) {
        const bucket = close(entry);
        if (bucket) closed.push(bucket);
      }
      return closed;
    },
    end() {
      const closed = this.closeCurrent();
      previous = null;
      return closed;
    },
    snapshot() {
      return {
        step: steps[0]?.step ?? 0,
        current: snapshotState(steps[0]?.state ?? null),
        previous: previous ? { ...previous } : null,
      };
    },
    restore(snapshot) {
      if (steps.length !== 1 || snapshot.step !== steps[0]?.step) throw new TypeError('reducer snapshot does not match its resolution');
      steps[0]!.state = snapshot.current ? restoreState(snapshot.current) : null;
      previous = snapshot.previous ? { ...snapshot.previous } : null;
    },
  };
}

export function rollup(samples: readonly Sample[], resolution: RollupResolution): RollupBucket[] {
  const reducer = createRollupReducer([resolution]);
  const ordered = samples.map((sample, index) => ({ sample, index }))
    .sort((a, b) => a.sample.ts - b.sample.ts || a.index - b.index)
    .map(({ sample }) => sample);
  const closed: RollupBucket[] = [];
  for (const sample of ordered) closed.push(...reducer.push(sample));
  closed.push(...reducer.end());
  return closed;
}

const MAX_COUNTERPART: Partial<Record<NumericHistoryKey, NumericHistoryKey>> = {
  cpu: 'cpu_max',
  ram_used: 'ram_used_max',
  net_in_speed: 'net_in_speed_max',
  net_out_speed: 'net_out_speed_max',
  ping_ct: 'ping_ct_max',
  ping_cu: 'ping_cu_max',
  ping_cm: 'ping_cm_max',
  ping_bd: 'ping_bd_max',
};

function isMaxKey(key: NumericHistoryKey): boolean {
  return key.endsWith('_max');
}

function isLossKey(key: NumericHistoryKey): key is `loss_${ProbeKey}` {
  return key.startsWith('loss_');
}

function isProbeKey(key: NumericHistoryKey): key is `ping_${ProbeKey}` {
  return key.startsWith('ping_');
}

interface AggregateState {
  ts: number;
  n: number;
  sums: Map<NumericHistoryKey, number>;
  counts: Map<NumericHistoryKey, number>;
  maxes: Map<NumericHistoryKey, number>;
  last: Map<NumericHistoryKey, number>;
  nulls: Set<NullableHistoryKey>;
  losses: Map<NumericHistoryKey, { sum: number; weight: number }>;
  pingCounts: Map<ProbeKey, number>;
  lossCounts: Map<ProbeKey, number>;
  loadSums: [number, number, number];
  loadWeight: number;
}

function emptyAggregate(ts: number): AggregateState {
  return {
    ts,
    n: 0,
    sums: new Map(),
    counts: new Map(),
    maxes: new Map(),
    last: new Map(),
    nulls: new Set(),
    losses: new Map(),
    pingCounts: new Map(),
    lossCounts: new Map(),
    loadSums: [0, 0, 0],
    loadWeight: 0,
  };
}

export function downsample(points: readonly HistoryPoint[], step: number): RollupBucket[] {
  if (!Number.isSafeInteger(step) || step <= 0) throw new TypeError('step must be a positive integer');
  const groups = new Map<number, AggregateState>();
  const ordered = points.map((point, index) => ({ point, index }))
    .sort((a, b) => a.point.ts - b.point.ts || a.index - b.index);

  for (const { point } of ordered) {
    if (!Number.isFinite(point.ts)) throw new TypeError('point.ts must be finite');
    const weight = point.n ?? 1;
    if (weight <= 0) continue;
    const bucketTs = Math.floor(point.ts / step) * step;
    let state = groups.get(bucketTs);
    if (!state) {
      state = emptyAggregate(bucketTs);
      groups.set(bucketTs, state);
    }
    state.n += weight;
    const bucket = point as RollupBucket;
    for (const probe of PROBE_KEYS) {
      const pingCount = bucket[`ping_${probe}_n`];
      if (pingCount !== undefined) state.pingCounts.set(probe, (state.pingCounts.get(probe) ?? 0) + pingCount);
      const lossCount = bucket[`loss_${probe}_n`];
      if (lossCount !== undefined) state.lossCounts.set(probe, (state.lossCounts.get(probe) ?? 0) + lossCount);
    }

    for (const key of Object.keys(point) as Array<keyof HistoryPoint>) {
      if (key === 'ts' || key === 'load_avg' || key.endsWith('_n')) continue;
      const value = point[key];
      if (typeof value !== 'number' && value !== null) continue;
      if (value === null) {
        state.nulls.add(key as NullableHistoryKey);
        continue;
      }
      if (!Number.isFinite(value)) continue;
      if (key === 'n') continue;
      const maxKey = MAX_COUNTERPART[key];
      if (maxKey) state.maxes.set(maxKey, Math.max(state.maxes.get(maxKey) ?? -Infinity, value));
      if (isMaxKey(key)) {
        state.maxes.set(key, Math.max(state.maxes.get(key) ?? -Infinity, value));
      } else if (key === 'net_rx_delta' || key === 'net_tx_delta') {
        state.sums.set(key, (state.sums.get(key) ?? 0) + value);
        state.counts.set(key, (state.counts.get(key) ?? 0) + 1);
      } else if (key === 'net_rx' || key === 'net_tx') {
        state.last.set(key, value);
      } else if (isLossKey(key)) {
        const loss = state.losses.get(key) ?? { sum: 0, weight: 0 };
        const lossWeight = bucket[`loss_${key.slice(5) as ProbeKey}_n`] ?? weight;
        loss.sum += Math.max(0, Math.min(100, value)) * lossWeight;
        loss.weight += lossWeight;
        state.losses.set(key, loss);
      } else {
        const averageWeight = isProbeKey(key) ? bucket[`ping_${key.slice(5) as ProbeKey}_n`] ?? weight : weight;
        state.sums.set(key, (state.sums.get(key) ?? 0) + value * averageWeight);
        state.counts.set(key, (state.counts.get(key) ?? 0) + averageWeight);
      }
    }

    const load = parseLoad(point.load_avg);
    if (load) {
      for (const index of [0, 1, 2] as const) state.loadSums[index] += load[index] * weight;
      state.loadWeight += weight;
    }
  }

  return [...groups.values()].sort((a, b) => a.ts - b.ts).map((state) => {
    const point: RollupBucket = { ts: state.ts, n: state.n };
    for (const [key, sum] of state.sums) point[key] = sum / state.counts.get(key)!;
    for (const [key, max] of state.maxes) point[key] = max;
    for (const [key, value] of state.last) point[key] = value;
    for (const key of state.nulls) {
      if (!state.counts.has(key) && !state.maxes.has(key) && !state.last.has(key)) point[key] = null;
    }
    for (const [key, loss] of state.losses) point[key] = loss.sum / loss.weight;
    for (const probe of PROBE_KEYS) {
      const pingCount = state.pingCounts.get(probe);
      const lossCount = state.lossCounts.get(probe);
      if (pingCount) point[`ping_${probe}_n`] = pingCount;
      if (lossCount) point[`loss_${probe}_n`] = lossCount;
    }
    if (state.loadWeight > 0) {
      point.load_avg = state.loadSums.map((sum) => (sum / state.loadWeight).toFixed(2)).join(' ');
    }
    return point;
  });
}
