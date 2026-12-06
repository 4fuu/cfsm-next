import { DatabaseSync } from 'node:sqlite';
import {
  DAY_MS,
  HOUR_MS,
  HISTORY_SCHEMA_SQL,
  RETENTION,
  chunkKey,
  chooseBucketStep,
  createRollupReducer,
  encodeChunk,
  rollupRowFromBucket,
  sampleRowFromSample,
} from '../../src/storage/index.ts';

const SERVER_COUNT = 6;
const SERVERS = Array.from({ length: SERVER_COUNT }, (_, index) => `server-${index + 1}`);
const DAY_START = Date.UTC(2026, 11, 6);
const MINUTES_PER_DAY = 1_440;

function metricsAt(serverIndex, minute) {
  const wave = Math.sin((minute / 60) * 2.2 + serverIndex);
  return {
    cpu: 12 + 6 * wave + (minute % 17) / 10,
    load_avg: `${(0.4 + wave * 0.2).toFixed(2)} 0.35 0.30`,
    net_in_speed: Math.round(20_000 + 12_000 * wave + (minute % 23) * 100),
    net_out_speed: Math.round(12_000 + 6_000 * wave + (minute % 19) * 100),
    net_rx: 1_000_000_000 + serverIndex * 1_000_000_000 + minute * 20_000,
    net_tx: 2_000_000_000 + serverIndex * 1_000_000_000 + minute * 12_000,
    ram_used: Math.round(420 + 60 * wave + (minute % 11)),
    swap_used: 63,
    disk_used: 5_905 + (minute % 7),
    disk: {
      read_bps: (minute % 31) * 1_000,
      write_bps: 8_000 + (minute % 23) * 500,
      read_iops: (minute % 5) * 0.4,
      write_iops: 1 + (minute % 4) * 0.5,
      await_ms: 0.3 + (minute % 9) * 0.05,
      util: (minute % 13) * 0.2,
    },
    processes: 115 + (minute % 8),
    tcp_conn: 15 + (minute % 5),
    udp_conn: 6,
    boot_time: 1_700_000_000_000 + serverIndex,
    ping_ct: Math.round(150 + wave * 8 + (minute % 7)),
    ping_cu: Math.round(170 + wave * 6 + (minute % 5)),
    ping_cm: Math.round(190 + wave * 10 + (minute % 9)),
    ping_bd: null,
    ping_node_1: null,
    ping_node_2: null,
    ping_node_3: null,
    ping_node_4: null,
    loss_ct: 0,
    loss_cu: 0,
    loss_cm: minute % 120 === 0 ? 100 : 0,
    loss_bd: null,
    loss_node_1: null,
    loss_node_2: null,
    loss_node_3: null,
    loss_node_4: null,
  };
}

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

const rawRows = [];
const minuteBuckets = [];
const fiveMinuteBuckets = [];
const hourlyBuckets = [];
const reducers = SERVERS.map(() => ({
  '1m': createRollupReducer(['1m']),
  '5m': createRollupReducer(['5m']),
  '1h': createRollupReducer(['1h']),
}));

for (let serverIndex = 0; serverIndex < SERVERS.length; serverIndex += 1) {
  for (let minute = 0; minute < MINUTES_PER_DAY; minute += 1) {
    const sample = { ts: DAY_START + minute * 60_000, metrics: metricsAt(serverIndex, minute) };
    rawRows.push(sampleRowFromSample(SERVERS[serverIndex], sample));
    for (const bucket of reducers[serverIndex]['1m'].push(sample)) minuteBuckets.push({ serverId: SERVERS[serverIndex], bucket });
    for (const bucket of reducers[serverIndex]['5m'].push(sample)) fiveMinuteBuckets.push({ serverId: SERVERS[serverIndex], bucket });
    for (const bucket of reducers[serverIndex]['1h'].push(sample)) hourlyBuckets.push({ serverId: SERVERS[serverIndex], bucket });
  }
  for (const bucket of reducers[serverIndex]['1m'].end()) minuteBuckets.push({ serverId: SERVERS[serverIndex], bucket });
  for (const bucket of reducers[serverIndex]['5m'].end()) fiveMinuteBuckets.push({ serverId: SERVERS[serverIndex], bucket });
  for (const bucket of reducers[serverIndex]['1h'].end()) hourlyBuckets.push({ serverId: SERVERS[serverIndex], bucket });
}

const minuteRows = minuteBuckets.map(({ serverId, bucket }) => rollupRowFromBucket(serverId, '1m', bucket));
const fiveMinuteRows = fiveMinuteBuckets.map(({ serverId, bucket }) => rollupRowFromBucket(serverId, '5m', bucket));
const hourlyRows = hourlyBuckets.map(({ serverId, bucket }) => rollupRowFromBucket(serverId, '1h', bucket));
const chunks = SERVERS.map((serverId) => encodeChunk(hourlyBuckets.filter((entry) => entry.serverId === serverId).map(({ bucket }) => bucket)));
const rawBytes = rawRows.reduce((sum, row) => sum + jsonBytes(row), 0);
const minuteBytes = minuteRows.reduce((sum, row) => sum + jsonBytes(row), 0);
const fiveMinuteBytes = fiveMinuteRows.reduce((sum, row) => sum + jsonBytes(row), 0);
const hourlyBytes = hourlyRows.reduce((sum, row) => sum + jsonBytes(row), 0);
const r2BytesPerDay = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);

function measureRetainedD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA journal_mode = OFF');
  db.exec('PRAGMA synchronous = OFF');
  db.exec(HISTORY_SCHEMA_SQL);
  const insertSample = db.prepare(`INSERT INTO samples (${Object.keys(rawRows[0]).join(', ')})
    VALUES (${Object.keys(rawRows[0]).map(() => '?').join(', ')})`);
  const insertRollup = db.prepare(`INSERT INTO rollups (${Object.keys(minuteRows[0]).join(', ')})
    VALUES (${Object.keys(minuteRows[0]).map(() => '?').join(', ')})`);

  db.exec('BEGIN');
  for (let day = 0; day < RETENTION.rawHours / 24; day += 1) {
    for (const row of rawRows) {
      const values = Object.values(row);
      values[1] = Number(values[1]) + day * DAY_MS;
      insertSample.run(...values);
    }
  }
  db.exec('COMMIT');

  db.exec('BEGIN');
  for (let day = 1; day <= RETENTION.minuteDays; day += 1) {
    for (const row of minuteRows) {
      const values = Object.values(row);
      values[2] = Number(values[2]) + day * DAY_MS;
      insertRollup.run(...values);
    }
  }
  for (let day = 1; day <= RETENTION.fiveMinuteDays; day += 1) {
    for (const row of fiveMinuteRows) {
      const values = Object.values(row);
      values[2] = Number(values[2]) + day * DAY_MS;
      insertRollup.run(...values);
    }
  }
  db.exec('COMMIT');

  const pageCount = Number(db.prepare('PRAGMA page_count').get().page_count);
  const pageSize = Number(db.prepare('PRAGMA page_size').get().page_size);
  const counts = Object.fromEntries(['samples', 'rollups'].map((table) => [
    table,
    Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n),
  ]));
  const readRows = (sql, ...params) => db.prepare(sql).all(...params).length;
  const serverId = SERVERS[0];
  const rawEnd = DAY_START + 2 * DAY_MS;
  const minuteEnd = DAY_START + 31 * DAY_MS;
  const fiveMinuteEnd = DAY_START + 366 * DAY_MS;
  const queries = {
    '1h': readRows('SELECT ts FROM samples WHERE server_id = ? AND ts >= ? AND ts < ?', serverId, rawEnd - HOUR_MS, rawEnd),
    '24h': readRows('SELECT ts FROM samples WHERE server_id = ? AND ts >= ? AND ts < ?', serverId, rawEnd - DAY_MS, rawEnd),
    '30d': readRows('SELECT bucket_ts FROM rollups WHERE server_id = ? AND resolution = ? AND bucket_ts >= ? AND bucket_ts < ?', serverId, '1m', minuteEnd - 30 * DAY_MS, minuteEnd),
    '1y': readRows('SELECT bucket_ts FROM rollups WHERE server_id = ? AND resolution = ? AND bucket_ts >= ? AND bucket_ts < ?', serverId, '5m', fiveMinuteEnd - 365 * DAY_MS, fiveMinuteEnd),
  };
  db.close();
  return { bytes: pageCount * pageSize, counts, queries };
}

const retained = measureRetainedD1();
const r2Days = 1_827;
const r2Objects = SERVER_COUNT * r2Days;
const r2Bytes = r2Objects * chunks[0].byteLength;
const r2PutsPerDay = SERVER_COUNT * 24;
const d1Writes = rawRows.length + minuteRows.length + fiveMinuteRows.length + hourlyRows.length;

console.log('Storage bench — 6 servers, 60 s reporting, one UTC day');
console.log('');
console.log('| Tier | Rows/buckets written per day | D1 statements/day | Payload bytes/day | R2 Class A/day |');
console.log('|---|---:|---:|---:|---:|');
console.log(`| Raw | ${rawRows.length.toLocaleString('en-US')} | ${(SERVER_COUNT * MINUTES_PER_DAY).toLocaleString('en-US')} | ${rawBytes.toLocaleString('en-US')} | 0 |`);
console.log(`| 1-minute | ${minuteRows.length.toLocaleString('en-US')} | ${(SERVER_COUNT * MINUTES_PER_DAY).toLocaleString('en-US')} | ${minuteBytes.toLocaleString('en-US')} | 0 |`);
console.log(`| 5-minute | ${fiveMinuteRows.length.toLocaleString('en-US')} | ${(SERVER_COUNT * 288).toLocaleString('en-US')} | ${fiveMinuteBytes.toLocaleString('en-US')} | 0 |`);
console.log(`| 1-hour | ${hourlyRows.length.toLocaleString('en-US')} | ${(SERVER_COUNT * 24).toLocaleString('en-US')} | ${hourlyBytes.toLocaleString('en-US')} | ${r2PutsPerDay} |`);
console.log('');
console.log(`D1 rows written/day: ${d1Writes.toLocaleString('en-US')} (${(d1Writes / 100_000 * 100).toFixed(2)}% of the 100,000 free rows/day).`);
console.log(`D1 statements/day: ${d1Writes.toLocaleString('en-US')}; maximum per 30 s per-server batch: 3 (limit 50).`);
console.log(`R2 Class A: ${r2PutsPerDay} puts/day, ${(r2PutsPerDay * 30).toLocaleString('en-US')}/30-day month, plus about ${(SERVER_COUNT / 365).toFixed(3)} deletes/day.`);
console.log('');
console.log('| Retained tier | Rows/objects | Measured bytes |');
console.log('|---|---:|---:|');
console.log(`| Raw, 48 h | ${retained.counts.samples.toLocaleString('en-US')} rows | ${(retained.counts.samples / (rawRows.length * 2) * rawBytes * 2).toLocaleString('en-US')} payload |`);
console.log(`| 1-minute, 30 d | ${(SERVER_COUNT * RETENTION.minuteDays * MINUTES_PER_DAY).toLocaleString('en-US')} rows | ${(minuteBytes * RETENTION.minuteDays).toLocaleString('en-US')} payload |`);
console.log(`| 5-minute, 1 y | ${(SERVER_COUNT * RETENTION.fiveMinuteDays * 288).toLocaleString('en-US')} rows | ${(fiveMinuteBytes * RETENTION.fiveMinuteDays).toLocaleString('en-US')} payload |`);
console.log(`| 1-hour, 5 y | ${r2Objects.toLocaleString('en-US')} objects | ${r2Bytes.toLocaleString('en-US')} R2 bytes |`);
console.log(`| D1 SQLite total | ${(retained.counts.samples + retained.counts.rollups).toLocaleString('en-US')} rows | ${retained.bytes.toLocaleString('en-US')} bytes (${(retained.bytes / 1_048_576).toFixed(2)} MiB) |`);
console.log('');
console.log('| Query | Source rows/buckets read | Output step | Output points |');
console.log('|---|---:|---:|---:|');
for (const [label, hours, resolution, sourceRows] of [
  ['1 h', 1, 'raw', retained.queries['1h']],
  ['24 h', 24, 'raw', retained.queries['24h']],
  ['30 d', 720, '1m', retained.queries['30d']],
  ['1 y', 8_760, '5m', retained.queries['1y']],
  ['5 y', 43_800, '1h', 43_800],
]) {
  const step = chooseBucketStep(resolution, hours);
  const bucketPoints = Math.ceil(hours * 3_600_000 / step);
  const points = Math.min(sourceRows, bucketPoints);
  const stepLabel = step < 60_000 ? `${step / 1_000} s` : `${(step / 60_000).toFixed(0)} min`;
  console.log(`| ${label} | ${sourceRows.toLocaleString('en-US')} | ${stepLabel} | ${points.toLocaleString('en-US')} |`);
}
console.log('');
console.log(`R2 object size: ${chunks[0].byteLength.toLocaleString('en-US')} bytes/server-day; key example: ${chunkKey(SERVERS[0], DAY_START)}.`);
