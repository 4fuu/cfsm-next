import { constantTimeEqual, md5Hex } from './crypto.ts';
import { MAX_REPORT_SAMPLES, PROBE_KEYS } from './shared/types.ts';
import type { DiskIo, GpuItem, LiveMetrics, ProbeKey, ProbeValue, Sample, ServerMeta } from './shared/types.ts';

export type SettingsValues = Record<string, unknown>;

export interface NormalizedSample {
  ts: number;
  metrics: LiveMetrics;
  /** The fields the agent actually sent: a fast WebSocket frame carries only a few. */
  raw: Record<string, unknown>;
}

/** Every metric except the probe maps and disk I/O, which are handled apart. */
const SCALAR_KEYS = [
  'cpu', 'load_avg', 'net_in_speed', 'net_out_speed', 'net_rx', 'net_tx', 'net_rx_monthly', 'net_tx_monthly',
  'ram_total', 'ram_used', 'swap_total', 'swap_used', 'disk_total', 'disk_used', 'processes', 'tcp_conn', 'udp_conn',
  'cpu_cores', 'cpu_info', 'gpu_info', 'arch', 'os', 'kernel_version', 'boot_time', 'ip_v4', 'ip_v6',
] as const;

export function sampleHasProbes(sample: NormalizedSample): boolean {
  return PROBE_KEYS.some(key => `ping_${key}` in sample.raw || `loss_${key}` in sample.raw);
}

/**
 * A sample laid over the metrics already held: a frame that omits a field
 * leaves the last known value in place, as the previous Worker did.
 */
export function mergeSampleMetrics(current: LiveMetrics, sample: NormalizedSample): LiveMetrics {
  const next: LiveMetrics = { ...current, ping: { ...current.ping }, loss: { ...current.loss } };
  const source = sample.metrics as unknown as Record<string, unknown>;
  const target = next as unknown as Record<string, unknown>;
  for (const key of SCALAR_KEYS) if (key in sample.raw) target[key] = source[key];
  if ('disk' in sample.raw) {
    if (sample.metrics.disk) next.disk = sample.metrics.disk;
    else delete next.disk;
  }
  for (const key of PROBE_KEYS) {
    if (`ping_${key}` in sample.raw) next.ping[key] = sample.metrics.ping[key];
    if (`loss_${key}` in sample.raw) next.loss[key] = sample.metrics.loss[key];
  }
  return next;
}

export interface ParsedReport {
  id: string;
  secret: string;
  samples: NormalizedSample[];
  collectInterval?: number;
  reportInterval?: number;
  wssReportInterval?: number;
  rxCorrection?: number;
  txCorrection?: number;
  agentVersion: string;
  correctionAck: boolean;
  sentAt?: number;
  rttMs?: number;
  reportNowAt?: number;
}

export interface AgentConfigDescriptor {
  schemaVersion: number;
  body: string;
  md5: string;
  hasCorrection: boolean;
  /** The same fields with their JSON types, as installed agents decode them. */
  payload: Record<string, string | number>;
}

export class IngestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'IngestError';
    this.status = status;
    this.code = code;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function numberValue(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function probeValue(value: unknown): ProbeValue {
  if (value === false || value === 'false') return false;
  if (value === null || value === 'null') return null;
  if (value === undefined || value === '' || value === 'undefined') return false;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeGpuInfo(value: unknown): GpuItem[] | string {
  if (typeof value === 'string') return value.slice(0, 16_384);
  if (!Array.isArray(value)) return '';
  return value.filter(isObject).slice(0, 64).map(item => {
    const gpu: GpuItem = {
      id: String(item.id ?? ''),
      name: String(item.name ?? ''),
      info: item.info === null || item.info === undefined ? null : numberValue(item.info),
    };
    if (item.mem_used !== undefined) gpu.mem_used = numberValue(item.mem_used);
    if (item.mem_total !== undefined) gpu.mem_total = numberValue(item.mem_total);
    if (item.sm_clock !== undefined) gpu.sm_clock = numberValue(item.sm_clock);
    if (item.power !== undefined) gpu.power = numberValue(item.power);
    return gpu;
  });
}

function normalizeDisk(value: unknown): DiskIo | undefined {
  if (!isObject(value)) return undefined;
  const disk: DiskIo = {
    read_bps: numberValue(value.read_bps),
    write_bps: numberValue(value.write_bps),
    read_iops: numberValue(value.read_iops),
    write_iops: numberValue(value.write_iops),
    await_ms: numberValue(value.await_ms),
    util: numberValue(value.util),
  };
  return Object.values(disk).some(entry => entry !== 0) ? disk : undefined;
}

export function toWireSamples(samples: NormalizedSample[]): Sample[] {
  return samples.map(({ ts, metrics, raw }) => {
    const wire: Record<string, unknown> = {};
    const source = metrics as unknown as Record<string, unknown>;
    for (const key of SCALAR_KEYS) if (key in raw) wire[key] = source[key];
    if ('disk' in raw && metrics.disk) wire.disk = metrics.disk;
    for (const key of PROBE_KEYS) {
      if (`ping_${key}` in raw) wire[`ping_${key}`] = metrics.ping[key];
      if (`loss_${key}` in raw) wire[`loss_${key}`] = metrics.loss[key];
    }
    return { ts, metrics: wire as Sample['metrics'] };
  });
}

export function normalizeMetrics(input: unknown): LiveMetrics {
  const source = isObject(input) ? input : {};
  const ping = {} as Record<ProbeKey, ProbeValue>;
  const loss = {} as Record<ProbeKey, ProbeValue>;
  for (const key of PROBE_KEYS) {
    ping[key] = probeValue(source[`ping_${key}`]);
    loss[key] = probeValue(source[`loss_${key}`]);
  }
  const disk = normalizeDisk(source.disk);
  return {
    cpu: numberValue(source.cpu),
    load_avg: String(source.load_avg ?? source.load ?? '0 0 0'),
    net_in_speed: numberValue(source.net_in_speed),
    net_out_speed: numberValue(source.net_out_speed),
    net_rx: numberValue(source.net_rx),
    net_tx: numberValue(source.net_tx),
    net_rx_monthly: numberValue(source.net_rx_monthly),
    net_tx_monthly: numberValue(source.net_tx_monthly),
    ram_total: numberValue(source.ram_total),
    ram_used: numberValue(source.ram_used),
    swap_total: numberValue(source.swap_total),
    swap_used: numberValue(source.swap_used),
    disk_total: numberValue(source.disk_total),
    disk_used: numberValue(source.disk_used),
    ...(disk ? { disk } : {}),
    processes: Math.trunc(numberValue(source.processes)),
    tcp_conn: Math.trunc(numberValue(source.tcp_conn)),
    udp_conn: Math.trunc(numberValue(source.udp_conn)),
    cpu_cores: Math.trunc(numberValue(source.cpu_cores)),
    cpu_info: String(source.cpu_info ?? ''),
    gpu_info: normalizeGpuInfo(source.gpu_info),
    arch: String(source.arch ?? ''),
    os: String(source.os ?? ''),
    kernel_version: String(source.kernel_version ?? ''),
    boot_time: String(source.boot_time ?? ''),
    ip_v4: String(source.ip_v4 ?? '0'),
    ip_v6: String(source.ip_v6 ?? '0'),
    ping,
    loss,
  };
}

function normalizeTimestamp(value: unknown, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return number < 100_000_000_000 ? Math.trunc(number * 1000) : Math.trunc(number);
}

function optionalInterval(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function optionalCorrection(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 1_000_000 ? number : undefined;
}

function normalizeAgentVersion(value: unknown): string {
  return String(value ?? '').trim().replace(/[^0-9A-Za-z.+_-]/g, '').slice(0, 64);
}

export function parseReport(input: unknown, expectedSecret: string): ParsedReport {
  if (!isObject(input)) throw new IngestError(400, 'invalid_body', 'Malformed report body');
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const secret = typeof input.secret === 'string' ? input.secret : '';
  if (!id || id.length > 64 || !/^[A-Za-z0-9._:-]+$/.test(id)) throw new IngestError(400, 'invalid_body', 'Invalid server id');
  if (!constantTimeEqual(secret, expectedSecret)) throw new IngestError(401, 'unauthorized', 'Invalid secret');

  const correctionAck = Object.prototype.hasOwnProperty.call(input, 'rx_correction') || Object.prototype.hasOwnProperty.call(input, 'tx_correction');
  const rawSamples = Array.isArray(input.samples) ? input.samples : Array.isArray(input.batch) ? input.batch : [];
  const now = Date.now();
  // An agent report carries the full figures in a top-level `metrics` object and
  // the fast figures in `samples`. The latest sample is laid over the report's
  // own figures, so the machine facts and probes that only the report holds are
  // kept; a frame with samples alone stays a partial update.
  const reportMetrics = isObject(input.metrics) ? input.metrics : null;
  const samples: NormalizedSample[] = [];
  for (const item of rawSamples) {
    if (!isObject(item)) throw new IngestError(400, 'invalid_body', 'Invalid sample');
    const metrics = item.metrics ?? item.data ?? item.payload ?? item;
    if (!isObject(metrics)) throw new IngestError(400, 'invalid_body', 'Invalid sample metrics');
    samples.push({ ts: normalizeTimestamp(item.ts ?? item.timestamp ?? metrics.timestamp, now), metrics: normalizeMetrics(metrics), raw: metrics });
  }
  if (reportMetrics) {
    if (samples.length === 0) {
      samples.push({ ts: normalizeTimestamp(reportMetrics.timestamp, now), metrics: normalizeMetrics(reportMetrics), raw: reportMetrics });
    } else {
      const last = samples[samples.length - 1]!;
      const raw = { ...reportMetrics, ...last.raw };
      samples[samples.length - 1] = { ts: last.ts, metrics: normalizeMetrics(raw), raw };
    }
  }
  if (samples.length === 0 && !correctionAck) throw new IngestError(400, 'invalid_body', 'Missing metrics');
  samples.sort((left, right) => left.ts - right.ts);
  if (samples.length > MAX_REPORT_SAMPLES) samples.splice(0, samples.length - MAX_REPORT_SAMPLES);

  const metricsAgentVersion = isObject(input.metrics) ? input.metrics.agent_version : undefined;
  const sentAt = numberValue(input.sent_at, 0);
  const rttMs = numberValue(input.rtt_ms, 0);
  const reportNowAt = numberValue(input.report_now_at, 0);
  return {
    id,
    secret,
    samples,
    collectInterval: optionalInterval(input.collect_interval),
    reportInterval: optionalInterval(input.report_interval),
    wssReportInterval: optionalInterval(input.wss_report_interval),
    rxCorrection: optionalCorrection(input.rx_correction),
    txCorrection: optionalCorrection(input.tx_correction),
    agentVersion: normalizeAgentVersion(input.agent_version ?? metricsAgentVersion),
    correctionAck,
    sentAt: sentAt > 0 ? sentAt : undefined,
    rttMs: rttMs > 0 && rttMs <= 60_000 ? rttMs : undefined,
    reportNowAt: reportNowAt > 0 ? reportNowAt : undefined,
  };
}

function allowedNumber(value: unknown, allowed: readonly number[], fallback: number): number {
  const number = Number(value);
  return allowed.includes(number) ? number : fallback;
}

function settingString(settings: SettingsValues, key: string, fallback = ''): string {
  const value = settings[key];
  return value === undefined || value === null ? fallback : String(value);
}

function serverString(server: ServerMeta, key: keyof ServerMeta, fallback = ''): string {
  const value = server[key];
  return value === undefined || value === null ? fallback : String(value);
}

function normalizeHost(value: unknown): string {
  return String(value ?? '').trim().slice(0, 255);
}

export async function buildAgentConfig(server: ServerMeta, settings: SettingsValues, schemaVersion: number): Promise<Omit<AgentConfigDescriptor, 'schemaVersion'>> {
  const collectFallback = allowedNumber(server.collect_interval, [0, 1, 2, 5, 10], 0);
  let collectInterval = collectFallback;
  const reportInterval = allowedNumber(server.report_interval, [30, 60, 120, 180], 60);
  const wssReportInterval = allowedNumber(server.wss_report_interval, [1, 2, 3, 4, 5], 2);
  const resetNumber = Number(server.reset_day);
  const resetDay = Number.isInteger(resetNumber) && resetNumber >= 0 && resetNumber <= 31 ? resetNumber : 1;
  const wssEnabled = settingString(settings, 'wss_report_enabled', 'true') === 'true';
  const connectionMode = wssEnabled ? (serverString(server, 'connection_mode', 'auto') || 'auto') : 'http';
  if (schemaVersion >= 5 && connectionMode === 'auto' && wssEnabled && collectInterval === 0) {
    collectInterval = 10;
  }
  const pingMode = serverString(server, 'ping_mode', 'tcp') || 'tcp';
  const params = new URLSearchParams();
  params.set('collect_interval', String(collectInterval));
  params.set('report_interval', String(reportInterval));
  params.set('reset_day', String(resetDay));
  params.set('schema_version', String(schemaVersion));
  params.set('custom_ct', normalizeHost(server.custom_ct || settingString(settings, 'custom_ct')));
  params.set('custom_cu', normalizeHost(server.custom_cu || settingString(settings, 'custom_cu')));
  params.set('custom_cm', normalizeHost(server.custom_cm || settingString(settings, 'custom_cm')));
  params.set('custom_bd', normalizeHost(server.custom_bd || settingString(settings, 'custom_bd')));
  params.set('interface', normalizeHost(server.interface));
  params.set('node_1', normalizeHost(server.node_1 || settingString(settings, 'node_1')));
  params.set('node_2', normalizeHost(server.node_2 || settingString(settings, 'node_2')));
  params.set('node_3', normalizeHost(server.node_3 || settingString(settings, 'node_3')));
  params.set('node_4', normalizeHost(server.node_4 || settingString(settings, 'node_4')));
  params.set('connection_mode', connectionMode);
  params.set('wss_report_interval', String(wssReportInterval));
  params.set('ping_mode', pingMode);
  const hasCorrection = server.rx_correction !== null || server.tx_correction !== null;
  if (server.rx_correction !== null) params.set('rx_correction', String(server.rx_correction));
  if (server.tx_correction !== null) params.set('tx_correction', String(server.tx_correction));
  const body = params.toString();
  // An installed agent decodes the JSON payload into a typed struct, so the
  // numbers stay numbers; a string here makes it drop the whole config.
  const numeric = new Set(['collect_interval', 'report_interval', 'reset_day', 'schema_version', 'wss_report_interval', 'rx_correction', 'tx_correction']);
  const payload: Record<string, string | number> = {};
  for (const [key, value] of params) payload[key] = numeric.has(key) ? Number(value) : value;
  return { body, md5: await md5Hex(body), hasCorrection, payload };
}

export async function describeAgentConfig(server: ServerMeta, settings: SettingsValues, schemaVersion: number): Promise<AgentConfigDescriptor> {
  const descriptor = await buildAgentConfig(server, settings, schemaVersion);
  return { schemaVersion, ...descriptor };
}

export function parseSchemaHeader(request: Request): number | null {
  const raw = request.headers.get('X-Agent-Config-Schema');
  if (raw === null || raw.trim() === '') return null;
  const schema = Number(raw);
  if (!Number.isInteger(schema) || schema < 3 || schema > 7) throw new IngestError(400, 'invalid_schema', 'Unsupported agent config schema');
  return schema;
}

export async function updateResponse(request: Request, server: ServerMeta, settings: SettingsValues): Promise<Response> {
  const schemaVersion = parseSchemaHeader(request);
  if (schemaVersion === null) return new Response('OK', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const descriptor = await describeAgentConfig(server, settings, schemaVersion);
  const clientMd5 = (request.headers.get('X-Agent-Config-Md5') ?? '').trim().toLowerCase();
  if (clientMd5 === descriptor.md5 && !descriptor.hasCorrection) return new Response(null, { status: 204 });
  return new Response(descriptor.body, {
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
      'x-agent-config-md5': descriptor.md5,
      'x-agent-config-schema': String(schemaVersion),
    },
  });
}
