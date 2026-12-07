import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatBytes, formatMs, renderTable, round, saveReport, sleep } from './lib.mjs';

const benchDir = dirname(fileURLToPath(import.meta.url));
const defaultServerNames = () => {
  try {
    const fixture = readFileSync(resolve(benchDir, '../../test/fixtures.ts'), 'utf8');
    return [...fixture.matchAll(/"name":\s*"([^"]+)"/g)].map((match) => match[1]);
  } catch {
    return [];
  }
};

function parseArgs(argv, requireUrl = true) {
  const options = {
    url: null,
    out: null,
    settleMs: 1000,
    timeoutMs: 5000,
    serverNames: defaultServerNames(),
    viewport: { width: 1440, height: 900, deviceScaleFactor: 2 },
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--out' || arg === '--json') options.out = argv[++index];
    else if (arg === '--settle-ms') options.settleMs = Number(argv[++index]);
    else if (arg === '--timeout-ms') options.timeoutMs = Number(argv[++index]);
    else if (arg === '--server-name') options.serverNames.push(argv[++index]);
    else if (arg === '--viewport') {
      const [width, height, scale] = argv[++index].split('x').map(Number);
      options.viewport = { width, height, deviceScaleFactor: scale || 1 };
    } else if (arg === '--help' || arg === '-h') options.help = true;
    else if (!arg.startsWith('-') && !options.url) options.url = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (requireUrl && !options.help && !options.url) throw new Error('Usage: page.mjs <url> [--out result.json] [--server-name name] [--settle-ms 1000] [--timeout-ms 5000]');
  if (![options.settleMs, options.timeoutMs].every((value) => Number.isFinite(value) && value >= 0)) throw new Error('Timing options must be non-negative numbers');
  return options;
}

function runAgent(session, args, input) {
  if (process.env.CFSM_BENCH_DEBUG) console.error(`[page] ${args.join(' ')}`);
  const result = spawnSync('agent-browser', ['--session', session, '--json', ...args], {
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || `agent-browser exited ${result.status}`);
  let payload;
  try {
    payload = JSON.parse(result.stdout);
  } catch {
    throw new Error(`agent-browser returned invalid JSON: ${result.stdout.slice(0, 500)}`);
  }
  if (payload.success === false) throw new Error(payload.error?.message || payload.error || 'agent-browser command failed');
  return payload.data;
}

function evalJson(session, script) {
  const data = runAgent(session, ['eval', '--stdin'], script);
  const value = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
  return value;
}

function resourceType(request, resource) {
  const explicit = request?.resourceType?.toLowerCase();
  if (explicit === 'font') return 'font';
  if (explicit === 'script') return 'script';
  if (explicit === 'stylesheet') return 'stylesheet';
  if (explicit === 'document') return 'document';
  if (explicit === 'image') return 'image';
  if (explicit === 'xhr' || explicit === 'fetch') return 'fetch';
  const name = resource.name.toLowerCase();
  if (/\.(woff2?|ttf|otf)(?:$|[?#])/.test(name)) return 'font';
  if (/\.js(?:$|[?#])/.test(name)) return 'script';
  if (/\.css(?:$|[?#])/.test(name)) return 'stylesheet';
  if (/\.(svg|png|jpe?g|webp|gif|ico)(?:$|[?#])/.test(name)) return 'image';
  return 'other';
}

export async function measurePage(rawOptions) {
  const options = { ...parseArgs([], false), ...rawOptions };
  const session = `cfsm-page-${process.pid.toString(36)}`;
  const scratchDir = resolve(benchDir, '../../.amp/in/orb-backup');
  mkdirSync(scratchDir, { recursive: true });
  const initPath = resolve(scratchDir, `cfsm-page-init-${process.pid}-${Date.now()}.js`);
  const initSource = readFileSync(resolve(benchDir, 'page-init.js'), 'utf8');
  writeFileSync(initPath, `window.__CFSM_BENCH_CONFIG__ = ${JSON.stringify({ serverNames: options.serverNames, timeoutMs: options.timeoutMs })};\n${initSource}`);

  try {
    runAgent(session, ['--init-script', initPath, 'open']);
    runAgent(session, ['set', 'viewport', String(options.viewport.width), String(options.viewport.height), String(options.viewport.deviceScaleFactor)]);
    runAgent(session, ['open', options.url]);
    const hydrationMs = await evalJson(session, `new Promise((resolve) => {
      const deadline = performance.now() + ${options.timeoutMs};
      const poll = () => {
        const state = window.__CFSM_BENCH_STATE__;
        if (state && state.firstDataPaintMs !== null && document.documentElement.dataset.cfsmHydrated === 'true') resolve(performance.now());
        else if (performance.now() >= deadline) resolve(null);
        else setTimeout(poll, 20);
      };
      poll();
    })`);
    await sleep(options.settleMs);

    const observed = evalJson(session, `(() => {
      const state = window.__CFSM_BENCH_STATE__ || {};
      const navigation = performance.getEntriesByType('navigation')[0];
      const resources = performance.getEntriesByType('resource').map((entry) => ({
        name: entry.name,
        initiatorType: entry.initiatorType,
        transferSize: entry.transferSize,
        encodedBodySize: entry.encodedBodySize,
        decodedBodySize: entry.decodedBodySize,
        startTime: entry.startTime,
        duration: entry.duration,
      }));
      return {
        state,
        navigation: navigation ? {
          transferSize: navigation.transferSize,
          encodedBodySize: navigation.encodedBodySize,
          decodedBodySize: navigation.decodedBodySize,
          domInteractive: navigation.domInteractive,
          domContentLoaded: navigation.domContentLoadedEventEnd,
          requestStart: navigation.requestStart,
          responseStart: navigation.responseStart,
          responseEnd: navigation.responseEnd,
        } : null,
        resources,
        domNodes: document.getElementsByTagName('*').length,
        userAgent: navigator.userAgent,
        devicePixelRatio: window.devicePixelRatio,
      };
    })()`);
    const network = runAgent(session, ['network', 'requests']);
    const requests = (network.requests || []).filter((request) => !request.url.startsWith('data:'));
    const requestByUrl = new Map(requests.map((request) => [request.url, request]));
    const pageOrigin = new URL(options.url).origin;
    const resources = observed.resources
      .filter((resource) => !resource.name.startsWith('data:'))
      .map((resource) => {
        const request = requestByUrl.get(resource.name);
        return {
          url: resource.name,
          type: resourceType(request, resource),
          compressed_bytes: resource.encodedBodySize,
          decoded_bytes: resource.decodedBodySize,
          transfer_bytes: resource.transferSize,
          start_ms: round(resource.startTime, 3),
          duration_ms: round(resource.duration, 3),
          from_memory_cache: resource.transferSize === 0 && resource.encodedBodySize > 0,
        };
      });
    const bytesByType = { document: observed.navigation?.encodedBodySize ?? 0, script: 0, stylesheet: 0, font: 0, image: 0, fetch: 0, other: 0 };
    for (const resource of resources) bytesByType[resource.type] += resource.compressed_bytes;
    const fontResources = resources.filter((resource) => resource.type === 'font');
    const unmeasuredCrossOrigin = resources
      .filter((resource) => resource.transfer_bytes === 0 && resource.compressed_bytes === 0 && new URL(resource.url).origin !== pageOrigin)
      .map((resource) => resource.url);
    const firstDataPaintMs = observed.state.firstDataPaintMs ?? null;
    const beforeDataResources = firstDataPaintMs === null ? [] : resources.filter((resource) => resource.start_ms <= firstDataPaintMs);
    const apiBeforeData = firstDataPaintMs === null ? null : beforeDataResources.filter((resource) => {
      const path = new URL(resource.url).pathname;
      return path.startsWith('/api/');
    }).length + 1;
    const longTaskDurations = (observed.state.longTasks || []).map((duration) => round(duration));
    const longTaskEntries = (observed.state.longTaskEntries || []).map((entry) => ({ start_ms: round(entry.start_ms, 3), duration_ms: round(entry.duration_ms, 3) }));
    const report = {
      schema: 1,
      measured_at: new Date().toISOString(),
      url: options.url,
      browser: {
        user_agent: observed.userAgent,
        chromium: observed.userAgent.match(/HeadlessChrome\/([\d.]+)/)?.[1] || null,
        device_pixel_ratio: observed.devicePixelRatio,
      },
      viewport: options.viewport,
      cache: 'cold; fresh agent-browser session with no restored state',
      settle_ms: options.settleMs,
      compressed_transfer_bytes: Object.values(bytesByType).reduce((total, value) => total + value, 0),
      bytes_by_resource_type: bytesByType,
      request_count: requests.length,
      requests_before_data: apiBeforeData,
      requests_before_data_definition: 'HTML document plus /api/ fetch or XHR requests started before the first animation frame containing a fixture server name',
      all_requests_before_data: firstDataPaintMs === null ? null : beforeDataResources.length + 1,
      dom_nodes: observed.domNodes,
      ttfb_ms: observed.navigation ? round(observed.navigation.responseStart - observed.navigation.requestStart) : null,
      document_response_end_ms: observed.navigation ? round(observed.navigation.responseEnd - observed.navigation.requestStart) : null,
      first_paint_ms: round(observed.state.firstPaintMs),
      first_contentful_paint_ms: round(observed.state.firstContentfulPaintMs),
      largest_contentful_paint_ms: round(observed.state.largestContentfulPaintMs),
      cumulative_layout_shift: round(observed.state.cumulativeLayoutShift, 4),
      layout_shift_entries: (observed.state.layoutShiftEntries || []).map((entry) => ({ start_ms: round(entry.start_ms, 3), value: round(entry.value, 6), source_count: entry.source_count, sources: entry.sources })),
      long_tasks: {
        count: longTaskDurations.length,
        total_ms: round(longTaskDurations.reduce((total, value) => total + value, 0)),
        max_ms: longTaskDurations.length ? Math.max(...longTaskDurations) : null,
        durations_ms: longTaskDurations,
        entries: longTaskEntries,
      },
      first_server_name: observed.state.firstServerName,
      first_server_name_ms: round(observed.state.firstServerNameMs),
      first_data_paint_ms: round(firstDataPaintMs),
      hydration_ms: round(hydrationMs),
      navigation: observed.navigation,
      font_files: fontResources.length,
      font_compressed_bytes: bytesByType.font,
      transfer_unmeasured_cross_origin_requests: unmeasuredCrossOrigin,
      resources,
    };
    const rows = [
      ['Compressed transfer', formatBytes(report.compressed_transfer_bytes)],
      ['Bytes by type', Object.entries(bytesByType).map(([type, bytes]) => `${type} ${formatBytes(bytes)}`).join(', ')],
      ['Requests before data (HTML + API)', report.requests_before_data ?? 'not measured'],
      ['All requests started before data', report.all_requests_before_data ?? 'not measured'],
      ['Total requests', report.request_count],
      ['DOM nodes', report.dom_nodes],
      ['TTFB (responseStart - requestStart)', formatMs(report.ttfb_ms)],
      ['Document response end (responseEnd - requestStart)', formatMs(report.document_response_end_ms)],
      ['First paint', formatMs(report.first_paint_ms)],
      ['First contentful paint', formatMs(report.first_contentful_paint_ms)],
      ['Largest contentful paint', formatMs(report.largest_contentful_paint_ms)],
      ['Cumulative layout shift', report.cumulative_layout_shift ?? 'not measured'],
      ['Long tasks', `${report.long_tasks.count} (${formatMs(report.long_tasks.total_ms)} total)`],
      ['First server name', report.first_server_name ?? 'not measured'],
      ['Time to first server name', formatMs(report.first_server_name_ms)],
      ['Time to first data paint', formatMs(report.first_data_paint_ms)],
      ['Live bootstrap ready', formatMs(report.hydration_ms)],
      ['Fonts', `${report.font_files} files, ${formatBytes(report.font_compressed_bytes)}`],
    ];
    console.error(renderTable(['Metric', 'Value'], rows));
    if (unmeasuredCrossOrigin.length) console.error(`Transfer note: ${unmeasuredCrossOrigin.length} cross-origin response(s) did not expose encoded size through Resource Timing.`);
    if (firstDataPaintMs === null) console.error('Data note: no configured fixture server name appeared; data-dependent metrics are not measured.');
    saveReport(options.out, report);
    return report;
  } finally {
    try { runAgent(session, ['close']); } catch {}
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: page.mjs <url> [--out result.json] [--server-name name] [--settle-ms 1000] [--timeout-ms 5000] [--viewport 1440x900x2]');
    return;
  }
  const report = await measurePage(options);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
