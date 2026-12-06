import { closeWebSocket, counterDelta, formatMs, isLocalUrl, makeMetrics, openWebSocket, perReport, readDebugCounters, renderTable, round, saveReport, sleep, summarize } from './lib.mjs';

function parseArgs(argv) {
  const options = {
    base: null,
    id: null,
    secret: process.env.CFSM_API_SECRET || null,
    n: 200,
    transport: 'http',
    intervalMs: 0,
    debugPath: '/api/bench/counters',
    out: null,
  };
  const positional = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--transport') options.transport = argv[++index];
    else if (arg === '--n') options.n = Number(argv[++index]);
    else if (arg === '--interval-ms') options.intervalMs = Number(argv[++index]);
    else if (arg === '--debug-path') options.debugPath = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown argument: ${arg}`);
    else positional.push(arg);
  }
  [options.base, options.id] = positional;
  if (positional[2]) options.secret = positional[2];
  if (positional[3]) options.n = Number(positional[3]);
  if (positional.length > 4) throw new Error(`Too many positional arguments: ${positional[4]}`);
  if (!options.help && (!options.base || !options.id || !options.secret)) {
    throw new Error('Usage: ingest.mjs <base-url> <server-id> <secret|CFSM_API_SECRET> [n] [--n n] [--transport http|ws|both] [--interval-ms 0] [--debug-path /api/bench/counters] [--out result.json]');
  }
  if (!['http', 'ws', 'both'].includes(options.transport)) throw new Error('--transport must be http, ws, or both');
  if (!Number.isInteger(options.n) || options.n < 1) throw new Error('n must be a positive integer');
  if (!Number.isFinite(options.intervalMs) || options.intervalMs < 0) throw new Error('--interval-ms must be non-negative');
  options.base = options.base?.replace(/\/$/, '');
  if (!options.help && !isLocalUrl(options.base)) throw new Error('ingest benchmarks are local-only; use a throwaway server ID in wrangler dev');
  return options;
}

function counterReport(before, after, reports) {
  const delta = counterDelta(before, after);
  if (!delta) {
    return {
      available: false,
      method: before.method,
      reason: before.available ? after.reason : before.reason,
      per_report: null,
    };
  }
  return {
    available: true,
    method: before.method,
    delta,
    per_report: {
      d1_statements: perReport(delta, 'd1_statements', reports),
      d1_rows_read: perReport(delta, 'd1_rows_read', reports),
      d1_rows_written: perReport(delta, 'd1_rows_written', reports),
      do_requests: perReport(delta, 'do_requests', reports),
    },
  };
}

async function measureHttp(options) {
  const body = JSON.stringify({ id: options.id, secret: options.secret, metrics: makeMetrics(0) });
  const headers = {
    'content-type': 'application/json',
    'x-agent-version': '1.1.4',
    'x-agent-config-schema': '5',
    'x-agent-config-md5': 'none',
  };
  const once = async (marker) => {
    const payload = marker === 0 ? body : JSON.stringify({ id: options.id, secret: options.secret, metrics: makeMetrics(marker) });
    const started = performance.now();
    const response = await fetch(`${options.base}/update`, {
      method: 'POST',
      headers,
      body: payload,
      signal: AbortSignal.timeout(10_000),
    });
    const responseBytes = (await response.arrayBuffer()).byteLength;
    return { status: response.status, ms: performance.now() - started, responseBytes, requestBytes: Buffer.byteLength(payload) };
  };
  await once(0);
  const before = await readDebugCounters(options.base, options.debugPath);
  const codes = new Map();
  const times = [];
  const responseBytes = [];
  const requestBytes = [];
  for (let index = 1; index <= options.n; index++) {
    const result = await once(index);
    codes.set(result.status, (codes.get(result.status) || 0) + 1);
    times.push(result.ms);
    responseBytes.push(result.responseBytes);
    requestBytes.push(result.requestBytes);
    if (options.intervalMs) await sleep(options.intervalMs);
  }
  const after = await readDebugCounters(options.base, options.debugPath);
  return {
    measured: true,
    n: options.n,
    codes: Object.fromEntries([...codes.entries()].sort(([a], [b]) => Number(a) - Number(b))),
    latency: summarize(times),
    request_bytes: requestBytes[0] ?? Buffer.byteLength(body),
    response_bytes: responseBytes.reduce((total, value) => total + value, 0),
    counters: counterReport(before, after, options.n),
  };
}

async function measureWebSocket(options) {
  const url = new URL('/update', options.base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const started = performance.now();
  let socket;
  try {
    socket = await openWebSocket(url, 5000);
  } catch (error) {
    return { measured: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const connectionMs = performance.now() - started;
  const errors = [];
  socket.addEventListener('error', () => errors.push('WebSocket error'));
  socket.addEventListener('close', (event) => {
    if (event.code !== 1000) errors.push(`closed with code ${event.code}`);
  });
  const send = (frame) => {
    const payload = JSON.stringify(frame);
    const sendStarted = performance.now();
    socket.send(payload);
    return { ms: performance.now() - sendStarted, bytes: Buffer.byteLength(payload) };
  };
  try {
    send({ id: options.id, secret: options.secret, metrics: makeMetrics(0) });
    const before = await readDebugCounters(options.base, options.debugPath);
    const times = [];
    const requestBytes = [];
    for (let index = 1; index <= options.n; index++) {
      const result = send({ metrics: makeMetrics(index) });
      times.push(result.ms);
      requestBytes.push(result.bytes);
      if (options.intervalMs) await sleep(options.intervalMs);
    }
    await sleep(25);
    const after = await readDebugCounters(options.base, options.debugPath);
    return {
      measured: true,
      n: options.n,
      connection_ms: round(connectionMs),
      send_latency: summarize(times),
      request_bytes: requestBytes[0] ?? null,
      reports_sent: requestBytes.length,
      errors,
      latency_note: 'The agent WebSocket protocol has no required per-report acknowledgement; send latency is not end-to-end acceptance latency. Use hub.mjs for report-to-browser-tick latency.',
      counters: counterReport(before, after, options.n),
    };
  } finally {
    closeWebSocket(socket);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: ingest.mjs <base-url> <server-id> <secret|CFSM_API_SECRET> [n] [--n n] [--transport http|ws|both] [--interval-ms 0] [--debug-path /api/bench/counters] [--out result.json]');
    return;
  }
  const report = {
    schema: 1,
    measured_at: new Date().toISOString(),
    base: options.base,
    n: options.n,
    transport: options.transport,
    interval_ms: options.intervalMs,
    http: null,
    websocket: null,
  };
  if (options.transport === 'http' || options.transport === 'both') report.http = await measureHttp(options);
  if (options.transport === 'ws' || options.transport === 'both') report.websocket = await measureWebSocket(options);
  const rows = [];
  if (report.http) {
    rows.push(['HTTP p50', formatMs(report.http.latency.p50_ms)]);
    rows.push(['HTTP p95', formatMs(report.http.latency.p95_ms)]);
    rows.push(['HTTP p99', formatMs(report.http.latency.p99_ms)]);
    rows.push(['HTTP status codes', JSON.stringify(report.http.codes)]);
  }
  if (report.websocket?.measured) {
    rows.push(['WS connection', formatMs(report.websocket.connection_ms)]);
    rows.push(['WS send p50', formatMs(report.websocket.send_latency.p50_ms)]);
    rows.push(['WS reports sent', report.websocket.reports_sent]);
  } else if (report.websocket) {
    rows.push(['WS connection', report.websocket.reason]);
  }
  for (const [name, result] of [['HTTP', report.http], ['WS', report.websocket]]) {
    if (!result?.counters) continue;
    const counters = result.counters.per_report;
    rows.push([`${name} D1 statements/report`, counters ? (counters.d1_statements ?? 'not measured') : result.counters.reason]);
    rows.push([`${name} D1 rows read/report`, counters ? (counters.d1_rows_read ?? 'not measured') : result.counters.reason]);
    rows.push([`${name} D1 rows written/report`, counters ? (counters.d1_rows_written ?? 'not measured') : result.counters.reason]);
  }
  console.error(renderTable(['Metric', 'Value'], rows));
  saveReport(options.out, report);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.websocket && !report.websocket.measured) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
