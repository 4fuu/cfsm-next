import type { HistoryPoint, ProbeKey, Sample } from '../shared/types.ts';
import { PROBE_KEYS } from '../shared/types.ts';
import type { RollupBucket } from './rollup.ts';

export const CHUNK_VERSION = 3;
const LEGACY_CHUNK_VERSION = 2;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const HOURS_PER_DAY = 24;

const BASE_HEADER_BYTES = 16;
const DESCRIPTOR_BYTES = 6;
const LOAD_AVG_BYTES = 24;
const BOOT_TIME_BYTES = 32;
const FIELD_NAME_BYTES = 32;

export type ChunkKind = 'samples' | 'rollups' | 'checkpoint';
export type ChunkValue = number | string | null;
export type ChunkRecord = Record<string, ChunkValue | undefined>;
export interface StoredSample extends Sample {
  agentVersion?: string;
}
type FieldType = 'f32' | 'f64' | 'u8' | 'u16' | 'u32' | 'utf8';

interface FieldDefinition {
  id: number;
  name: string;
  type: FieldType;
  size: number;
}

const KIND_CODES: Record<ChunkKind, number> = { samples: 1, rollups: 2, checkpoint: 3 };
const CODE_KINDS = new Map(Object.entries(KIND_CODES).map(([kind, code]) => [code, kind as ChunkKind]));

function field(name: string, type: FieldType, size = typeSize(type)): Omit<FieldDefinition, 'id'> {
  return { name, type, size };
}

function typeSize(type: FieldType): number {
  if (type === 'f32' || type === 'u32') return 4;
  if (type === 'f64') return 8;
  if (type === 'u16') return 2;
  if (type === 'u8') return 1;
  return 0;
}

const legacySampleFields = [
  field('ts', 'f64'),
  field('cpu', 'f32'),
  field('load_avg', 'utf8', LOAD_AVG_BYTES),
  field('net_in_speed', 'f32'),
  field('net_out_speed', 'f32'),
  field('net_rx', 'f64'),
  field('net_tx', 'f64'),
  field('ram_used', 'f32'),
  field('ram_total', 'f32'),
  field('swap_used', 'f32'),
  field('swap_total', 'f32'),
  field('disk_used', 'f32'),
  field('disk_total', 'f32'),
  field('disk_read_bps', 'f32'),
  field('disk_write_bps', 'f32'),
  field('disk_read_iops', 'f32'),
  field('disk_write_iops', 'f32'),
  field('disk_await_ms', 'f32'),
  field('disk_util', 'f32'),
  field('processes', 'u32'),
  field('tcp_conn', 'u32'),
  field('udp_conn', 'u32'),
  field('boot_time', 'utf8', BOOT_TIME_BYTES),
  ...PROBE_KEYS.flatMap((key) => [field(`ping_${key}`, 'f32'), field(`loss_${key}`, 'f32')]),
];

const sampleFields = [
  ...legacySampleFields,
  field('cpu_cores', 'u16'),
  field('arch', 'utf8', 16),
  field('os', 'utf8', 32),
  field('kernel_version', 'utf8', 64),
  field('cpu_info', 'utf8', 128),
  field('gpu_info', 'utf8', 512),
  field('ip_v4', 'utf8', 16),
  field('ip_v6', 'utf8', 46),
  field('agent_version', 'utf8', 32),
];

const rollupFields = [
  field('ts', 'f64'),
  field('n', 'u32'),
  field('cpu', 'f32'),
  field('cpu_max', 'f32'),
  field('ram_used', 'f32'),
  field('ram_used_max', 'f32'),
  field('swap_used', 'f32'),
  field('disk_used', 'f32'),
  field('net_in_speed', 'f32'),
  field('net_in_speed_max', 'f32'),
  field('net_out_speed', 'f32'),
  field('net_out_speed_max', 'f32'),
  field('net_rx_delta', 'f64'),
  field('net_tx_delta', 'f64'),
  field('load_avg', 'utf8', LOAD_AVG_BYTES),
  field('processes', 'f32'),
  field('tcp_conn', 'f32'),
  field('udp_conn', 'f32'),
  field('disk_util', 'f32'),
  ...PROBE_KEYS.flatMap((key) => [
    field(`ping_${key}`, 'f32'),
    ...(key === 'ct' || key === 'cu' || key === 'cm' || key === 'bd' ? [field(`ping_${key}_max`, 'f32')] : []),
    field(`loss_${key}`, 'f32'),
    field(`ping_${key}_n`, 'u16'),
    field(`loss_${key}_n`, 'u16'),
  ]),
];

const legacyCheckpointFields = [...new Map([
  field('type', 'u8'),
  field('step', 'u32'),
  field('bucket_ts', 'f64'),
  field('field', 'utf8', FIELD_NAME_BYTES),
  field('sum', 'f64'),
  field('count', 'u32'),
  field('max', 'f64'),
  ...legacySampleFields,
  ...rollupFields,
].map((definition) => [definition.name, definition])).values()];

const checkpointFields = [...new Map([
  field('type', 'u8'),
  field('step', 'u32'),
  field('bucket_ts', 'f64'),
  field('field', 'utf8', FIELD_NAME_BYTES),
  field('sum', 'f64'),
  field('count', 'u32'),
  field('max', 'f64'),
  ...sampleFields,
  ...rollupFields,
].map((definition) => [definition.name, definition])).values()];

function withIds(fields: Array<Omit<FieldDefinition, 'id'>>): FieldDefinition[] {
  return fields.map((definition, index) => ({ ...definition, id: index + 1 }));
}

const FIELDS: Record<ChunkKind, FieldDefinition[]> = {
  samples: withIds(sampleFields),
  rollups: withIds(rollupFields),
  checkpoint: withIds(checkpointFields),
};
const LEGACY_FIELDS: Record<ChunkKind, FieldDefinition[]> = {
  samples: withIds(legacySampleFields),
  rollups: withIds(rollupFields),
  checkpoint: withIds(legacyCheckpointFields),
};
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function fieldsForVersion(kind: ChunkKind, version: number): FieldDefinition[] | undefined {
  if (version === CHUNK_VERSION) return FIELDS[kind];
  if (version === LEGACY_CHUNK_VERSION) return LEGACY_FIELDS[kind];
  return undefined;
}

function isNullable(name: string): boolean {
  return name.startsWith('ping_') || name.startsWith('loss_');
}

export function utcDayStart(ts: number): number {
  if (!Number.isFinite(ts)) throw new TypeError('ts must be finite');
  const date = new Date(ts);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function utcMonthStart(ts: number): number {
  if (!Number.isFinite(ts)) throw new TypeError('ts must be finite');
  const date = new Date(ts);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
}

function encodeValue(view: DataView, bytes: Uint8Array, offset: number, definition: FieldDefinition, value: ChunkValue): void {
  if (definition.type === 'utf8') {
    if (typeof value !== 'string') throw new TypeError(`${definition.name} must be a string`);
    const encoded = textEncoder.encode(value);
    if (encoded.length > definition.size) throw new RangeError(`${definition.name} exceeds ${definition.size} bytes`);
    bytes.set(encoded, offset);
    return;
  }
  if (typeof value !== 'number') throw new TypeError(`${definition.name} must be numeric`);
  if (!Number.isFinite(value)) throw new TypeError(`${definition.name} must be finite`);
  if (definition.type === 'f32') {
    const narrowed = Math.fround(value);
    if (!Number.isFinite(narrowed)) throw new RangeError(`${definition.name} exceeds f32 range`);
    view.setFloat32(offset, narrowed, true);
  } else if (definition.type === 'f64') {
    view.setFloat64(offset, value, true);
  } else {
    if (!Number.isInteger(value) || value < 0) throw new TypeError(`${definition.name} must be an unsigned integer`);
    const maximum = definition.type === 'u8' ? 0xff : definition.type === 'u16' ? 0xffff : 0xffff_ffff;
    if (value > maximum) throw new RangeError(`${definition.name} exceeds ${definition.type}`);
    if (definition.type === 'u8') view.setUint8(offset, value);
    else if (definition.type === 'u16') view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
  }
}

export function encodeChunk(kind: ChunkKind, records: readonly ChunkRecord[]): Uint8Array {
  const fields = FIELDS[kind];
  const fieldByName = new Map(fields.map((definition) => [definition.name, definition]));
  const presenceBytes = Math.ceil(fields.length / 8);
  let recordBytes = presenceBytes;
  for (const definition of fields) recordBytes += definition.size;
  const headerBytes = BASE_HEADER_BYTES + fields.length * DESCRIPTOR_BYTES;
  if (records.length > 0xffff_ffff) throw new RangeError('too many chunk records');
  const bytes = new Uint8Array(headerBytes + records.length * recordBytes);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, CHUNK_VERSION);
  view.setUint16(1, headerBytes, true);
  view.setUint16(3, recordBytes, true);
  view.setUint8(5, fields.length);
  view.setUint8(6, KIND_CODES[kind]);
  view.setUint32(8, records.length, true);
  view.setUint16(12, presenceBytes, true);

  let descriptorOffset = BASE_HEADER_BYTES;
  let fieldOffset = presenceBytes;
  for (const definition of fields) {
    view.setUint8(descriptorOffset, definition.id);
    view.setUint8(descriptorOffset + 1, definition.type === 'f32' ? 1 : definition.type === 'f64' ? 2 : definition.type === 'u8' ? 3 : definition.type === 'u16' ? 4 : definition.type === 'u32' ? 5 : 6);
    view.setUint16(descriptorOffset + 2, fieldOffset, true);
    view.setUint16(descriptorOffset + 4, definition.size, true);
    descriptorOffset += DESCRIPTOR_BYTES;
    fieldOffset += definition.size;
  }

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    const recordStart = headerBytes + index * recordBytes;
    let offset = recordStart + presenceBytes;
    for (const definition of fields) {
      const value = record[definition.name];
      if (value === undefined) {
        offset += definition.size;
        continue;
      }
      if (value === null) {
        if (!isNullable(definition.name)) throw new TypeError(`${definition.name} cannot be null`);
        const presenceIndex = recordStart + Math.floor((definition.id - 1) / 8);
        bytes[presenceIndex] = bytes[presenceIndex]! | (1 << ((definition.id - 1) % 8));
        view.setFloat32(offset, NaN, true);
      } else {
        const presenceIndex = recordStart + Math.floor((definition.id - 1) / 8);
        bytes[presenceIndex] = bytes[presenceIndex]! | (1 << ((definition.id - 1) % 8));
        encodeValue(view, bytes, offset, definition, value);
      }
      offset += definition.size;
    }
    for (const name of Object.keys(record)) {
      if (record[name] !== undefined && !fieldByName.has(name)) throw new TypeError(`unknown ${kind} field ${name}`);
    }
  }
  return bytes;
}

export function decodeChunk(kind: ChunkKind, input: Uint8Array | ArrayBuffer): ChunkRecord[] {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < BASE_HEADER_BYTES) throw new RangeError('truncated chunk header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint8(0);
  const expectedFields = fieldsForVersion(kind, version);
  if (!expectedFields) throw new Error(`unsupported chunk version ${version}; expected ${LEGACY_CHUNK_VERSION} or ${CHUNK_VERSION}`);
  const headerBytes = view.getUint16(1, true);
  const recordBytes = view.getUint16(3, true);
  const fieldCount = view.getUint8(5);
  const kindCode = view.getUint8(6);
  const recordCount = view.getUint32(8, true);
  const presenceBytes = view.getUint16(12, true);
  if (CODE_KINDS.get(kindCode) !== kind) throw new Error(`chunk kind ${kindCode} does not match ${kind}`);
  if (headerBytes < BASE_HEADER_BYTES || headerBytes > bytes.length) throw new RangeError('invalid chunk header length');
  if (fieldCount === 0 || recordBytes === 0 || presenceBytes !== Math.ceil(fieldCount / 8)) throw new RangeError('invalid chunk field list');
  if (headerBytes !== BASE_HEADER_BYTES + fieldCount * DESCRIPTOR_BYTES) throw new RangeError('invalid chunk field count');
  const expectedBytes = headerBytes + recordCount * recordBytes;
  if (bytes.length < expectedBytes) throw new RangeError(`truncated chunk: expected ${expectedBytes} bytes, got ${bytes.length}`);
  if (bytes.length > expectedBytes) throw new RangeError('chunk has trailing bytes');

  const fields: Array<{ definition: FieldDefinition; offset: number }> = [];
  const occupied = new Set<number>();
  for (let byte = 0; byte < presenceBytes; byte += 1) occupied.add(byte);
  for (let index = 0; index < fieldCount; index += 1) {
    const descriptorOffset = BASE_HEADER_BYTES + index * DESCRIPTOR_BYTES;
    const id = view.getUint8(descriptorOffset);
    const typeCode = view.getUint8(descriptorOffset + 1);
    const offset = view.getUint16(descriptorOffset + 2, true);
    const size = view.getUint16(descriptorOffset + 4, true);
    const definition = expectedFields[id - 1];
    if (!definition || definition.id !== id) throw new Error(`unknown chunk field id ${id}`);
    const type: FieldType = typeCode === 1 ? 'f32' : typeCode === 2 ? 'f64' : typeCode === 3 ? 'u8' : typeCode === 4 ? 'u16' : typeCode === 5 ? 'u32' : typeCode === 6 ? 'utf8' : (() => {
      throw new Error(`unknown chunk field type ${typeCode}`);
    })();
    if (type !== definition.type || size !== definition.size) throw new Error(`invalid descriptor for ${definition.name}`);
    if (offset < presenceBytes || offset + size > recordBytes) throw new RangeError('field extends past the record width');
    for (let byte = offset; byte < offset + size; byte += 1) {
      if (occupied.has(byte)) throw new RangeError('overlapping chunk fields');
      occupied.add(byte);
    }
    fields.push({ definition, offset });
  }
  if (fields.length !== expectedFields.length) throw new Error('incomplete chunk field list');

  const records: ChunkRecord[] = [];
  for (let index = 0; index < recordCount; index += 1) {
    const recordStart = headerBytes + index * recordBytes;
    const record: ChunkRecord = {};
    for (const { definition, offset: fieldOffset } of fields) {
      const present = (bytes[recordStart + Math.floor((definition.id - 1) / 8)]! & (1 << ((definition.id - 1) % 8))) !== 0;
      if (!present) continue;
      const offset = recordStart + fieldOffset;
      if (definition.type === 'utf8') {
        const raw = bytes.subarray(offset, offset + definition.size);
        let end = raw.length;
        while (end > 0 && raw[end - 1] === 0) end -= 1;
        record[definition.name] = textDecoder.decode(raw.subarray(0, end));
      } else if (definition.type === 'f32' || definition.type === 'f64') {
        const value = definition.type === 'f32' ? view.getFloat32(offset, true) : view.getFloat64(offset, true);
        if (Number.isNaN(value)) {
          if (!isNullable(definition.name)) throw new RangeError(`invalid NaN for ${definition.name}`);
          record[definition.name] = null;
        } else {
          record[definition.name] = value;
        }
      } else if (definition.type === 'u8') record[definition.name] = view.getUint8(offset);
      else if (definition.type === 'u16') record[definition.name] = view.getUint16(offset, true);
      else record[definition.name] = view.getUint32(offset, true);
    }
    records.push(record);
  }
  return records;
}

export function describeChunk(input: Uint8Array | ArrayBuffer): { kind: ChunkKind; fields: Array<{ name: string; type: FieldType; size: number }> } {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < BASE_HEADER_BYTES) throw new RangeError('truncated chunk header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = CODE_KINDS.get(view.getUint8(6));
  if (!kind) throw new Error('unknown chunk kind');
  const expectedFields = fieldsForVersion(kind, view.getUint8(0));
  if (!expectedFields) throw new Error(`unsupported chunk version ${view.getUint8(0)}`);
  const fieldCount = view.getUint8(5);
  return {
    kind,
    fields: expectedFields.slice(0, fieldCount).map((definition, index) => ({
      name: definition.name,
      type: definition.type,
      size: view.getUint16(BASE_HEADER_BYTES + index * DESCRIPTOR_BYTES + 4, true),
    })),
  };
}

function textRecord(value: unknown, size: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value);
  const encoded = textEncoder.encode(text);
  if (encoded.length <= size) return text;
  let end = size;
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end -= 1;
  return textDecoder.decode(encoded.subarray(0, end));
}

function gpuRecord(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text;
}

export function sampleRecord(sample: StoredSample): ChunkRecord {
  const metrics = sample.metrics;
  return {
    ts: sample.ts,
    cpu: metrics.cpu === undefined ? undefined : Number(metrics.cpu),
    load_avg: metrics.load_avg,
    net_in_speed: metrics.net_in_speed === undefined ? undefined : Number(metrics.net_in_speed),
    net_out_speed: metrics.net_out_speed === undefined ? undefined : Number(metrics.net_out_speed),
    net_rx: metrics.net_rx === undefined ? undefined : Number(metrics.net_rx),
    net_tx: metrics.net_tx === undefined ? undefined : Number(metrics.net_tx),
    ram_used: metrics.ram_used === undefined ? undefined : Number(metrics.ram_used),
    ram_total: metrics.ram_total === undefined ? undefined : Number(metrics.ram_total),
    swap_used: metrics.swap_used === undefined ? undefined : Number(metrics.swap_used),
    swap_total: metrics.swap_total === undefined ? undefined : Number(metrics.swap_total),
    disk_used: metrics.disk_used === undefined ? undefined : Number(metrics.disk_used),
    disk_total: metrics.disk_total === undefined ? undefined : Number(metrics.disk_total),
    disk_read_bps: metrics.disk?.read_bps,
    disk_write_bps: metrics.disk?.write_bps,
    disk_read_iops: metrics.disk?.read_iops,
    disk_write_iops: metrics.disk?.write_iops,
    disk_await_ms: metrics.disk?.await_ms,
    disk_util: metrics.disk?.util,
    processes: metrics.processes === undefined ? undefined : Number(metrics.processes),
    tcp_conn: metrics.tcp_conn === undefined ? undefined : Number(metrics.tcp_conn),
    udp_conn: metrics.udp_conn === undefined ? undefined : Number(metrics.udp_conn),
    boot_time: metrics.boot_time === undefined ? undefined : String(metrics.boot_time),
    cpu_cores: metrics.cpu_cores === undefined ? undefined : Number(metrics.cpu_cores),
    arch: textRecord(metrics.arch, 16),
    os: textRecord(metrics.os, 32),
    kernel_version: textRecord(metrics.kernel_version, 64),
    cpu_info: textRecord(metrics.cpu_info, 128),
    gpu_info: textRecord(gpuRecord(metrics.gpu_info), 512),
    ip_v4: textRecord(metrics.ip_v4, 16),
    ip_v6: textRecord(metrics.ip_v6, 46),
    agent_version: textRecord(sample.agentVersion, 32),
    ...Object.fromEntries(PROBE_KEYS.flatMap((key) => [
      [`ping_${key}`, probeRecord(metrics[`ping_${key}`])],
      [`loss_${key}`, probeRecord(metrics[`loss_${key}`])],
    ])),
  };
}

function probeRecord(value: Sample['metrics'][`ping_${ProbeKey}`]): ChunkValue | undefined {
  if (value === false) return -1;
  if (value === null) return null;
  if (value === undefined) return undefined;
  return Number(value);
}

export function sampleFromRecord(record: ChunkRecord): StoredSample {
  const metrics: Sample['metrics'] = {};
  for (const key of ['cpu', 'net_in_speed', 'net_out_speed', 'net_rx', 'net_tx', 'ram_used', 'ram_total', 'swap_used', 'swap_total', 'disk_used', 'disk_total', 'processes', 'tcp_conn', 'udp_conn', 'cpu_cores'] as const) {
    const value = record[key];
    if (typeof value === 'number') metrics[key] = value;
  }
  for (const key of ['read_bps', 'write_bps', 'read_iops', 'write_iops', 'await_ms', 'util'] as const) {
    const value = record[`disk_${key}`];
    if (typeof value === 'number') metrics.disk = { ...metrics.disk, [key]: value };
  }
  for (const key of ['load_avg', 'boot_time', 'arch', 'os', 'kernel_version', 'cpu_info', 'ip_v4', 'ip_v6'] as const) {
    const value = record[key];
    if (typeof value === 'string') metrics[key] = value;
  }
  if (typeof record.gpu_info === 'string' && record.gpu_info.length > 0) {
    try {
      const gpu = JSON.parse(record.gpu_info) as unknown;
      if (Array.isArray(gpu)) metrics.gpu_info = gpu as Sample['metrics']['gpu_info'];
    } catch {
      // A legacy GPU string is not structured data.
    }
  }
  for (const key of PROBE_KEYS) {
    const ping = record[`ping_${key}`];
    const loss = record[`loss_${key}`];
    if (ping === null || typeof ping === 'number') metrics[`ping_${key}`] = ping === -1 ? false : ping;
    if (loss === null || typeof loss === 'number') metrics[`loss_${key}`] = loss === -1 ? false : loss;
  }
  return {
    ts: Number(record.ts),
    metrics,
    ...(typeof record.agent_version === 'string' ? { agentVersion: record.agent_version } : {}),
  };
}

export function encodeRollupChunk(points: readonly HistoryPoint[]): Uint8Array {
  const names = new Set(rollupFields.map((field) => field.name));
  return encodeChunk('rollups', points.map((point) => Object.fromEntries(Object.entries(point).filter(([name]) => names.has(name)))));
}

export function decodeRollupChunk(input: Uint8Array | ArrayBuffer): RollupBucket[] {
  return decodeChunk('rollups', input) as unknown as RollupBucket[];
}

export function checkpointRecordTypes(): { latest: number; raw: number; state: number; previous: number; fiveMinute: number; hourly: number } {
  return { latest: 1, raw: 2, state: 3, previous: 4, fiveMinute: 5, hourly: 6 };
}
