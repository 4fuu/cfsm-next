import type { LatencyPoint, ProbeKey } from '../shared/types.ts';
import { clamp, formatDate, formatTime } from '../shared/format.ts';
import { escapeAttribute, escapeHtml } from './html.ts';

export interface SeriesPoint {
  ts: number;
  value: number | null;
}

export interface ChartSeries {
  key: string;
  label: string;
  points: SeriesPoint[];
  color?: string;
  dash?: string;
  fill?: boolean;
}

export interface ChartGap {
  from: number;
  to: number;
}

export interface Scale {
  min: number;
  max: number;
  ticks: number[];
}

export interface HoverData {
  times: number[];
  values: string[];
  labels: string[];
  indices?: number[];
}

export interface ChartOptions {
  width?: number;
  height?: number;
  min?: number;
  max?: number;
  unit?: string;
  gaps?: ChartGap[];
  step?: number;
  directLabels?: boolean;
  title?: string;
  id?: string;
  hover?: HoverData;
  formatValue?: (value: number) => string;
  timeFormat?: 'time' | 'date' | 'month';
}

interface Plot {
  left: number;
  top: number;
  width: number;
  height: number;
  svgWidth: number;
  svgHeight: number;
}

const DASHES = ['', '7 4', '2 4', '10 4 2 4', '4 3 8 3'];
const COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];

function finiteValues(series: ChartSeries[]): number[] {
  const values: number[] = [];
  for (const item of series) {
    for (const point of item.points) {
      if (point.value !== null && Number.isFinite(point.value)) values.push(point.value);
    }
  }
  return values;
}

export function niceScale(minInput: number, maxInput: number, tickCount = 4): Scale {
  const min = Number.isFinite(minInput) ? minInput : 0;
  const max = Number.isFinite(maxInput) ? maxInput : 1;
  if (min === max) return { min, max: min + 1, ticks: [min, min + 1] };
  const rough = (max - min) / Math.max(1, tickCount);
  const power = 10 ** Math.floor(Math.log10(rough));
  const fraction = rough / power;
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  const step = niceFraction * power;
  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let value = niceMin; value <= niceMax + step * 0.5; value += step) ticks.push(Number(value.toFixed(10)));
  return { min: niceMin, max: niceMax, ticks };
}

function plotFor(width: number, height: number, directLabels: boolean): Plot {
  return {
    left: 48,
    top: 16,
    width: Math.max(1, width - (directLabels ? 112 : 64)),
    height: Math.max(1, height - 48),
    svgWidth: width,
    svgHeight: height,
  };
}

function xScale(ts: number, minTs: number, maxTs: number, plot: Plot): number {
  if (maxTs === minTs) return plot.left + plot.width / 2;
  return plot.left + ((ts - minTs) / (maxTs - minTs)) * plot.width;
}

function yScale(value: number, min: number, max: number, plot: Plot): number {
  return plot.top + plot.height - ((value - min) / (max - min)) * plot.height;
}

function inGap(ts: number, gaps: ChartGap[]): boolean {
  return gaps.some((gap) => ts >= gap.from && ts <= gap.to);
}

function pathSegments(series: ChartSeries, plot: Plot, minTs: number, maxTs: number, minY: number, maxY: number, gaps: ChartGap[], step?: number): string[] {
  const points = [...series.points].sort((a, b) => a.ts - b.ts);
  const segments: string[] = [];
  let current: string[] = [];
  let previousTs: number | undefined;
  const flush = () => {
    if (current.length === 1) current.push('h.01');
    if (current.length) segments.push(current.join(' '));
    current = [];
  };
  for (const point of points) {
    const missingInterval = previousTs !== undefined && step !== undefined && point.ts - previousTs > step * 1.75;
    if (missingInterval) flush();
    if (point.value === null || !Number.isFinite(point.value) || inGap(point.ts, gaps)) {
      flush();
      previousTs = point.ts;
      continue;
    }
    const x = xScale(point.ts, minTs, maxTs, plot);
    const y = yScale(point.value, minY, maxY, plot);
    current.push(`${current.length ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`);
    previousTs = point.ts;
  }
  flush();
  return segments;
}

function axisText(plot: Plot, scale: Scale, minTs: number, maxTs: number, unit: string, formatValue: (value: number) => string, timeFormat: 'time' | 'date' | 'month' = 'time'): string {
  const y = scale.ticks.map((tick) => {
    const py = yScale(tick, scale.min, scale.max, plot);
    return `<line class="grid-line" x1="${plot.left}" y1="${py.toFixed(2)}" x2="${plot.left + plot.width}" y2="${py.toFixed(2)}"/><text class="axis" x="${plot.left - 8}" y="${(py + 4).toFixed(2)}" text-anchor="end">${escapeHtml(formatValue(tick))}</text>`;
  }).join('');
  const count = plot.width < 260 ? 2 : 4;
  const x = Array.from({ length: count }, (_, index) => {
    const ts = minTs + ((maxTs - minTs) * index) / Math.max(1, count - 1);
    const px = xScale(ts, minTs, maxTs, plot);
    const label = timeFormat === 'date' ? formatDate(ts).slice(5) : timeFormat === 'month' ? formatDate(ts).slice(0, 7) : formatTime(ts);
    return `<text class="axis" x="${px.toFixed(2)}" y="${plot.top + plot.height + 24}" text-anchor="${index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle'}">${escapeHtml(label)}</text>`;
  }).join('');
  return `${y}${x}${unit ? `<text class="axis" x="${plot.left}" y="${plot.top - 4}">${escapeHtml(unit)}</text>` : ''}`;
}

function hoverAttributes(hover: HoverData | undefined, plot: Plot, timeFormat: 'time' | 'date' | 'month' = 'time'): string {
  if (!hover) return '';
  return ` data-hover-times="${escapeAttribute(hover.times.join(','))}" data-hover-values="${escapeAttribute(hover.values.join(';'))}" data-hover-labels="${escapeAttribute(hover.labels.join('|'))}" data-hover-time-format="${timeFormat}"${hover.indices ? ` data-hover-indices="${escapeAttribute(hover.indices.join(','))}"` : ''} data-plot="${plot.left},${plot.top},${plot.width},${plot.height}"`;
}

function emptySvg(width: number, height: number, title: string, id?: string): string {
  return `<svg${id ? ` id="${escapeAttribute(id)}"` : ''} class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttribute(title)}"><title>${escapeHtml(title)}</title><text class="empty-chart" x="${width / 2}" y="${height / 2}" text-anchor="middle">${escapeHtml('No data')}</text></svg>`;
}

export function multiSeriesChart(input: ChartSeries[], options: ChartOptions = {}): string {
  const width = options.width ?? 720;
  const height = options.height ?? 240;
  const title = options.title ?? 'Chart';
  const directLabels = options.directLabels ?? true;
  const plot = plotFor(width, height, directLabels);
  const values = finiteValues(input);
  if (!values.length) return emptySvg(width, height, title, options.id);
  const allTimes = input.flatMap((series) => series.points.map((point) => point.ts));
  const minTs = Math.min(...allTimes);
  const maxTs = Math.max(...allTimes);
  const dataMin = options.min ?? Math.min(...values);
  const dataMax = options.max ?? Math.max(...values);
  const scale = niceScale(dataMin, dataMax, 4);
  const formatValue = options.formatValue ?? ((value) => String(Number(value.toFixed(2))));
  const gaps = options.gaps ?? [];
  const paths: string[] = [];
  const labels: string[] = [];
  input.forEach((series, seriesIndex) => {
    const color = series.color ?? COLORS[seriesIndex % COLORS.length]!;
    const dash = series.dash ?? DASHES[seriesIndex % DASHES.length]!;
    const segments = pathSegments(series, plot, minTs, maxTs, scale.min, scale.max, gaps, options.step);
    for (const segment of segments) {
      if (series.fill && segment.startsWith('M')) {
        const coordinates = [...segment.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)];
        const firstX = coordinates[0]?.[1];
        const lastX = coordinates.at(-1)?.[1];
        if (firstX !== undefined && lastX !== undefined) {
          const baseline = plot.top + plot.height;
          paths.push(`<path class="area" d="${segment} L${lastX} ${baseline} L${firstX} ${baseline} Z" fill="${color}"/>`);
        }
      }
      paths.push(`<path class="line" d="${segment}" fill="none" stroke="${color}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`);
    }
    if (directLabels) {
      const last = [...series.points].reverse().find((point) => point.value !== null && Number.isFinite(point.value) && !inGap(point.ts, gaps));
      if (last && last.value !== null) labels.push(`<text class="series-label" x="${plot.left + plot.width + 8}" y="${yScale(last.value, scale.min, scale.max, plot).toFixed(2)}" fill="${color}">${escapeHtml(series.label)}</text>`);
    }
  });
  return `<svg${options.id ? ` id="${escapeAttribute(options.id)}"` : ''} class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttribute(title)}"${hoverAttributes(options.hover, plot, options.timeFormat)}><title>${escapeHtml(title)}</title>${axisText(plot, scale, minTs, maxTs, options.unit ?? '', formatValue, options.timeFormat)}${paths.join('')}${labels.join('')}</svg>`;
}

export function lineChart(input: ChartSeries[], options: ChartOptions = {}): string {
  return multiSeriesChart(input.map((series) => ({ ...series, fill: false })), options);
}

export function areaChart(input: ChartSeries[], options: ChartOptions = {}): string {
  return multiSeriesChart(input.map((series) => ({ ...series, fill: true })), options);
}

export interface LatencyStripOptions {
  width?: number;
  height?: number;
  title?: string;
  id?: string;
}

export function latencyStrip(points: LatencyPoint[], probes: ProbeKey[], labels: Record<ProbeKey, string>, options: LatencyStripOptions = {}): string {
  const width = options.width ?? 320;
  const height = options.height ?? 72;
  const visible = probes.filter((probe) => points.some((point) => point[probe] !== undefined && point[probe] !== false));
  const title = options.title ?? 'Latency';
  if (!visible.length || !points.length) {
    return `<svg${options.id ? ` id="${escapeAttribute(options.id)}"` : ''} class="latency-strip" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttribute(title)}"><title>${escapeHtml(title)}</title><text class="empty-chart" x="${width / 2}" y="${height / 2}" text-anchor="middle">${escapeHtml('No data')}</text></svg>`;
  }
  const labelWidth = 34;
  const valueWidth = 42;
  const cellGap = 2;
  const plotWidth = width - labelWidth - valueWidth;
  const cellWidth = Math.max(2, (plotWidth - cellGap * Math.max(0, points.length - 1)) / points.length);
  const rowHeight = height / visible.length;
  const cells: string[] = [];
  visible.forEach((probe, row) => {
    const y = row * rowHeight + 3;
    const cellHeight = rowHeight - 6;
    const paths = { online: [] as string[], warn: [] as string[], accent: [] as string[], gap: [] as string[] };
    cells.push(`<text class="strip-label" x="0" y="${(y + rowHeight / 2 + 4).toFixed(2)}">${escapeHtml(labels[probe])}</text>`);
    points.forEach((point, index) => {
      const value = point[probe];
      if (value === false || value === undefined) return;
      const x = labelWidth + index * (cellWidth + cellGap);
      const tone = value === null ? 'gap' : value <= 80 ? 'online' : value <= 180 ? 'warn' : 'accent';
      paths[tone].push(`M${x.toFixed(1)} ${y.toFixed(1)}h${cellWidth.toFixed(1)}v${cellHeight.toFixed(1)}h${(-cellWidth).toFixed(1)}z`);
    });
    for (const tone of ['online', 'warn', 'accent'] as const) {
      if (paths[tone].length) cells.push(`<path class="strip-cell ${tone}" d="${paths[tone].join('')}"/>`);
    }
    if (paths.gap.length) cells.push(`<path class="strip-gap" d="${paths.gap.join('')}"/>`);
    const latest = [...points].reverse().find((point) => typeof point[probe] === 'number')?.[probe];
    cells.push(`<text class="strip-value" x="${width}" y="${(y + rowHeight / 2 + 4).toFixed(2)}" text-anchor="end">${typeof latest === 'number' ? `${Math.round(latest)} ms` : '—'}</text>`);
  });
  return `<svg${options.id ? ` id="${escapeAttribute(options.id)}"` : ''} class="latency-strip" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttribute(title)}"><title>${escapeHtml(title)}</title>${cells.join('')}</svg>`;
}

export interface HistogramSeries {
  key: string;
  label: string;
  values: Array<number | null>;
  color?: string;
  dash?: string;
}

export interface HistogramOptions {
  width?: number;
  height?: number;
  times: number[];
  gaps?: ChartGap[];
  title?: string;
  id?: string;
  unit?: string;
  hover?: HoverData;
  formatValue?: (value: number) => string;
  timeFormat?: 'time' | 'date' | 'month';
}

export function barHistogram(series: HistogramSeries[], options: HistogramOptions): string {
  const width = options.width ?? 720;
  const height = options.height ?? 220;
  const title = options.title ?? 'Histogram';
  if (!series.length || !options.times.length) return emptySvg(width, height, title, options.id);
  const plot = plotFor(width, height, false);
  const values = series.flatMap((item) => item.values).filter((value): value is number => value !== null && Number.isFinite(value));
  if (!values.length) return emptySvg(width, height, title, options.id);
  const scale = niceScale(0, Math.max(...values), 4);
  const formatValue = options.formatValue ?? ((value) => String(Number(value.toFixed(2))));
  const bucketCount = Math.min(120, options.times.length);
  const buckets = Array.from({ length: bucketCount }, (_, bucketIndex) => {
    const start = Math.floor((bucketIndex * options.times.length) / bucketCount);
    const end = Math.max(start + 1, Math.floor(((bucketIndex + 1) * options.times.length) / bucketCount));
    const indices = Array.from({ length: end - start }, (_, offset) => start + offset);
    return {
      ts: options.times[end - 1] ?? options.times[start]!,
      values: series.map((item) => {
        const finite = indices.map((index) => item.values[index]).filter((value, offset): value is number => {
          const ts = options.times[indices[offset]!];
          return value !== null && value !== undefined && Number.isFinite(value) && (ts === undefined || !inGap(ts, options.gaps ?? []));
        });
        return finite.length ? Math.max(...finite) : null;
      }),
      hasGap: indices.every((index) => {
        const ts = options.times[index];
        return ts !== undefined && (options.gaps ?? []).some((gap) => ts >= gap.from && ts <= gap.to);
      }),
    };
  });
  const groupWidth = plot.width / buckets.length;
  const barGap = 2;
  const barWidth = Math.max(1, (groupWidth - barGap * (series.length - 1)) / series.length);
  const bars: string[] = [];
  buckets.forEach((bucket, index) => {
    if (bucket.hasGap) return;
    series.forEach((item, seriesIndex) => {
      const value = bucket.values[seriesIndex];
      if (value === null || value === undefined) return;
      const barHeight = (value / scale.max) * plot.height;
      const x = plot.left + index * groupWidth + seriesIndex * (barWidth + barGap);
      const y = plot.top + plot.height - barHeight;
      const color = item.color ?? COLORS[seriesIndex % COLORS.length]!;
      const dash = item.dash ?? DASHES[seriesIndex % DASHES.length]!;
      bars.push(`<rect class="bar" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${Math.max(0.5, barHeight).toFixed(2)}" fill="${color}"${dash ? ` stroke="${color}" stroke-dasharray="${dash}"` : ''}/>`);
    });
  });
  return `<svg${options.id ? ` id="${escapeAttribute(options.id)}"` : ''} class="chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeAttribute(title)}"${hoverAttributes(options.hover, plot, options.timeFormat)}><title>${escapeHtml(title)}</title>${axisText(plot, scale, options.times[0]!, options.times.at(-1)!, options.unit ?? '', formatValue, options.timeFormat)}${bars.join('')}</svg>`;
}

export function chartHoverData(times: number[], rows: string[][], labels: string[], limit = 180): HoverData {
  if (times.length <= limit) return { times, values: rows.map((row) => row.join(', ')), labels };
  const indices = Array.from({ length: limit }, (_, index) => Math.round((index * (times.length - 1)) / (limit - 1)));
  return {
    times: indices.map((index) => times[index]!),
    values: indices.map((index) => rows[index]?.join(', ') ?? ''),
    labels,
    indices,
  };
}

export function clampChartValue(value: number, min: number, max: number): number {
  return clamp(value, min, max);
}
