import type { HistoryPoint, HistoryResolution, HistoryResponse } from '../shared/types.ts';
import { downsample } from './rollup.ts';
import { RESOLUTION_STEPS } from './rollup.ts';

export const RAW_STEP_MS = 10_000;
export const HISTORY_POINT_CAPS: Record<HistoryResolution, number> = {
  raw: 600,
  '1m': 8_640,
  '5m': 1_200,
  '1h': 1_200,
};

export interface Span {
  from: number;
  to: number;
}

export type TierAvailability = Partial<Record<HistoryResolution, readonly Span[]>>;

export interface TierSegment extends Span {
  resolution: HistoryResolution;
  step: number;
}

export interface HistoryPlan {
  id: string;
  hours: number;
  from: number;
  to: number;
  resolution: HistoryResolution;
  step: number;
  pointCap: number;
  segments: TierSegment[];
  gaps: Span[];
}

export type HistoryLoader = (segment: TierSegment) => Promise<HistoryPoint[]>;

const TIER_STEPS: Record<HistoryResolution, number> = {
  raw: RAW_STEP_MS,
  '1m': RESOLUTION_STEPS['1m'],
  '5m': RESOLUTION_STEPS['5m'],
  '1h': RESOLUTION_STEPS['1h'],
};

const FALLBACKS: Record<HistoryResolution, readonly HistoryResolution[]> = {
  raw: ['raw', '1m', '5m', '1h'],
  '1m': ['1m', '5m', '1h'],
  '5m': ['5m', '1h'],
  '1h': ['1h'],
};

const NICE_STEPS = [
  10_000, 30_000, 60_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000,
  7_200_000, 10_800_000, 21_600_000, 43_200_000, 86_400_000, 172_800_000,
  259_200_000, 604_800_000, 1_209_600_000, 2_592_000_000,
] as const;

function preferredTier(hours: number): HistoryResolution {
  if (hours <= 48) return 'raw';
  if (hours <= 720) return '1m';
  if (hours <= 8_760) return '5m';
  return '1h';
}

export function chooseBucketStep(resolution: HistoryResolution, hours: number): number {
  let candidate: number = TIER_STEPS[resolution];
  if (resolution === 'raw' && hours > 1) candidate = 300_000;
  if (resolution === '1m' && hours > 24) candidate = 300_000;
  const minimum = candidate;
  for (const step of NICE_STEPS) {
    if (step < minimum) continue;
    if (Math.ceil((hours * 3_600_000) / step) <= HISTORY_POINT_CAPS[resolution]) return step;
  }
  return NICE_STEPS[NICE_STEPS.length - 1]!;
}

function nextBucketStep(step: number): number {
  return NICE_STEPS.find((candidate) => candidate > step) ?? step * 2;
}

function normalizeSpans(spans: readonly Span[] | undefined, from: number, to: number): Span[] {
  if (!spans) return [];
  const clipped = spans
    .map((span) => ({ from: Math.max(from, span.from), to: Math.min(to, span.to) }))
    .filter((span) => Number.isFinite(span.from) && Number.isFinite(span.to) && span.to > span.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: Span[] = [];
  for (const span of clipped) {
    const last = merged[merged.length - 1];
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}

function containingSpan(spans: readonly Span[], ts: number): Span | undefined {
  return spans.find((span) => span.from <= ts && span.to > ts);
}

export function planHistory(options: {
  id: string;
  hours: number;
  now: number;
  availability: TierAvailability;
}): HistoryPlan {
  const { id, availability } = options;
  const { hours, now } = options;
  if (!Number.isFinite(hours) || hours <= 0) throw new RangeError('hours must be positive and finite');
  if (!Number.isFinite(now)) throw new TypeError('now must be finite');
  const from = now - hours * 3_600_000;
  const to = now;
  const preferred = preferredTier(hours);
  const tiers = FALLBACKS[preferred];
  const coverage = new Map<HistoryResolution, Span[]>();
  for (const tier of tiers) coverage.set(tier, normalizeSpans(availability[tier], from, to));

  const segments: TierSegment[] = [];
  const gaps: Span[] = [];
  let cursor = from;
  while (cursor < to) {
    let selected: { tier: HistoryResolution; span: Span; end: number } | undefined;
    for (const tier of tiers) {
      const span = containingSpan(coverage.get(tier)!, cursor);
      if (!span) continue;
      let end = Math.min(to, span.to);
      for (const finer of tiers.slice(0, tiers.indexOf(tier))) {
        for (const candidate of coverage.get(finer)!) {
          if (candidate.from > cursor && candidate.from < end) end = candidate.from;
        }
      }
      selected = { tier, span, end };
      break;
    }
    if (!selected) {
      const nextStarts = tiers.flatMap((tier) => coverage.get(tier)!)
        .map((span) => span.from)
        .filter((start) => start > cursor)
        .sort((a, b) => a - b);
      const end = Math.min(to, nextStarts[0] ?? to);
      if (end <= cursor) throw new Error('coverage planner made no progress');
      gaps.push({ from: cursor, to: end });
      cursor = end;
      continue;
    }
    const last = segments[segments.length - 1];
    if (last && last.resolution === selected.tier && last.to === cursor) last.to = selected.end;
    else segments.push({ from: cursor, to: selected.end, resolution: selected.tier, step: TIER_STEPS[selected.tier] });
    cursor = selected.end;
  }

  const used = new Set(segments.map((segment) => segment.resolution));
  const resolution = used.has(preferred)
    ? preferred
    : segments.reduce<HistoryResolution | undefined>((coarsest, segment) => {
      if (!coarsest || TIER_STEPS[segment.resolution] > TIER_STEPS[coarsest]) return segment.resolution;
      return coarsest;
    }, undefined) ?? preferred;
  const sourceStep = segments.reduce((max, segment) => Math.max(max, segment.step), 0);
  const step = Math.max(chooseBucketStep(resolution, hours), sourceStep);
  return { id, hours, from, to, resolution, step, pointCap: HISTORY_POINT_CAPS[resolution], segments, gaps };
}

export function stitchTierPoints(
  tiers: ReadonlyArray<{ resolution: HistoryResolution; points: readonly HistoryPoint[] }>,
): HistoryPoint[] {
  const priority: Record<HistoryResolution, number> = { raw: 0, '1m': 1, '5m': 2, '1h': 3 };
  const byTimestamp = new Map<number, { point: HistoryPoint; priority: number }>();
  for (const tier of tiers) {
    for (const point of tier.points) {
      const existing = byTimestamp.get(point.ts);
      if (!existing || priority[tier.resolution] < existing.priority) {
        byTimestamp.set(point.ts, { point, priority: priority[tier.resolution] });
      }
    }
  }
  return [...byTimestamp.values()].map(({ point }) => point).sort((a, b) => a.ts - b.ts);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function findGaps(points: readonly HistoryPoint[], from: number, to: number, expectedStep: number): Span[] {
  if (to <= from) return [];
  if (points.length === 0) return [{ from, to }];
  const ordered = [...points].sort((a, b) => a.ts - b.ts);
  const deltas = ordered.slice(1).map((point, index) => point.ts - ordered[index]!.ts).filter((delta) => delta > 0);
  const expected = expectedStep === RAW_STEP_MS
    ? Math.max(1_000, Math.min(60_000, median(deltas) || RAW_STEP_MS))
    : expectedStep;
  const gaps: Span[] = [];
  if (ordered[0]!.ts - from > expected) gaps.push({ from, to: ordered[0]!.ts });
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1]!;
    const current = ordered[index]!;
    if (current.ts - previous.ts > expected * 1.5) {
      gaps.push({ from: previous.ts + expected, to: current.ts });
    }
  }
  const last = ordered[ordered.length - 1]!;
  if (to - last.ts > expected * 1.5) gaps.push({ from: last.ts + expected, to });
  return gaps;
}

export function mergeGaps(gaps: readonly Span[]): Span[] {
  const sorted = gaps.filter((gap) => gap.to > gap.from).sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: Span[] = [];
  for (const gap of sorted) {
    const last = merged[merged.length - 1];
    if (last && gap.from <= last.to) last.to = Math.max(last.to, gap.to);
    else merged.push({ ...gap });
  }
  return merged;
}

export async function queryHistory(plan: HistoryPlan, load: HistoryLoader): Promise<HistoryResponse> {
  const loaded = await Promise.all(plan.segments.map(async (segment) => ({
    segment,
    points: (await load(segment))
      .filter((point) => point.ts >= segment.from && point.ts <= segment.to)
      .sort((a, b) => a.ts - b.ts),
  })));
  const stitched = stitchTierPoints(loaded.map(({ segment, points }) => ({ resolution: segment.resolution, points })));
  let step = plan.step;
  let points = downsample(stitched, step);
  while (points.length > plan.pointCap) {
    step = nextBucketStep(step);
    points = downsample(stitched, step);
  }
  const gaps = [...plan.gaps];
  for (const { segment, points: segmentPoints } of loaded) {
    gaps.push(...findGaps(segmentPoints, segment.from, segment.to, segment.step));
  }
  return {
    id: plan.id,
    hours: plan.hours,
    resolution: plan.resolution,
    step,
    points,
    gaps: mergeGaps(gaps),
  };
}
