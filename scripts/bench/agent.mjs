import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeWebSocket, counterDelta, isLocalUrl, openWebSocket, readDebugCounters, renderTable, round, saveReport, sleep } from './lib.mjs';

function parseArgs(argv, requireTarget = true) {
  const options = {
    base: null,
    id: null,
    secret: null,
    agent: 'cfsm-agent',
    idleMs: 12_000,
    watchedMs: 10_000,
    wakeIdleMs: 4_000,
    debugPath: '/api/bench/counters',
    out: null,
  };
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--agent') options.agent = argv[++index];
    else if (arg === '--idle-ms') options.idleMs = Number(argv[++index]);
    else if (arg === '--watched-ms') options.watchedMs = Number(argv[++index]);
    else if (arg === '--wake-idle-ms') options.wakeIdleMs = Number(argv[++index]);
    else if (arg === '--debug-path') options.debugPath = argv[++index];
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown argument: ${arg}`);
    else positional.push(arg);
  }
  [options.base, options.id, options.secret] = positional;
  if (positional.length > 3) throw new Error(`Too many positional arguments: ${positional[3]}`);
  if (requireTarget && !options.help && (!options.base || !options.id || !options.secret)) {
    throw new Error('Usage: agent.mjs <base-url> <server-id> <throwaway-secret> [--agent cfsm-agent] [--idle-ms 12000] [--watched-ms 10000] [--wake-idle-ms 4000] [--debug-path /api/bench/counters] [--out result.json]');
  }
  options.base = options.base?.replace(/\/$/, '');
  if (requireTarget && !options.help && !isLocalUrl(options.base)) throw new Error('Agent benchmarks are local-only; use a throwaway server ID in wrangler dev');
  for (const key of ['idleMs', 'watchedMs', 'wakeIdleMs']) {
    if (!Number.isFinite(options[key]) || options[key] < 100) throw new Error(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} must be at least 100`);
  }
  return options;
}

function wsUrl(base, path) {
  const url = new URL(path, base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}

function configValue(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

async function subscribe(base, id, onFrame) {
  const socket = await openWebSocket(wsUrl(base, '/api/ws'), 5_000);
  let timer;
  const ready = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out waiting for the Hub subscription')), 5_000);
    socket.addEventListener('message', (event) => {
      let frame;
      try { frame = JSON.parse(String(event.data)); } catch { return; }
      if (frame.type === 'subscribed' || frame.type === 'snapshot') {
        clearTimeout(timer);
        resolve();
      }
      onFrame?.(frame);
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('Browser subscriber WebSocket error'));
    });
  });
  socket.send(JSON.stringify({ type: 'subscribe', scope: 'ids', ids: [id] }));
  await ready;
  return socket;
}

async function startAgent(options, configPath) {
  const child = spawn(options.agent, ['run', '--config', configPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return {
    child,
    exited,
    stderr: () => stderr.replaceAll(options.secret, '[redacted]').slice(-2_000),
  };
}

async function stopAgent(agent) {
  if (!agent || agent.child.exitCode !== null || agent.child.signalCode !== null) return;
  agent.child.kill('SIGTERM');
  const result = await Promise.race([
    agent.exited,
    sleep(2_000).then(() => null),
  ]);
  if (!result && agent.child.exitCode === null && agent.child.signalCode === null) {
    agent.child.kill('SIGKILL');
    await agent.exited;
  }
}

function isUpdateFor(frame, id) {
  return frame.type === 'batchUpdate' && Array.isArray(frame.updates) && frame.updates.some((update) => update.serverId === id);
}

async function run(rawOptions) {
  const options = { ...parseArgs([], false), ...rawOptions };
  const directory = await mkdtemp(join(tmpdir(), 'cfsm-agent-bench-'));
  const configPath = join(directory, 'agent.conf');
  const config = [
    `SERVER_ID=${configValue(options.id)}`,
    `SECRET=${configValue(options.secret)}`,
    `WORKER_URL=${configValue(wsUrl(options.base, '/update').href)}`,
    'COLLECT_INTERVAL="1"',
    'REPORT_INTERVAL="60"',
    'WSS_REPORT_INTERVAL="2"',
    'RESET_DAY="1"',
    'CONNECTION_MODE="auto"',
    'PING_MODE="tcp"',
    'CONFIG_MD5="none"',
    'DEBUG="0"',
    '',
  ].join('\n');
  await writeFile(configPath, config, { mode: 0o600 });
  const errors = [];
  let agent = null;
  let socket = null;
  try {
    const before = await readDebugCounters(options.base, options.debugPath);
    const idleStarted = performance.now();
    agent = await startAgent(options, configPath);
    await sleep(options.idleMs);
    await stopAgent(agent);
    const idleEnded = performance.now();
    const after = await readDebugCounters(options.base, options.debugPath);
    const idleDelta = counterDelta(before, after);
    const idle = {
      duration_ms: round(idleEnded - idleStarted),
      do_requests_delta: idleDelta?.do_requests ?? null,
      d1_statements_delta: idleDelta?.d1_statements ?? null,
      d1_rows_read_delta: idleDelta?.d1_rows_read ?? null,
      d1_rows_written_delta: idleDelta?.d1_rows_written ?? null,
      counter_method: before.method,
      counter_reason: before.available ? (after.available ? null : after.reason) : before.reason,
    };

    let watchedFrames = 0;
    let watchedSamples = 0;
    let firstWatchedMs = null;
    socket = await subscribe(options.base, options.id, (frame) => {
      if (!isUpdateFor(frame, options.id)) return;
      watchedFrames += 1;
      watchedSamples += frame.updates.reduce((sum, update) => sum + (update.samples?.length ?? 0), 0);
      if (firstWatchedMs === null) firstWatchedMs = performance.now();
    });
    const watchedStarted = performance.now();
    agent = await startAgent(options, configPath);
    await sleep(options.watchedMs);
    const watchedEnded = performance.now();
    await stopAgent(agent);
    closeWebSocket(socket);
    socket = null;
    const watched = {
      duration_ms: round(watchedEnded - watchedStarted),
      update_frames: watchedFrames,
      samples: watchedSamples,
      first_update_ms: firstWatchedMs === null ? null : round(firstWatchedMs - watchedStarted),
      update_frames_per_second: round(watchedFrames / ((watchedEnded - watchedStarted) / 1_000)),
    };

    agent = await startAgent(options, configPath);
    await sleep(options.wakeIdleMs);
    let wakeMs = null;
    let wakeSamples = 0;
    const wakeStarted = performance.now();
    socket = await subscribe(options.base, options.id, (frame) => {
      if (wakeMs !== null || !isUpdateFor(frame, options.id)) return;
      wakeMs = performance.now() - wakeStarted;
      wakeSamples = frame.updates.reduce((sum, update) => sum + (update.samples?.length ?? 0), 0);
    });
    const wakeDeadline = performance.now() + 5_000;
    while (wakeMs === null && performance.now() < wakeDeadline) await sleep(10);
    await stopAgent(agent);
    closeWebSocket(socket);
    socket = null;
    const watchWake = {
      idle_ms: options.wakeIdleMs,
      first_update_ms: wakeMs === null ? null : round(wakeMs),
      samples: wakeSamples,
      timed_out: wakeMs === null,
    };
    if (watchWake.timed_out) errors.push('watch wake timed out after 5000 ms');
    if (watched.update_frames === 0) errors.push('no live updates arrived while subscribed');
    if (idle.do_requests_delta !== null && idle.do_requests_delta > 3) errors.push(`idle agent made ${idle.do_requests_delta} Durable Object requests in ${idle.duration_ms} ms`);

    return {
      schema: 1,
      measured_at: new Date().toISOString(),
      base: options.base,
      server_id: options.id,
      configured: {
        agent: options.agent,
        idle_ms: options.idleMs,
        watched_ms: options.watchedMs,
        wake_idle_ms: options.wakeIdleMs,
      },
      idle,
      watched,
      watch_wake: watchWake,
      errors,
    };
  } finally {
    if (socket) closeWebSocket(socket);
    if (agent) await stopAgent(agent);
    await rm(directory, { recursive: true, force: true });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: agent.mjs <base-url> <server-id> <throwaway-secret> [--agent cfsm-agent] [--idle-ms 12000] [--watched-ms 10000] [--wake-idle-ms 4000] [--debug-path /api/bench/counters] [--out result.json]');
    return;
  }
  const report = await run(options);
  console.error(renderTable(['Metric', 'Value'], [
    ['Idle DO request delta', report.idle.do_requests_delta ?? 'not measured'],
    ['Watched update frames', report.watched.update_frames],
    ['Watched update rate', `${report.watched.update_frames_per_second} / s`],
    ['Watch wake', report.watch_wake.first_update_ms === null ? 'timed out' : `${report.watch_wake.first_update_ms} ms`],
    ['Errors', report.errors.length ? report.errors.join('; ') : 'none'],
  ]));
  saveReport(options.out, report);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.errors.length > 0) process.exitCode = 1;
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
