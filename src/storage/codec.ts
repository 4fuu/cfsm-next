import type { HistoryPoint, ProbeKey } from '../shared/types.ts';
import { PROBE_KEYS } from '../shared/types.ts';

export const CHUNK_VERSION = 1;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const HOURS_PER_DAY = 24;

const BASE_HEADER_BYTES = 16;
const DESCRIPTOR_BYTES = 6;
const LOAD_AVG_BYTES = 48;

type FieldType = 'f64' | 'u32' | 'utf8';
type ChunkFieldName = Exclude<keyof HistoryPoint, 'ts'>;

interface FieldDefinition {
  id: number;
  name: ChunkFieldName;
  type: FieldType;
  size: number;
}

const numericFields = [
  'n', 'cpu', 'cpu_max', 'ram_used', 'ram_used_max', 'ram_total', 'swap_used', 'swap_total',
  'disk_used', 'disk_total', 'net_in_speed', 'net_in_speed_max', 'net_out_speed',
  'net_out_speed_max', 'net_rx', 'net_tx', 'net_rx_delta', 'net_tx_delta', 'processes',
  'tcp_conn', 'udp_conn', 'disk_read_bps', 'disk_write_bps', 'disk_read_iops',
  'disk_write_iops', 'disk_await_ms', 'disk_util',
  ...PROBE_KEYS.flatMap((key) => [
    `ping_${key}`,
    ...(key === 'ct' || key === 'cu' || key === 'cm' || key === 'bd' ? [`ping_${key}_max` as const] : []),
    `loss_${key}`,
  ] as const),
] as const satisfies readonly ChunkFieldName[];

export const CHUNK_FIELDS: readonly FieldDefinition[] = [
  ...numericFields.map((name, index) => ({
    id: index + 1,
    name,
    type: name === 'n' ? 'u32' as const : 'f64' as const,
    size: name === 'n' ? 4 : 8,
  })),
  { id: numericFields.length + 1, name: 'load_avg', type: 'utf8', size: LOAD_AVG_BYTES },
];

const FIELD_BY_ID = new Map(CHUNK_FIELDS.map((field) => [field.id, field]));
const PRESENCE_BYTES = Math.ceil(CHUNK_FIELDS.length / 8);
const RECORD_BYTES = PRESENCE_BYTES + CHUNK_FIELDS.reduce((total, field) => total + field.size, 0);
const HEADER_BYTES = BASE_HEADER_BYTES + CHUNK_FIELDS.length * DESCRIPTOR_BYTES;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utcDayStart(ts: number): number {
  if (!Number.isFinite(ts)) throw new TypeError('ts must be finite');
  const date = new Date(ts);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function chunkKey(serverId: string, ts: number): string {
  if (!serverId || serverId.includes('/')) throw new TypeError('server_id must be non-empty and cannot contain "/"');
  const day = utcDayStart(ts);
  return `hist/${serverId}/${new Date(day).toISOString().slice(0, 10)}.bin`;
}

function requireFinite(value: number, field: string): void {
  if (!Number.isFinite(value)) throw new TypeError(`${field} must be finite`);
}

function isNullableField(name: ChunkFieldName): boolean {
  return name.startsWith('ping_') || name.startsWith('loss_');
}

export function encodeChunk(points: readonly HistoryPoint[]): Uint8Array {
  if (points.length === 0) throw new TypeError('a chunk needs at least one hourly bucket');
  const day = utcDayStart(points[0]!.ts);
  const slots = new Map<number, HistoryPoint>();
  for (const point of points) {
    requireFinite(point.ts, 'point.ts');
    if (utcDayStart(point.ts) !== day) throw new RangeError('all points must belong to the same UTC day');
    const slot = Math.floor((point.ts - day) / HOUR_MS);
    if (slot < 0 || slot >= HOURS_PER_DAY || point.ts !== day + slot * HOUR_MS) {
      throw new RangeError('points must be aligned to UTC hour boundaries');
    }
    if (slots.has(slot)) throw new RangeError(`duplicate hourly bucket at ${point.ts}`);
    if (point.n === undefined || !Number.isInteger(point.n) || point.n <= 0 || point.n > 0xffff_ffff) {
      throw new RangeError('n must be a positive unsigned 32-bit integer');
    }
    slots.set(slot, point);
  }

  const bytes = new Uint8Array(HEADER_BYTES + HOURS_PER_DAY * RECORD_BYTES);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint8(0, CHUNK_VERSION);
  view.setUint16(1, HEADER_BYTES, true);
  view.setUint16(3, RECORD_BYTES, true);
  view.setUint8(5, CHUNK_FIELDS.length);
  view.setUint16(6, PRESENCE_BYTES, true);
  view.setInt32(8, Math.floor(day / DAY_MS), true);

  let descriptorOffset = BASE_HEADER_BYTES;
  let recordOffset = PRESENCE_BYTES;
  for (const field of CHUNK_FIELDS) {
    view.setUint8(descriptorOffset, field.id);
    view.setUint8(descriptorOffset + 1, field.type === 'f64' ? 1 : field.type === 'u32' ? 2 : 3);
    view.setUint16(descriptorOffset + 2, recordOffset, true);
    view.setUint16(descriptorOffset + 4, field.size, true);
    descriptorOffset += DESCRIPTOR_BYTES;
    recordOffset += field.size;
  }

  for (const [slot, point] of slots) {
    const recordStart = HEADER_BYTES + slot * RECORD_BYTES;
    let offset = recordStart + PRESENCE_BYTES;
    for (const field of CHUNK_FIELDS) {
      const value = point[field.name];
      if (value !== undefined) {
        const presenceIndex = recordStart + Math.floor((field.id - 1) / 8);
        bytes[presenceIndex] = bytes[presenceIndex]! | (1 << ((field.id - 1) % 8));
      }
      if (field.type === 'utf8') {
        if (value !== undefined && typeof value !== 'string') throw new TypeError(`${field.name} must be a string`);
        const encoded = textEncoder.encode(value ?? '');
        if (encoded.length > field.size) throw new RangeError(`${field.name} exceeds ${field.size} bytes`);
        bytes.set(encoded, offset);
      } else if (field.type === 'u32') {
        if (value !== undefined && typeof value !== 'number') throw new TypeError(`${field.name} must be a number`);
        view.setUint32(offset, value ?? 0, true);
      } else if (value === null) {
        if (!isNullableField(field.name)) throw new TypeError(`${field.name} cannot be null`);
        view.setFloat64(offset, NaN, true);
      } else if (value === undefined) {
        view.setFloat64(offset, 0, true);
      } else {
        if (typeof value !== 'number') throw new TypeError(`${field.name} must be a number or null`);
        requireFinite(value, field.name);
        view.setFloat64(offset, value, true);
      }
      offset += field.size;
    }
  }
  return bytes;
}

export function decodeChunk(input: Uint8Array | ArrayBuffer): HistoryPoint[] {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < BASE_HEADER_BYTES) throw new RangeError('truncated chunk header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint8(0) !== CHUNK_VERSION) {
    throw new Error(`unsupported chunk version ${view.getUint8(0)}; expected ${CHUNK_VERSION}`);
  }
  const headerBytes = view.getUint16(1, true);
  const recordBytes = view.getUint16(3, true);
  const fieldCount = view.getUint8(5);
  const presenceBytes = view.getUint16(6, true);
  if (headerBytes < BASE_HEADER_BYTES || headerBytes > bytes.length) throw new RangeError('invalid chunk header length');
  if (fieldCount === 0 || recordBytes === 0) throw new RangeError('invalid chunk field list');
  if (presenceBytes !== Math.ceil(fieldCount / 8)) throw new RangeError('invalid presence bitmap size');
  if (headerBytes !== BASE_HEADER_BYTES + fieldCount * DESCRIPTOR_BYTES) throw new RangeError('invalid chunk field count');
  const expectedBytes = headerBytes + HOURS_PER_DAY * recordBytes;
  if (bytes.length < expectedBytes) throw new RangeError(`truncated chunk: expected ${expectedBytes} bytes, got ${bytes.length}`);
  if (bytes.length > expectedBytes) throw new RangeError('chunk has trailing bytes');

  const fields: Array<{ field: FieldDefinition; offset: number }> = [];
  const occupied = new Set<number>();
  for (let byte = 0; byte < presenceBytes; byte += 1) occupied.add(byte);
  for (let index = 0; index < fieldCount; index += 1) {
    const offset = BASE_HEADER_BYTES + index * DESCRIPTOR_BYTES;
    const id = view.getUint8(offset);
    const typeCode = view.getUint8(offset + 1);
    const fieldOffset = view.getUint16(offset + 2, true);
    const size = view.getUint16(offset + 4, true);
    const definition = FIELD_BY_ID.get(id);
    if (!definition) throw new Error(`unknown chunk field id ${id}`);
    const type: FieldType = typeCode === 1 ? 'f64' : typeCode === 2 ? 'u32' : typeCode === 3 ? 'utf8' : (() => {
      throw new Error(`unknown chunk field type ${typeCode}`);
    })();
    if (type !== definition.type || size !== definition.size) throw new Error(`invalid descriptor for ${definition.name}`);
    if (fieldOffset < presenceBytes || fieldOffset + size > recordBytes) throw new RangeError('field extends past the record width');
    for (let byte = fieldOffset; byte < fieldOffset + size; byte += 1) {
      if (occupied.has(byte)) throw new RangeError('overlapping chunk fields');
      occupied.add(byte);
    }
    fields.push({ field: { ...definition, type }, offset: fieldOffset });
  }
  if (fields.length !== CHUNK_FIELDS.length) throw new Error('incomplete chunk field list');

  const day = view.getInt32(8, true) * DAY_MS;
  if (!Number.isSafeInteger(day) || utcDayStart(day) !== day) throw new RangeError('invalid chunk day');
  const points: HistoryPoint[] = [];
  for (let slot = 0; slot < HOURS_PER_DAY; slot += 1) {
    const recordOffset = headerBytes + slot * recordBytes;
    const present = (id: number) => (bytes[recordOffset + Math.floor((id - 1) / 8)]! & (1 << ((id - 1) % 8))) !== 0;
    const nField = fields.find(({ field }) => field.name === 'n')!;
    if (!present(nField.field.id)) continue;
    const n = view.getUint32(recordOffset + nField.offset, true);
    if (n === 0) continue;
    const point: HistoryPoint = { ts: day + slot * HOUR_MS, n };
    for (const { field, offset: fieldOffset } of fields) {
      if (field.name === 'n' || !present(field.id)) continue;
      const offset = recordOffset + fieldOffset;
      if (field.type === 'utf8') {
        const raw = bytes.subarray(offset, offset + field.size);
        let end = raw.length;
        while (end > 0 && raw[end - 1] === 0) end -= 1;
        point.load_avg = textDecoder.decode(raw.subarray(0, end));
      } else if (field.type === 'u32') {
        point.n = view.getUint32(offset, true);
      } else {
        const value = view.getFloat64(offset, true);
        if (Number.isNaN(value)) {
          if (!isNullableField(field.name)) throw new RangeError(`invalid NaN for ${field.name}`);
          point[field.name as `ping_${ProbeKey}` | `loss_${ProbeKey}`] = null;
        } else {
          point[field.name as Exclude<ChunkFieldName, 'load_avg'>] = value;
        }
      }
    }
    points.push(point);
  }
  return points;
}

export function describeChunk(input: Uint8Array | ArrayBuffer): Array<{ name: ChunkFieldName; type: FieldType; size: number }> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < BASE_HEADER_BYTES) throw new RangeError('truncated chunk header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fieldCount = view.getUint8(5);
  const fields: Array<{ name: ChunkFieldName; type: FieldType; size: number }> = [];
  for (let index = 0; index < fieldCount; index += 1) {
    const offset = BASE_HEADER_BYTES + index * DESCRIPTOR_BYTES;
    const definition = FIELD_BY_ID.get(view.getUint8(offset));
    if (!definition) throw new Error('unknown chunk field');
    fields.push({ name: definition.name, type: definition.type, size: view.getUint16(offset + 4, true) });
  }
  return fields;
}
