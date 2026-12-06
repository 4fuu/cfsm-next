import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function makeMetrics(marker = 0) {
  return {
    cpu: (12.34 + (marker % 1000) / 100).toFixed(2),
    ram_total: '8192',
    ram_used: '3700',
    swap_total: '2048',
    swap_used: '100',
    disk_total: '102400',
    disk_used: '32000',
    disk: { read_bps: 4096, write_bps: 2048, read_iops: 12, write_iops: 8, await_ms: 1.5, util: 3.2 },
    load_avg: '0.10 0.20 0.30',
    boot_time: '1700000000000',
    net_rx: String(12345678 + marker),
    net_tx: String(87654321 + marker),
    net_rx_monthly: '1073741824',
    net_tx_monthly: '536870912',
    net_in_speed: String(1024 + marker),
    net_out_speed: '512',
    os: 'Ubuntu 22.04',
    arch: 'x86_64',
    kernel_version: '6.8.0-36-generic',
    cpu_info: 'Intel(R) Xeon(R) CPU',
    cpu_cores: '4',
    processes: '256',
    tcp_conn: '32',
    udp_conn: '4',
    ip_v4: '203.0.113.10',
    ip_v6: '2001:db8::10',
    ping_ct: '23',
    ping_cu: '25',
    ping_cm: '30',
    ping_bd: '40',
    loss_ct: '0',
    loss_cu: '0',
    loss_cm: '0',
    loss_bd: '0',
  };
}

export function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function summarize(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) {
    return { count: 0, mean_ms: null, p50_ms: null, p95_ms: null, p99_ms: null, min_ms: null, max_ms: null };
  }
  const percentile = (p) => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)];
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    count: sorted.length,
    mean_ms: round(sum / sorted.length),
    p50_ms: round(percentile(0.5)),
    p95_ms: round(percentile(0.95)),
    p99_ms: round(percentile(0.99)),
    min_ms: round(sorted[0]),
    max_ms: round(sorted[sorted.length - 1]),
  };
}

export function isLocalUrl(value) {
  try {
    const hostname = new URL(value).hostname;
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
}

function firstNumber(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

export function normalizeCounters(payload) {
  const root = payload?.counters ?? payload?.metrics ?? payload ?? {};
  const d1 = root.d1 ?? root.D1 ?? root;
  const durableObjectsSection = root.durableObjects ?? root.durable_objects ?? root.do ?? root.DO;
  const durableObjects = durableObjectsSection ?? root;
  return {
    d1_statements: firstNumber(d1, ['d1Statements', 'd1_statements', 'statements', 'd1StatementCount', 'statement_count']),
    d1_rows_read: firstNumber(d1, ['d1RowsRead', 'd1_rows_read', 'rowsRead', 'rows_read', 'row_reads']),
    d1_rows_written: firstNumber(d1, ['d1RowsWritten', 'd1_rows_written', 'rowsWritten', 'rows_written', 'row_writes']),
    do_requests: firstNumber(durableObjects, ['doRequests', 'do_requests', 'durableObjectRequests', 'durable_object_requests', ...(durableObjectsSection ? ['requests'] : [])]),
  };
}

export async function readDebugCounters(base, path = '/api/bench/counters') {
  if (!isLocalUrl(base)) {
    return { available: false, method: 'debug endpoint', reason: 'debug counters are only read from local URLs' };
  }
  const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
  try {
    const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(2500) });
    if (!response.ok) {
      return { available: false, method: 'debug endpoint', reason: `${url.pathname} returned ${response.status}` };
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('json')) {
      return { available: false, method: 'debug endpoint', reason: `${url.pathname} returned ${contentType || 'an unknown content type'}` };
    }
    const counters = normalizeCounters(await response.json());
    if (Object.values(counters).every((value) => value === null)) {
      return { available: false, method: 'debug endpoint', reason: `${url.pathname} exposed no recognized counters` };
    }
    return { available: true, method: `debug endpoint ${url.pathname}`, counters };
  } catch (error) {
    return { available: false, method: 'debug endpoint', reason: error instanceof Error ? error.message : String(error) };
  }
}

export function counterDelta(before, after) {
  if (!before?.available || !after?.available) return null;
  const delta = {};
  for (const key of Object.keys(before.counters)) {
    const start = before.counters[key];
    const end = after.counters[key];
    delta[key] = start === null || end === null ? null : end - start;
  }
  return delta;
}

export function perReport(delta, key, reports) {
  if (!delta || delta[key] === null || reports <= 0) return null;
  return round(delta[key] / reports, 4);
}

export function openWebSocket(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      cleanup();
      try { socket.close(); } catch {}
      reject(new Error(`WebSocket open timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('error', onError);
    };
    const onOpen = () => {
      cleanup();
      resolve(socket);
    };
    const onError = () => {
      cleanup();
      reject(new Error(`WebSocket failed to open: ${url}`));
    };
    socket.addEventListener('open', onOpen, { once: true });
    socket.addEventListener('error', onError, { once: true });
  });
}

export function closeWebSocket(socket) {
  if (!socket) return;
  try { socket.close(1000); } catch {}
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function renderTable(headers, rows) {
  const values = rows.map((row) => row.map((value) => value === null || value === undefined ? 'not measured' : String(value)));
  const widths = headers.map((header, index) => Math.max(header.length, ...values.map((row) => row[index]?.length ?? 0)));
  const line = (row) => `| ${row.map((value, index) => value.padEnd(widths[index])).join(' | ')} |`;
  return [line(headers), line(widths.map((width) => '-'.repeat(width))), ...values.map(line)].join('\n');
}

export function saveReport(path, report) {
  if (!path) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`);
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return 'not measured';
  if (bytes < 1000) return `${bytes} B`;
  return `${(bytes / 1000).toFixed(2)} KB`;
}

export function formatMs(value) {
  if (value === null || value === undefined) return 'not measured';
  return `${Number(value).toFixed(2)} ms`;
}
