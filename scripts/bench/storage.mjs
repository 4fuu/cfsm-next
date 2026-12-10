import { DatabaseSync } from 'node:sqlite';
import {
  DAY_MS,
  HOUR_MS,
  HISTORY_SCHEMA_SQL,
  chooseBucketStep,
  createRollupReducer,
  downsample,
  encodeChunk,
  encodeRollupChunk,
  sampleRecord,
  utcMonthStart,
} from '../../src/storage/index.ts';

const SERVERS = Array.from({ length: 6 }, (_, index) => `server-${index + 1}`);
const DAY = Date.UTC(2026, 11, 6);

function sampleAt(server, minute) {
  const wave = Math.sin(minute / 90 + server);
  return {
    ts: DAY + minute * 60_000,
    metrics: {
      cpu: 12 + 6 * wave + (minute % 17) / 10,
      load_avg: `${(0.4 + wave * 0.2).toFixed(2)} 0.35 0.30`,
      net_in_speed: Math.round(20_000 + 12_000 * wave),
      net_out_speed: Math.round(12_000 + 6_000 * wave),
      net_rx: 1_000_000_000 + server * 1_000_000_000 + minute * 20_000,
      net_tx: 2_000_000_000 + server * 1_000_000_000 + minute * 12_000,
      ram_used: Math.round(420 + 60 * wave),
      swap_used: 63,
      disk_used: 5_905 + (minute % 7),
      disk: { read_bps: 1_000, write_bps: 8_000, read_iops: 0.4, write_iops: 1.5, await_ms: 0.5, util: 2 },
      processes: 115 + (minute % 8),
      tcp_conn: 15 + (minute % 5),
      udp_conn: 6,
      boot_time: 1_700_000_000_000 + server,
      ping_ct: Math.round(150 + wave * 8),
      ping_cu: Math.round(170 + wave * 6),
      ping_cm: Math.round(190 + wave * 10),
      ping_bd: null,
      loss_ct: 0,
      loss_cu: 0,
      loss_cm: minute % 120 === 0 ? 100 : 0,
      loss_bd: null,
    },
  };
}

const rawHours = [];
const minuteRows = [];
const fiveMinuteRows = [];
const hourlyRows = [];
for (let server = 0; server < SERVERS.length; server += 1) {
  const reducer = createRollupReducer(['1m']);
  const minutes = [];
  const samples = [];
  for (let minute = 0; minute < 1_440; minute += 1) {
    const sample = sampleAt(server, minute);
    samples.push(sample);
    for (const bucket of reducer.push(sample)) minutes.push(bucket);
  }
  for (const bucket of reducer.closeCurrent()) minutes.push(bucket);
  for (let hour = 0; hour < 24; hour += 1) {
    rawHours.push(encodeChunk('samples', samples.slice(hour * 60, (hour + 1) * 60).map(sampleRecord)));
  }
  const serverFive = [];
  for (let index = 0; index < minutes.length; index += 5) {
    const bucket = downsample(minutes.slice(index, index + 5), 300_000)[0];
    if (bucket) serverFive.push(bucket);
  }
  fiveMinuteRows.push(...serverFive);
  for (let index = 0; index < serverFive.length; index += 12) {
    const bucket = downsample(serverFive.slice(index, index + 12), HOUR_MS)[0];
    if (bucket) hourlyRows.push(bucket);
  }
  minuteRows.push(...minutes);
}

const fiveMinuteDay = encodeRollupChunk(fiveMinuteRows.slice(0, 288));
const hourlyMonth = encodeRollupChunk(Array.from({ length: 744 }, (_, index) => ({ ...hourlyRows[index % 24], ts: utcMonthStart(DAY) + index * HOUR_MS })));

function measureRetainedD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(HISTORY_SCHEMA_SQL);
  const sample = db.prepare('INSERT INTO sample_chunks (server_id, chunk_ts, n, data) VALUES (?, ?, 60, ?)');
  const rollup = db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data) VALUES (?, '5m', ?, 288, ?)");
  const hourly = db.prepare("INSERT INTO rollup_chunks (server_id, resolution, chunk_ts, n, data) VALUES (?, '1h', ?, 744, ?)");
  db.exec('BEGIN');
  for (const serverId of SERVERS) {
    for (let hour = 0; hour < 48; hour += 1) sample.run(serverId, DAY + hour * HOUR_MS, rawHours[hour % 24]);
    for (let day = 0; day < 365; day += 1) rollup.run(serverId, DAY + day * DAY_MS, fiveMinuteDay);
    for (let month = 0; month < 60; month += 1) hourly.run(serverId, Date.UTC(2021, 11 + month, 1), hourlyMonth);
  }
  db.exec('COMMIT');
  const bytes = Number(db.prepare('PRAGMA page_count').get().page_count) * Number(db.prepare('PRAGMA page_size').get().page_size);
  const hourlyRowsRead = Number(db.prepare("SELECT COUNT(*) AS n FROM rollup_chunks WHERE server_id = ? AND resolution = '1h' AND chunk_ts >= ? AND chunk_ts <= ?")
    .get(SERVERS[0], utcMonthStart(Date.UTC(2021, 11, 6)), utcMonthStart(DAY)).n);
  db.close();
  return { bytes, hourlyRowsRead };
}

const { bytes: d1RetainedBytes, hourlyRowsRead } = measureRetainedD1();
const hourlyChunkRows = SERVERS.length * 60;
const hourlyRetainedBytes = hourlyChunkRows * hourlyMonth.length;
const hourlyWritesPerDay = SERVERS.length * 12 / 365;
const hourlyBytesPerDay = Math.round(hourlyRetainedBytes / 365);
// An open hour's samples and its closed minutes are each packed into one row.
// A write touches the sample hour row and the server's state row, and the
// minute hour row only when a minute closed. Reports at least 30 seconds apart
// write at once; faster reports share the rows and write at most once a minute.
// Each packed row is deleted when its chunk is written.
const hubRowsPerDay = (collectSeconds) => {
  const reports = 86_400 / collectSeconds;
  const writes = collectSeconds < 30 ? Math.min(reports, 1_440) : reports;
  return 2 * writes + Math.min(writes, 1_440) + 24 + 24;
};

console.log('Storage bench — 6 servers, 60 s reporting: raw in R2, rollups in D1, open state in the Hub');
console.log('');
console.log('| Tier | Store | Rows written/day, 6 servers | Chunk bytes written/day |');
console.log('|---|---|---:|---:|');
console.log(`| Raw | R2 object, D1 index row | ${SERVERS.length * 24} | ${rawHours.reduce((sum, bytes) => sum + bytes.length, 0).toLocaleString('en-US')} |`);
console.log(`| 5-minute | D1 | ${SERVERS.length} | ${(fiveMinuteDay.length * SERVERS.length).toLocaleString('en-US')} |`);
console.log(`| 1-hour | D1 | ${hourlyWritesPerDay.toFixed(2)} average; ${SERVERS.length} on month close | ${hourlyBytesPerDay.toLocaleString('en-US')} average |`);
console.log('');
console.log('No report touches D1 or R2: a report shares the open hour rows in the Hub\'s own storage,');
console.log('and the hourly alarm closes what has expired into chunks. A report that arrives 30 seconds or more after the previous one is written before it is answered.');
console.log('');
console.log('| Hub storage, rows written per server per day | Reports every 5 min (idle) | Reports every 30 s (hidden) | Reports every 10 s | Reports every 2 s (watched) |');
console.log('|---|---:|---:|---:|---:|');
console.log(`| Open hour row, open minute-hour row, state row, and their deletions | ${hubRowsPerDay(300).toLocaleString('en-US')} | ${hubRowsPerDay(30).toLocaleString('en-US')} | ${hubRowsPerDay(10).toLocaleString('en-US')} | ${hubRowsPerDay(2).toLocaleString('en-US')} |`);
console.log('');
console.log('| Retained tier | Store | Rows, 6 servers | Chunk bytes |');
console.log('|---|---|---:|---:|');
console.log(`| Raw, 48 h | R2, with D1 index rows | ${288} index rows | ${(rawHours[0].length * 288).toLocaleString('en-US')} |`);
console.log(`| 5-minute, 1 y | D1 | ${(2_190).toLocaleString('en-US')} rows | ${(fiveMinuteDay.length * 2_190).toLocaleString('en-US')} |`);
console.log(`| 1-hour, 5 y | D1 | ${hourlyChunkRows.toLocaleString('en-US')} rows | ${hourlyRetainedBytes.toLocaleString('en-US')} |`);
console.log(`| D1 without an R2 binding, raw included | D1 | ${(2_844 * SERVERS.length).toLocaleString('en-US')} rows | ${d1RetainedBytes.toLocaleString('en-US')} bytes (${(d1RetainedBytes / 1_048_576).toFixed(2)} MiB) |`);
console.log('');
console.log('| Query | D1 rows read | R2 objects read | Source buckets decoded | Output step | Output points |');
console.log('|---|---:|---:|---:|---:|---:|');
for (const [label, hours, resolution, d1Rows, r2Objects, sourceBuckets] of [
  ['1 h', 1, 'raw', 0, 2, 720],
  ['24 h', 24, 'raw', 0, 25, 9_000],
  ['30 d', 720, '5m', 31, 0, 8_928],
  ['1 y', 8_760, '1h', 13 + 31, 0, 8_760 + 8_928],
  ['5 y', 43_800, '1h', hourlyRowsRead + 31, 0, 43_800 + 8_928],
]) {
  const step = chooseBucketStep(resolution, hours);
  const points = Math.min(sourceBuckets, Math.ceil(hours * 3_600_000 / step));
  const stepLabel = step < 60_000 ? `${step / 1_000} s` : `${(step / 60_000).toFixed(0)} min`;
  console.log(`| ${label} | ${d1Rows.toLocaleString('en-US')} | ${r2Objects} | ${sourceBuckets.toLocaleString('en-US')} | ${stepLabel} | ${points.toLocaleString('en-US')} |`);
}
console.log('');
console.log(`Chunk bytes: raw hour ${rawHours[0].length}, 5m day ${fiveMinuteDay.length}, 1h month ${hourlyMonth.length}.`);
