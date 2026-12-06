import type { HistoryPoint, HistoryResponse, ProbeKey, SysConfig } from '../shared/types.ts';
import { formatNumber, formatPercent, formatSpeed, resolutionLabel, type Language } from '../shared/format.ts';
import { barHistogram, chartHoverData, lineChart, multiSeriesChart, type ChartSeries, type SeriesPoint } from './charts.ts';

export interface HistoryChartSet {
  latency: string;
  cpuMemory: string;
  network: string;
  disk: string;
  connections: string;
  resolution: string;
}

function pointsOf(history: HistoryResponse, value: (point: HistoryPoint) => number | null): SeriesPoint[] {
  return history.points.map((point) => ({ ts: point.ts, value: value(point) }));
}

function pingValue(point: HistoryPoint, probe: ProbeKey): number | null {
  const key = `ping_${probe}` as keyof HistoryPoint;
  const value = point[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function configKey(probe: ProbeKey): keyof SysConfig {
  if (probe === 'bd') return 'custom_bd_name';
  if (probe === 'ct' || probe === 'cu' || probe === 'cm') return `custom_${probe}_name`;
  return `${probe}_name`;
}

function probeList(history: HistoryResponse, sysConfig: SysConfig | undefined): ProbeKey[] {
  const candidates: ProbeKey[] = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];
  return candidates.filter((probe) => {
    if (probe === 'ct' || probe === 'cu' || probe === 'cm') return history.points.some((point) => pingValue(point, probe) !== null);
    return Boolean(sysConfig?.[configKey(probe)]) && history.points.some((point) => pingValue(point, probe) !== null);
  });
}

function labelOf(probe: ProbeKey, sysConfig: SysConfig | undefined, language: Language): string {
  const custom = sysConfig?.[configKey(probe)] as string | undefined;
  if (custom) return custom;
  if (probe === 'ct') return language === 'zh' ? '电信' : 'CT';
  if (probe === 'cu') return language === 'zh' ? '联通' : 'CU';
  if (probe === 'cm') return language === 'zh' ? '移动' : 'CM';
  return probe.toUpperCase();
}

export function renderHistoryCharts(history: HistoryResponse, sysConfig: SysConfig | undefined, language: Language): HistoryChartSet {
  const times = history.points.map((point) => point.ts);
  const timeFormat = history.hours > 8760 ? 'month' : history.hours > 48 ? 'date' : 'time';
  const probes = probeList(history, sysConfig);
  const latencySeries: ChartSeries[] = probes.map((probe, index) => ({
    key: probe,
    label: labelOf(probe, sysConfig, language),
    points: pointsOf(history, (point) => pingValue(point, probe)),
    color: `var(--chart-${index + 1})`,
    dash: ['', '7 4', '2 4', '10 4 2 4', '4 3 8 3'][index % 5],
  }));
  const latency = multiSeriesChart(latencySeries, {
    width: 1200,
    height: 320,
    min: 0,
    unit: 'ms',
    gaps: history.gaps,
    step: history.step,
    title: 'Network latency',
    id: 'latency-chart',
    timeFormat,
    hover: chartHoverData(times, history.points.map((point) => probes.map((probe) => {
      const value = pingValue(point, probe);
      return value === null ? '—' : `${Math.round(value)} ms`;
    })), probes.map((probe) => labelOf(probe, sysConfig, language))),
  });
  const cpuMemory = multiSeriesChart([
    { key: 'cpu', label: 'CPU', points: pointsOf(history, (point) => point.cpu ?? null), color: 'var(--chart-1)' },
    { key: 'ram', label: 'RAM', points: pointsOf(history, (point) => point.ram_total && point.ram_used !== undefined ? (point.ram_used / point.ram_total) * 100 : null), color: 'var(--chart-2)', dash: '7 4', fill: true },
  ], {
    width: 720,
    height: 260,
    min: 0,
    max: 100,
    unit: '%',
    gaps: history.gaps,
    step: history.step,
    title: 'CPU and memory',
    id: 'cpu-memory-chart',
    timeFormat,
    formatValue: (value) => `${Math.round(value)}%`,
    hover: chartHoverData(times, history.points.map((point) => [
      point.cpu === undefined ? '—' : formatPercent(point.cpu),
      point.ram_total && point.ram_used !== undefined ? formatPercent((point.ram_used / point.ram_total) * 100) : '—',
    ]), ['CPU', 'RAM']),
  });
  const network = multiSeriesChart([
    { key: 'in', label: '↓', points: pointsOf(history, (point) => point.net_in_speed ?? null), color: 'var(--chart-1)' },
    { key: 'out', label: '↑', points: pointsOf(history, (point) => point.net_out_speed ?? null), color: 'var(--chart-2)', dash: '7 4' },
  ], {
    width: 560,
    height: 260,
    min: 0,
    gaps: history.gaps,
    step: history.step,
    title: 'Network throughput',
    id: 'network-chart',
    timeFormat,
    formatValue: (value) => formatSpeed(value, 0),
    hover: chartHoverData(times, history.points.map((point) => [
      point.net_in_speed === undefined ? '—' : formatSpeed(point.net_in_speed),
      point.net_out_speed === undefined ? '—' : formatSpeed(point.net_out_speed),
    ]), ['Download', 'Upload']),
  });
  const disk = barHistogram([
    { key: 'read', label: 'Read', values: history.points.map((point) => point.disk_read_bps ?? null), color: 'var(--chart-1)' },
    { key: 'write', label: 'Write', values: history.points.map((point) => point.disk_write_bps ?? null), color: 'var(--chart-2)', dash: '7 4' },
  ], {
    width: 720,
    height: 240,
    times,
    gaps: history.gaps,
    title: 'Disk throughput',
    id: 'disk-chart',
    timeFormat,
    formatValue: (value) => formatSpeed(value, 0),
    hover: chartHoverData(times, history.points.map((point) => [
      point.disk_read_bps === undefined ? '—' : formatSpeed(point.disk_read_bps),
      point.disk_write_bps === undefined ? '—' : formatSpeed(point.disk_write_bps),
    ]), ['Read', 'Write']),
  });
  const connections = lineChart([
    { key: 'tcp', label: 'TCP', points: pointsOf(history, (point) => point.tcp_conn ?? null), color: 'var(--chart-1)' },
    { key: 'udp', label: 'UDP', points: pointsOf(history, (point) => point.udp_conn ?? null), color: 'var(--chart-2)', dash: '7 4' },
    { key: 'processes', label: 'Proc', points: pointsOf(history, (point) => point.processes ?? null), color: 'var(--chart-3)', dash: '2 4' },
  ], {
    width: 560,
    height: 240,
    min: 0,
    gaps: history.gaps,
    step: history.step,
    title: 'Connections and processes',
    id: 'connections-chart',
    timeFormat,
    formatValue: (value) => formatNumber(value),
    hover: chartHoverData(times, history.points.map((point) => [
      point.tcp_conn === undefined ? '—' : formatNumber(point.tcp_conn),
      point.udp_conn === undefined ? '—' : formatNumber(point.udp_conn),
      point.processes === undefined ? '—' : formatNumber(point.processes),
    ]), ['TCP', 'UDP', 'Proc']),
  });
  return { latency, cpuMemory, network, disk, connections, resolution: resolutionLabel(history.resolution, language) };
}
