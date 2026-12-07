import { closeWebSocket, counterDelta, isLocalUrl, makeMetrics, openWebSocket, perReport, readDebugCounters, renderTable, round, saveReport, sleep, summarize } from './lib.mjs';

function parseArgs(argv, requireTarget = true) {
  const options = {
    base: null,
    id: null,
    secret: null,
    agents: 6,
    subscribers: 2,
    intervalMs: 1000,
    durationMs: 10_000,
    transport: 'both',
    debugPath: '/api/bench/counters',
    out: null,
  };
  const positional = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--agents') options.agents = Number(argv[++index]);
    else if (arg === '--subscribers') options.subscribers = Number(argv[++index]);
    else if (arg === '--interval-ms') options.intervalMs = Number(argv[++index]);
    else if (arg === '--duration-ms') options.durationMs = Number(argv[++index]);
    else if (arg === '--transport') options.transport = argv[++index];
    else if (arg === '--debug-path') options.debugPath = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown argument: ${arg}`);
    else positional.push(arg);
  }
  [options.base, options.id] = positional;
  if (positional[2]) options.secret = positional[2];
  if (positional.length > 3) throw new Error(`Too many positional arguments: ${positional[3]}`);
  if (requireTarget && !options.help && (!options.base || !options.id || !options.secret)) {
    throw new Error('Usage: hub.mjs <base-url> <server-id> <throwaway-secret> [--agents 6] [--subscribers 2] [--interval-ms 1000] [--duration-ms 10000] [--transport both|http|ws] [--debug-path /api/bench/counters] [--out result.json]');
  }
  if (!['http', 'ws', 'both'].includes(options.transport)) throw new Error('--transport must be http, ws, or both');
  for (const key of ['agents', 'subscribers']) {
    if (!Number.isInteger(options[key]) || options[key] < 0 || (key === 'agents' && options[key] === 0)) throw new Error(`--${key} must be a non-negative integer${key === 'agents' ? ' greater than zero' : ''}`);
  }
  if (!Number.isFinite(options.intervalMs) || options.intervalMs < 1) throw new Error('--interval-ms must be at least 1');
  if (!Number.isFinite(options.durationMs) || options.durationMs < 100) throw new Error('--duration-ms must be at least 100');
  options.base = options.base?.replace(/\/$/, '');
  if (requireTarget && !options.help && !isLocalUrl(options.base)) throw new Error('Hub benchmarks are local-only; use a throwaway server ID in wrangler dev');
  return options;
}

function wsUrl(base, path) {
  const url = new URL(path, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}

const markerFromSpeed = (speed) => Number(speed) - 1024;

export async function runHub(rawOptions) {
  const options = { ...parseArgs([], false), ...rawOptions };
  const errors = [];
  const httpLatencies = [];
  const wsAckLatencies = [];
  const updateLatencies = [];
  const statusCodes = new Map();
  const pendingUpdates = new Map();
  const subscribers = [];
  const wsAgents = [];
  let marker = 0;
  let reportsAttempted = 0;
  let reportsAccepted = 0;
  const nextMarker = () => ++marker;

  const connectSubscriber = async (index) => {
    const socket = await openWebSocket(wsUrl(options.base, '/api/ws'), 5000);
    const subscriber = { socket, index, ready: false };
    socket.addEventListener('message', (event) => {
      let frame;
      try { frame = JSON.parse(String(event.data)); } catch { return; }
      if (frame.type === 'subscribed' || frame.type === 'snapshot') subscriber.ready = true;
      const record = (value) => {
        const pending = pendingUpdates.get(value);
        if (!pending || pending.seen.has(index)) return;
        updateLatencies.push(performance.now() - pending.sentAt);
        pending.seen.add(index);
        if (pending.seen.size === options.subscribers) pendingUpdates.delete(value);
      };
      if (frame.type === 'tick' && Array.isArray(frame.servers)) {
        for (const server of frame.servers) record(markerFromSpeed(server.net_in_speed));
      } else if (frame.type === 'batchUpdate' && Array.isArray(frame.updates)) {
        for (const update of frame.updates) {
          for (const sample of update.samples ?? []) record(markerFromSpeed(sample.data?.net_in_speed));
        }
      }
    });
    socket.addEventListener('error', () => errors.push(`subscriber ${index + 1}: WebSocket error`));
    socket.addEventListener('close', (event) => {
      if (event.code !== 1000) errors.push(`subscriber ${index + 1}: closed with code ${event.code}`);
    });
    socket.send(JSON.stringify({ type: 'subscribe', scope: 'all' }));
    subscribers.push(subscriber);
    return subscriber;
  };

  const connectAgent = async (index) => {
    const socket = await openWebSocket(wsUrl(options.base, '/update'), 5000);
    const agent = { socket, index, first: true, ackPending: null };
    socket.addEventListener('message', () => {
      if (!agent.ackPending) return;
      wsAckLatencies.push(performance.now() - agent.ackPending);
      agent.ackPending = null;
    });
    socket.addEventListener('error', () => errors.push(`WS agent ${index + 1}: WebSocket error`));
    socket.addEventListener('close', (event) => {
      if (event.code !== 1000) errors.push(`WS agent ${index + 1}: closed with code ${event.code}`);
    });
    wsAgents.push(agent);
    return agent;
  };

  try {
    const subscriberResults = await Promise.allSettled(Array.from({ length: options.subscribers }, (_, index) => connectSubscriber(index)));
    for (const result of subscriberResults) {
      if (result.status === 'rejected') errors.push(`subscriber: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    }
    const agentTransports = Array.from({ length: options.agents }, (_, index) => options.transport === 'both' ? (index % 2 === 0 ? 'http' : 'ws') : options.transport);
    const agentResults = await Promise.allSettled(agentTransports.map((transport, index) => transport === 'ws' ? connectAgent(index) : Promise.resolve({ index, transport })));
    const agents = [];
    for (let index = 0; index < agentResults.length; index++) {
      const result = agentResults[index];
      if (result.status === 'rejected') {
        errors.push(`agent ${index + 1}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
      } else {
        agents.push({ ...result.value, transport: agentTransports[index] });
      }
    }
    const readyDeadline = performance.now() + 2000;
    while (performance.now() < readyDeadline && subscribers.some((subscriber) => !subscriber.ready)) await sleep(25);

    const before = await readDebugCounters(options.base, options.debugPath);
    const started = performance.now();
    const deadline = started + options.durationMs;
    await Promise.all(agents.map(async (agent) => {
      let next = started;
      while (performance.now() < deadline) {
        const value = nextMarker();
        pendingUpdates.set(value, { sentAt: performance.now(), seen: new Set() });
        reportsAttempted++;
        try {
          if (agent.transport === 'http') {
            const body = JSON.stringify({ id: options.id, secret: options.secret, metrics: makeMetrics(value) });
            const requestStarted = performance.now();
            const response = await fetch(`${options.base}/update`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-agent-version': '1.1.4', 'x-agent-config-schema': '5', 'x-agent-config-md5': 'none' },
              body,
              signal: AbortSignal.timeout(10_000),
            });
            await response.arrayBuffer();
            httpLatencies.push(performance.now() - requestStarted);
            statusCodes.set(response.status, (statusCodes.get(response.status) || 0) + 1);
            if (response.ok) reportsAccepted++;
          } else {
            const frame = agent.first
              ? { id: options.id, secret: options.secret, metrics: makeMetrics(value) }
              : { metrics: makeMetrics(value) };
            agent.first = false;
            agent.ackPending = performance.now();
            agent.socket.send(JSON.stringify(frame));
            reportsAccepted++;
          }
        } catch (error) {
          errors.push(`agent ${agent.index + 1}: ${error instanceof Error ? error.message : String(error)}`);
        }
        next += options.intervalMs;
        const remaining = next - performance.now();
        if (remaining > 0) await sleep(remaining);
      }
    }));
    await sleep(500);
    const after = await readDebugCounters(options.base, options.debugPath);
    const delta = counterDelta(before, after);
    const counterResult = delta ? {
      available: true,
      method: before.method,
      delta,
      per_report: {
        do_requests: perReport(delta, 'do_requests', reportsAttempted),
        d1_statements: perReport(delta, 'd1_statements', reportsAttempted),
        d1_rows_read: perReport(delta, 'd1_rows_read', reportsAttempted),
        d1_rows_written: perReport(delta, 'd1_rows_written', reportsAttempted),
      },
    } : {
      available: false,
      method: before.method,
      reason: before.available ? after.reason : before.reason,
      per_report: null,
    };
    return {
      schema: 1,
      measured_at: new Date().toISOString(),
      base: options.base,
      server_id: options.id,
      duration_ms: round(performance.now() - started),
      configured: {
        agents: options.agents,
        subscribers: options.subscribers,
        interval_ms: options.intervalMs,
        duration_ms: options.durationMs,
        transport: options.transport,
      },
      connected: {
        http_agents: agents.filter((agent) => agent.transport === 'http').length,
        ws_agents: wsAgents.length,
        subscribers: subscribers.length,
        subscribers_ready: subscribers.filter((subscriber) => subscriber.ready).length,
      },
      reports_attempted: reportsAttempted,
      reports_accepted: reportsAccepted,
      http_status_codes: Object.fromEntries([...statusCodes.entries()].sort(([a], [b]) => Number(a) - Number(b))),
      report_latency: summarize([...httpLatencies, ...wsAckLatencies]),
      http_report_latency: summarize(httpLatencies),
      websocket_ack_latency: summarize(wsAckLatencies),
      browser_update_latency: summarize(updateLatencies),
      browser_update_samples: updateLatencies.length,
      do_requests_per_report: counterResult.per_report?.do_requests ?? null,
      d1_statements_per_report: counterResult.per_report?.d1_statements ?? null,
      d1_rows_read_per_report: counterResult.per_report?.d1_rows_read ?? null,
      d1_rows_written_per_report: counterResult.per_report?.d1_rows_written ?? null,
      counter_method: counterResult.method,
      counter_reason: counterResult.reason ?? null,
      errors,
    };
  } finally {
    for (const subscriber of subscribers) closeWebSocket(subscriber.socket);
    for (const agent of wsAgents) closeWebSocket(agent.socket);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: hub.mjs <base-url> <server-id> <throwaway-secret> [--agents 6] [--subscribers 2] [--interval-ms 1000] [--duration-ms 10000] [--transport both|http|ws] [--debug-path /api/bench/counters] [--out result.json]');
    return;
  }
  const report = await runHub(options);
  const formatStats = (stats) => stats.count ? `p50 ${stats.p50_ms} ms / p95 ${stats.p95_ms} ms / p99 ${stats.p99_ms} ms (n=${stats.count})` : 'not measured';
  const rows = [
    ['Reports accepted / attempted', `${report.reports_accepted} / ${report.reports_attempted}`],
    ['HTTP report latency', formatStats(report.http_report_latency)],
    ['WebSocket ack latency', formatStats(report.websocket_ack_latency)],
    ['Combined report latency', formatStats(report.report_latency)],
    ['Browser update latency', formatStats(report.browser_update_latency)],
    ['DO requests / report', report.do_requests_per_report ?? 'not measured'],
    ['D1 statements / report', report.d1_statements_per_report ?? 'not measured'],
    ['D1 rows read / report', report.d1_rows_read_per_report ?? 'not measured'],
    ['D1 rows written / report', report.d1_rows_written_per_report ?? 'not measured'],
    ['Counter method', report.counter_reason || report.counter_method],
    ['Errors', report.errors.length ? report.errors.join('; ') : 'none'],
  ];
  console.error(renderTable(['Metric', 'Value'], rows));
  saveReport(options.out, report);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.reports_attempted === 0 || report.errors.length > 0) process.exitCode = 1;
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
