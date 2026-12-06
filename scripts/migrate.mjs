import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  HOUR_MS,
  HISTORY_SCHEMA_SQL,
  createRollupReducer,
  downsample,
  encodeChunk,
  encodeRollupChunk,
  rollupChunkStatements,
  sampleChunkStatements,
  sampleRecord,
  utcDayStart,
} from '../src/storage/index.ts';

const PAGE_SIZE = 5_000;
const RAW_RETENTION_MS = 48 * 3_600_000;

function usage(message) {
  if (message) console.error(message);
  console.error('usage: node scripts/migrate.mjs (--db <local.sqlite> | --source <old.sqlite> --target <new.sqlite>) [--now <epoch-ms>]');
  process.exit(2);
}

function parseArgs(argv) {
  const options = { pageSize: PAGE_SIZE };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--db' || argument === '--source' || argument === '--target' || argument === '--now') {
      const value = argv[++index];
      if (!value) usage(`missing value for ${argument}`);
      options[argument.slice(2)] = value;
    } else if (argument === '--page-size') {
      options.pageSize = Number(argv[++index]);
    } else if (argument === '--help') {
      usage();
    } else {
      usage(`unknown argument ${argument}`);
    }
  }
  if (options.pageSize !== PAGE_SIZE) usage('--page-size is fixed at 5000');
  if (options.db && (options.source || options.target)) usage('use --db or --source/--target, not both');
  if (!options.db && !options.source) usage('a local source database is required');
  if (options.source && !options.target) options.target = options.source;
  if (options.db) {
    options.source = options.db;
    options.target = options.db;
  }
  for (const key of ['source', 'target']) {
    const value = options[key];
    if (!value || value.includes('://') || value === ':memory:') usage(`${key} must be a local SQLite file path`);
  }
  if (!existsSync(options.source)) usage(`source database does not exist: ${options.source}`);
  options.source = realpathSync(options.source);
  options.target = resolve(options.target);
  options.now = options.now === undefined ? Date.now() : Number(options.now);
  if (!Number.isFinite(options.now)) usage('--now must be epoch milliseconds');
  return options;
}

function tableExists(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function tableInfo(db, table) {
  return db.prepare(`PRAGMA table_info("${table}")`).all();
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function ensureServersTable(source, target, sameFile) {
  if (!tableExists(source, 'servers')) return { created: false, copied: 0 };
  let created = false;
  if (!tableExists(target, 'servers')) {
    const row = source.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'servers'").get();
    if (!row?.sql) throw new Error('could not read the old servers schema');
    const sql = row.sql
      .replace(/CREATE TABLE\s+servers/i, 'CREATE TABLE IF NOT EXISTS servers')
      .replace(/\s*\)\s*$/, ', last_sample_ts INTEGER NOT NULL DEFAULT 0, last_seen_ts INTEGER NOT NULL DEFAULT 0)');
    target.exec(sql);
    created = true;
  }
  const targetColumns = new Set(tableInfo(target, 'servers').map((column) => column.name));
  for (const column of ['last_sample_ts', 'last_seen_ts']) {
    if (!targetColumns.has(column)) target.exec(`ALTER TABLE servers ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
  }
  if (sameFile) return { created, copied: 0 };

  const sourceColumns = tableInfo(source, 'servers').map((column) => column.name)
    .filter((name) => targetColumns.has(name) || name === 'last_sample_ts' || name === 'last_seen_ts');
  if (sourceColumns.length === 0) return { created, copied: 0 };
  const names = sourceColumns.map(quoteIdentifier).join(', ');
  const placeholders = sourceColumns.map(() => '?').join(', ');
  const statement = target.prepare(`INSERT OR IGNORE INTO servers (${names}) VALUES (${placeholders})`);
  let copied = 0;
  const rows = source.prepare(`SELECT ${names} FROM servers`).all();
  target.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      copied += Number(statement.run(...sourceColumns.map((name) => row[name])).changes);
    }
    target.exec('COMMIT');
  } catch (error) {
    target.exec('ROLLBACK');
    throw error;
  }
  return { created, copied };
}

function historyTables(source) {
  return ['metrics_history', 'metrics_history_old'].filter((table) => tableExists(source, table));
}

const SETTINGS_KEYS = ['site_options', 'appearance_options'];
const SETTINGS_DROPPED_FIELDS = ['jwt_secret', 'password', 'app_password', 'turnstile_secret_key'];

function copySettings(source, target, sameFile) {
  if (sameFile || !tableExists(source, 'settings')) return 0;
  target.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID');
  const statement = target.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  let copied = 0;
  for (const key of SETTINGS_KEYS) {
    const row = source.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (typeof row?.value !== 'string') continue;
    let value = row.value;
    try {
      const parsed = JSON.parse(value);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const field of SETTINGS_DROPPED_FIELDS) delete parsed[field];
        value = JSON.stringify(parsed);
      }
    } catch {
      // A row that is not JSON is copied as it is; the Worker's loader ignores what it cannot parse.
    }
    copied += Number(statement.run(key, value).changes);
  }
  return copied;
}

function* readHistoryTable(source, table, serverId, pageSize) {
  const columns = tableInfo(source, table).map((column) => column.name);
  const selected = columns.map(quoteIdentifier).join(', ');
  let lastTimestamp = -1;
  let lastId = -1;
  let first = true;
  let page = 0;
  while (true) {
    const where = first
      ? 'server_id = ?'
      : 'server_id = ? AND (timestamp > ? OR (timestamp = ? AND id > ?))';
    const params = first
      ? [serverId, pageSize]
      : [serverId, lastTimestamp, lastTimestamp, lastId, pageSize];
    const rows = source.prepare(`SELECT ${selected} FROM ${quoteIdentifier(table)} WHERE ${where} ORDER BY timestamp, id LIMIT ?`).all(...params);
    if (rows.length === 0) return;
    page += 1;
    yield { rows, page };
    const last = rows[rows.length - 1];
    lastTimestamp = Number(last.timestamp);
    lastId = Number(last.id);
    first = false;
  }
}

function numeric(value, fallback = 0) {
  if (value === null || value === undefined || value === false || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function probe(value) {
  if (value === false || value === 'false') return false;
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.round(number);
}

function loss(value) {
  if (value === false || value === 'false') return false;
  if (value === null || value === undefined || value === '') return null;
  return Math.max(0, Math.min(100, numeric(value)));
}

function gpuInfo(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || value === '') return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sampleFromRow(row) {
  const rawTimestamp = numeric(row.timestamp);
  const ts = rawTimestamp > 0 && rawTimestamp < 100_000_000_000 ? rawTimestamp * 1_000 : rawTimestamp;
  const metrics = {
    cpu: numeric(row.cpu),
    load_avg: String(row.load_avg ?? '0 0 0'),
    net_in_speed: numeric(row.net_in_speed),
    net_out_speed: numeric(row.net_out_speed),
    net_rx: numeric(row.net_rx),
    net_tx: numeric(row.net_tx),
    ram_used: numeric(row.ram_used),
    ram_total: numeric(row.ram_total),
    swap_used: numeric(row.swap_used),
    swap_total: numeric(row.swap_total),
    disk_used: numeric(row.disk_used),
    disk_total: numeric(row.disk_total),
    disk: {
      read_bps: numeric(row.disk_read_bps),
      write_bps: numeric(row.disk_write_bps),
      read_iops: numeric(row.disk_read_iops),
      write_iops: numeric(row.disk_write_iops),
      await_ms: numeric(row.disk_await_ms),
      util: numeric(row.disk_util),
    },
    processes: numeric(row.processes),
    tcp_conn: numeric(row.tcp_conn),
    udp_conn: numeric(row.udp_conn),
    boot_time: row.boot_time ?? '',
    cpu_cores: Math.trunc(numeric(row.cpu_cores)),
    cpu_info: String(row.cpu_info ?? ''),
    gpu_info: gpuInfo(row.gpu_info),
    arch: String(row.arch ?? ''),
    os: String(row.os ?? ''),
    kernel_version: String(row.kernel_version ?? ''),
    ip_v4: String(row.ip_v4 ?? '0'),
    ip_v6: String(row.ip_v6 ?? '0'),
  };
  for (const key of ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4']) {
    metrics[`ping_${key}`] = probe(row[`ping_${key}`]);
    metrics[`loss_${key}`] = loss(row[`loss_${key}`]);
  }
  return { ts, metrics, agentVersion: String(row.agent_version ?? '') };
}

function seedLastSeen(source, target, tables) {
  if (!tableExists(target, 'servers') || tables.length === 0) return 0;
  const union = tables.map((table) => `SELECT server_id, timestamp FROM ${quoteIdentifier(table)}`).join(' UNION ALL ');
  const rows = source.prepare(`SELECT server_id, MAX(timestamp) AS ts FROM (${union}) GROUP BY server_id`).all();
  const statement = target.prepare(`UPDATE servers SET last_sample_ts = ?, last_seen_ts = ?
    WHERE id = ? AND (last_sample_ts IS NOT ? OR last_seen_ts IS NOT ?)`);
  let updated = 0;
  target.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      updated += Number(statement.run(row.ts, row.ts, row.server_id, row.ts, row.ts).changes);
    }
    target.exec('COMMIT');
  } catch (error) {
    target.exec('ROLLBACK');
    throw error;
  }
  return updated;
}

function migrateHistory(source, target, options) {
  const tables = historyTables(source);
  const serverIds = new Set();
  if (tableExists(source, 'servers')) {
    for (const row of source.prepare('SELECT id FROM servers').all()) serverIds.add(String(row.id));
  }
  for (const table of tables) {
    for (const row of source.prepare(`SELECT DISTINCT server_id FROM ${quoteIdentifier(table)}`).all()) serverIds.add(String(row.server_id));
  }

  let historyRowsRead = 0;
  let pages = 0;
  let sampleChunksInserted = 0;
  let rollupChunksInserted = 0;

  for (const serverId of serverIds) {
    const minuteReducer = createRollupReducer(['1m']);
    const minuteBuckets = [];
    const rawHours = new Map();
    const fiveMinuteDays = new Map();
    const addFive = (five) => {
      const day = utcDayStart(five.ts);
      const buckets = fiveMinuteDays.get(day) ?? [];
      buckets.push(five);
      fiveMinuteDays.set(day, buckets);
    };
    const addMinute = (bucket) => {
      const last = minuteBuckets[minuteBuckets.length - 1];
      if (last && bucket.ts !== last.ts + 60_000) {
        for (const pending of minuteBuckets) addFive(downsample([pending], 300_000)[0]);
        minuteBuckets.length = 0;
      }
      minuteBuckets.push(bucket);
      if (minuteBuckets.length === 5 && minuteBuckets[0].ts % 300_000 === 0) {
        addFive(downsample(minuteBuckets.splice(0, 5), 300_000)[0]);
      }
    };
    const iterators = tables.map((table) => readHistoryTable(source, table, serverId, options.pageSize));
    const heads = iterators.map((iterator) => iterator.next());
    let lastTimestamp = -1;
    while (heads.some((head) => !head.done)) {
      let selected = -1;
      for (let index = 0; index < heads.length; index += 1) {
        const head = heads[index];
        if (head.done) continue;
        if (selected === -1) {
          selected = index;
          continue;
        }
        const current = heads[selected];
        if (!current.done) {
          const left = current.value.rows[0];
          const right = head.value.rows[0];
          if (Number(right.timestamp) < Number(left.timestamp) || (Number(right.timestamp) === Number(left.timestamp) && Number(right.id) < Number(left.id))) selected = index;
        }
      }
      const iterator = iterators[selected];
      const head = heads[selected];
      pages += 1;
      for (const row of head.value.rows) {
        historyRowsRead += 1;
        const sample = sampleFromRow(row);
        if (sample.ts === lastTimestamp) continue;
        lastTimestamp = sample.ts;
        for (const bucket of minuteReducer.push(sample)) addMinute(bucket);
        if (sample.ts >= options.now - RAW_RETENTION_MS) {
          const hour = Math.floor(sample.ts / HOUR_MS) * HOUR_MS;
          const samples = rawHours.get(hour) ?? [];
          samples.push(sample);
          rawHours.set(hour, samples);
        }
      }
      heads[selected] = iterator.next();
    }
    for (const bucket of minuteReducer.closeCurrent()) addMinute(bucket);
    if (minuteBuckets.length) {
      const five = downsample(minuteBuckets, 300_000)[0];
      const day = utcDayStart(five.ts);
      const buckets = fiveMinuteDays.get(day) ?? [];
      buckets.push(five);
      fiveMinuteDays.set(day, buckets);
    }

    const sampleRows = [...rawHours].map(([chunkTs, samples]) => ({
      server_id: serverId,
      chunk_ts: chunkTs,
      n: samples.length,
      data: encodeChunk('samples', samples.map(sampleRecord)),
    }));
    const rollupRows = [...fiveMinuteDays].map(([chunkTs, buckets]) => ({
      server_id: serverId,
      resolution: '5m',
      chunk_ts: chunkTs,
      n: buckets.length,
      data: encodeRollupChunk(buckets),
    }));
    target.exec('BEGIN IMMEDIATE');
    try {
      for (const statement of sampleChunkStatements(sampleRows, 'ignore')) {
        sampleChunksInserted += Number(target.prepare(statement.sql).run(...statement.params).changes);
      }
      for (const statement of rollupChunkStatements(rollupRows, 'ignore')) {
        rollupChunksInserted += Number(target.prepare(statement.sql).run(...statement.params).changes);
      }
      target.exec('COMMIT');
    } catch (error) {
      target.exec('ROLLBACK');
      throw error;
    }
  }
  return { historyRowsRead, pages, sampleChunksInserted, rollupChunksInserted };
}

const options = parseArgs(process.argv.slice(2));
const source = new DatabaseSync(options.source, { readOnly: true });
const target = new DatabaseSync(options.target);
try {
  const sameFile = options.source === options.target;
  target.exec(HISTORY_SCHEMA_SQL);
  const servers = ensureServersTable(source, target, sameFile);
  const settingsCopied = copySettings(source, target, sameFile);
  const history = migrateHistory(source, target, options);
  const serversUpdated = seedLastSeen(source, target, historyTables(source));
  console.log(JSON.stringify({
    mode: sameFile ? 'same-local-file' : 'separate-local-files',
    pageSize: options.pageSize,
    serversCreated: servers.created,
    serversInserted: servers.copied,
    settingsCopied,
    serversUpdated,
    ...history,
  }));
} finally {
  target.close();
  source.close();
}
