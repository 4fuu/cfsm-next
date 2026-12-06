import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { measurePage } from './page.mjs';
import { renderTable, saveReport } from './lib.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function section(text, start, end) {
  const startIndex = text.indexOf(start);
  if (startIndex < 0) throw new Error(`Missing documentation section: ${start}`);
  const endIndex = end ? text.indexOf(end, startIndex + start.length) : text.length;
  return text.slice(startIndex, endIndex < 0 ? text.length : endIndex);
}

function tableRows(text) {
  return text.split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
    .map((line) => line.slice(1, -1).split('|').map((cell) => cell.trim()))
    .filter((cells) => cells.every((cell) => !/^:?-+:?$/.test(cell)));
}

function parseLimit(row, pattern, operator = '<=') {
  const match = row[1]?.match(pattern);
  if (!match) throw new Error(`Cannot parse performance limit from row: ${row.join(' | ')}`);
  return { operator, value: Number(match[1]) };
}

export function parseDesignBudget(text) {
  const rows = tableRows(section(text, '## 8. Performance budget', '## 9.'));
  const byMetric = new Map(rows.map((row) => [row[0], row]));
  const get = (name) => {
    const row = byMetric.get(name);
    if (!row) throw new Error(`Missing performance budget row: ${name}`);
    return row;
  };
  const fontRow = get('Font files');
  const fontFileLimit = fontRow[1].match(/≤\s*(\d+)/);
  const fontByteLimit = fontRow[1].match(/≤\s*([\d.]+)\s*KB/);
  if (!fontFileLimit || !fontByteLimit) throw new Error(`Cannot parse font limits: ${fontRow[1]}`);
  return {
    transfer_bytes: { label: 'Dashboard transfer, compressed', unit: 'bytes', limit_kb: parseLimit(get('Transfer for the dashboard, compressed'), /≤\s*([\d.]+)\s*KB/), kb: true },
    js_bytes: { label: 'Dashboard JS, compressed', unit: 'bytes', limit_kb: parseLimit(get('JS for the dashboard, compressed'), /≤\s*([\d.]+)\s*KB/), kb: true },
    css_bytes: { label: 'Dashboard CSS, compressed', unit: 'bytes', limit_kb: parseLimit(get('CSS, compressed'), /≤\s*([\d.]+)\s*KB/), kb: true },
    requests_before_data: { label: 'Requests before first paint of real data', unit: 'requests', ...parseLimit(get('Requests before first paint of real data'), /(\d+)/) },
    font_files: { label: 'Font files', unit: 'files', ...parseLimit(fontRow, /≤\s*(\d+)/) },
    font_bytes: { label: 'Font bytes, compressed', unit: 'bytes', limit_kb: { operator: '<=', value: Number(fontByteLimit[1]) }, kb: true },
    cls: { label: 'Cumulative layout shift', unit: 'score', ...parseLimit(get('Layout shift'), /<\s*([\d.]+)/, '<') },
    long_tasks: { label: 'Long tasks on load', unit: 'tasks', ...parseLimit(get('Long tasks on load'), /(\d+(?:\.\d+)?)/) },
  };
}

function numbers(text) {
  return [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)(k)?/gi)].map((match) => Number(match[1].replaceAll(',', '')) * (match[2] ? 1000 : 1));
}

export function parseHistoryCaps(text) {
  const reading = section(text, '## Reading', 'Every response says');
  const caps = tableRows(reading)
    .filter((row) => /^[≤>]/.test(row[0]))
    .map((row) => {
      const hours = numbers(row[0])[0];
      const pointLimits = numbers(row[2]);
      const cap = pointLimits.at(-1);
      if (hours === undefined || cap === undefined) throw new Error(`Cannot parse history cap row: ${row.join(' | ')}`);
      return { max_hours: row[0].startsWith('>') ? Infinity : hours, points: cap, source: row.join(' | ') };
    });
  if (caps.length === 0) throw new Error('No history point caps found');
  return caps;
}

function parseHistoryRetention(text) {
  const tiers = tableRows(section(text, '## Tiers', 'Capacity check'));
  return tiers.filter((row) => row[0] !== 'Tier').map((row) => ({ tier: row[0], resolution: row[1], store: row[2], kept: row[3] }));
}

function fixtureServerNames() {
  try {
    const fixture = readFileSync(resolve(repoRoot, 'test/fixtures.ts'), 'utf8');
    return [...fixture.matchAll(/"name":\s*"([^"]+)"/g)].map((match) => match[1]);
  } catch {
    return [];
  }
}

function listFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = resolve(directory, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

export function analyzeDist(distDirectory) {
  if (!existsSync(distDirectory)) return { available: false, reason: `${relative(repoRoot, distDirectory) || distDirectory} is absent` };
  const htmlPath = resolve(distDirectory, 'index.html');
  const manifestPath = resolve(distDirectory, 'assets/manifest.json');
  const files = listFiles(distDirectory);
  if (files.length === 0) return { available: false, reason: `${relative(repoRoot, distDirectory) || distDirectory} contains no files` };
  const hasHtml = existsSync(htmlPath);
  const assets = files
    .filter((path) => path !== manifestPath && path !== resolve(distDirectory, '.keep'))
    .map((path) => {
      const extension = extname(path).toLowerCase();
      const type = path === htmlPath ? 'document' : extension === '.js' || extension === '.mjs' ? 'script' : extension === '.css' ? 'stylesheet' : /\.(woff2?|ttf|otf)$/.test(extension) ? 'font' : /\.(svg|png|jpe?g|webp|gif|ico)$/.test(extension) ? 'image' : 'other';
      return { path: relative(distDirectory, path), type, compressed_bytes: gzipSync(readFileSync(path), { level: 9 }).byteLength };
    });
  let manifest = null;
  try {
    const candidate = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const references = candidate?.dashboard?.references;
    if (candidate?.schema === 1 && Array.isArray(references) && references.length > 0 && references.every((reference) => {
      if (typeof reference !== 'string' || reference.startsWith('/') || reference.split(/[\\/]/).includes('..')) return false;
      return existsSync(resolve(distDirectory, reference));
    })) manifest = candidate;
  } catch {
    manifest = null;
  }
  const referenced = new Set(manifest?.dashboard?.references ?? []);
  const deferredReferenced = new Set((manifest?.deferred?.references ?? []).filter((reference) => typeof reference === 'string' && existsSync(resolve(distDirectory, reference))));
  const dashboardAssets = manifest ? assets.filter((asset) => referenced.has(asset.path) || asset.path === 'index.html') : assets;
  const deferredAssets = manifest ? assets.filter((asset) => deferredReferenced.has(asset.path)) : [];
  const onDemandAssets = manifest ? assets.filter((asset) => !referenced.has(asset.path) && !deferredReferenced.has(asset.path) && asset.path !== 'index.html') : [];
  const sum = (type) => dashboardAssets.filter((asset) => asset.type === type).reduce((total, asset) => total + asset.compressed_bytes, 0);
  const html = hasHtml ? readFileSync(htmlPath, 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') : '';
  const names = fixtureServerNames();
  const htmlHasServerName = hasHtml && names.some((name) => html.includes(name));
  return {
    available: true,
    has_html: hasHtml,
    reference_source: manifest ? 'manifest' : 'all-files-upper-bound',
    metrics: {
      compressed_transfer_bytes: dashboardAssets.reduce((total, asset) => total + asset.compressed_bytes, 0),
      js_compressed_bytes: sum('script'),
      css_compressed_bytes: sum('stylesheet'),
      font_files: dashboardAssets.filter((asset) => asset.type === 'font').length,
      font_compressed_bytes: sum('font'),
      requests_before_data: htmlHasServerName || manifest ? 1 : null,
      deferred_asset_count: deferredAssets.length,
      deferred_compressed_bytes: deferredAssets.reduce((total, asset) => total + asset.compressed_bytes, 0),
      on_demand_asset_count: onDemandAssets.length,
      on_demand_compressed_bytes: onDemandAssets.reduce((total, asset) => total + asset.compressed_bytes, 0),
      cumulative_layout_shift: null,
      long_tasks_count: null,
    },
    assets,
    dashboard_assets: dashboardAssets,
    deferred_assets: deferredAssets,
    on_demand_assets: onDemandAssets,
    html_has_fixture_server_name: htmlHasServerName,
  };
}

function metricValue(input, key) {
  const page = input.page ?? input;
  const aliases = {
    transfer_bytes: ['compressed_transfer_bytes'],
    js_bytes: ['js_compressed_bytes', 'js_bytes'],
    css_bytes: ['css_compressed_bytes', 'css_bytes'],
    requests_before_data: ['requests_before_data'],
    font_files: ['font_files'],
    font_bytes: ['font_compressed_bytes'],
    cls: ['cumulative_layout_shift', 'cls'],
    long_tasks: ['long_tasks_count'],
  };
  for (const alias of aliases[key]) {
    if (page[alias] !== null && page[alias] !== undefined) return page[alias];
  }
  if (key === 'js_bytes') return page.bytes_by_resource_type?.script ?? null;
  if (key === 'css_bytes') return page.bytes_by_resource_type?.stylesheet ?? null;
  if (key === 'long_tasks') return page.long_tasks?.count ?? null;
  return null;
}

function formatMeasured(value, definition) {
  if (value === null || value === undefined) return 'not measured';
  if (definition.kb) return `${(value / 1000).toFixed(2)} KB`;
  if (definition.unit === 'score') return Number(value).toFixed(4);
  return String(value);
}

function formatLimit(definition) {
  if (definition.kb) return `${definition.operator === '<' ? '<' : '≤'} ${definition.limit_kb.value} KB`;
  return `${definition.operator === '<' ? '<' : '≤'} ${definition.value}${definition.unit === 'requests' || definition.unit === 'files' || definition.unit === 'tasks' ? '' : ` ${definition.unit}`}`;
}

export function evaluateInput(input, budget, historyCaps, requireAll = false) {
  const rows = [];
  const failures = [];
  for (const [key, definition] of Object.entries(budget)) {
    const value = metricValue(input, key);
    const numeric = value === null || value === undefined ? null : Number(value);
    const limit = definition.kb ? definition.limit_kb.value * 1000 : definition.value;
    const operator = definition.kb ? definition.limit_kb.operator : definition.operator;
    const passed = numeric !== null && Number.isFinite(numeric) && (operator === '<' ? numeric < limit : numeric <= limit);
    const status = numeric === null ? (requireAll ? 'FAIL' : 'SKIP') : passed ? 'PASS' : 'FAIL';
    const note = numeric === null ? (requireAll ? 'required metric missing' : 'metric not measured') : '';
    rows.push({ metric: definition.label, measured: formatMeasured(numeric, definition), limit: formatLimit(definition), status, note });
    if (status === 'FAIL') failures.push(`${definition.label}: ${formatMeasured(numeric, definition)} ${formatLimit(definition)}${note ? ` (${note})` : ''}`);
  }
  const history = Array.isArray(input.history) ? input.history : input.history?.measurements;
  if (Array.isArray(history) && history.length) {
    for (const measurement of history) {
      const hours = Number(measurement.hours);
      const points = Number(measurement.points);
      const matching = historyCaps.filter((cap) => cap.max_hours >= hours).sort((a, b) => a.max_hours - b.max_hours);
      const cap = matching.length ? matching[0].points : null;
      const passed = cap !== null && Number.isFinite(points) && points <= cap;
      rows.push({ metric: `History ${hours}h points`, measured: String(points), limit: cap === null ? 'no matching cap' : `≤ ${cap}`, status: passed ? 'PASS' : 'FAIL', note: cap === null ? 'no documented range matches' : '' });
      if (!passed) failures.push(`History ${hours}h points: ${points} ${cap === null ? 'has no matching cap' : `> ${cap}`}`);
    }
  } else {
    rows.push({ metric: 'History response point caps', measured: 'not measured', limit: `${historyCaps.length} documented ranges parsed`, status: requireAll ? 'FAIL' : 'SKIP', note: requireAll ? 'history measurements missing' : 'supply history[{hours, points}] to enforce' });
    if (requireAll) failures.push('History response point caps: measurements missing');
  }
  return { rows, failures };
}

function parseArgs(argv) {
  const options = { input: null, browser: false, url: null, requireAll: false, dist: resolve(repoRoot, 'dist'), out: null, json: false, noBuild: false, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--input') options.input = argv[++index];
    else if (arg === '--browser') options.browser = true;
    else if (arg === '--no-browser') options.browser = false;
    else if (arg === '--url') options.url = argv[++index];
    else if (arg === '--require-all') options.requireAll = true;
    else if (arg === '--dist') options.dist = resolve(argv[++index]);
    else if (arg === '--out') options.out = argv[++index];
    else if (arg === '--json') options.json = true;
    else if (arg === '--no-build') options.noBuild = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.input && options.browser) throw new Error('--input and --browser cannot be combined');
  if (options.browser && !options.url) throw new Error('--browser requires --url pointing at a local wrangler dev instance');
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: budget.mjs [--input measurements.json] [--browser --url http://127.0.0.1:8788] [--require-all] [--out result.json] [--json]');
    return;
  }
  const design = readFileSync(resolve(repoRoot, 'docs/DESIGN.md'), 'utf8');
  const history = readFileSync(resolve(repoRoot, 'docs/HISTORY.md'), 'utf8');
  const budget = parseDesignBudget(design);
  const historyCaps = parseHistoryCaps(history);
  const retention = parseHistoryRetention(history);
  let input;
  let staticResult = null;
  if (options.input) {
    input = JSON.parse(readFileSync(resolve(options.input), 'utf8'));
  } else if (options.browser) {
    input = await measurePage({ url: options.url, out: options.out });
  } else {
    if (!existsSync(options.dist) && !options.noBuild && existsSync(resolve(repoRoot, 'scripts/build.mjs'))) {
      const build = spawnSync('npm', ['run', 'build'], { cwd: repoRoot, stdio: 'inherit' });
      if (build.status !== 0) throw new Error(`npm run build failed with status ${build.status}`);
    }
    staticResult = analyzeDist(options.dist);
    input = staticResult.available ? staticResult.metrics : {};
  }
  const evaluation = evaluateInput(input, budget, historyCaps, options.requireAll);
  const rows = [...evaluation.rows];
  if (!options.input && !options.browser) {
    rows.unshift(
      {
        metric: 'Static build analysis',
        measured: staticResult?.available ? `${staticResult.dashboard_assets.length} referenced / ${staticResult.assets.length} total assets` : 'not measured',
        limit: 'dist/',
        status: staticResult?.available ? 'PASS' : 'SKIP',
        note: staticResult?.available
          ? `${staticResult.reference_source}; gzip level 9${staticResult.has_html ? '' : '; no index.html (server-rendered), HTML checks need --browser'}`
          : staticResult?.reason,
      },
      {
        metric: 'Deferred assets',
        measured: staticResult?.available ? `${staticResult.deferred_assets.length} files / ${(staticResult.metrics.deferred_compressed_bytes / 1000).toFixed(2)} KB` : 'not measured',
        limit: 'informational',
        status: 'INFO',
        note: 'decorative globe and scene start after the first-load window',
      },
      {
        metric: 'On-demand assets',
        measured: staticResult?.available ? `${staticResult.on_demand_assets.length} files / ${(staticResult.metrics.on_demand_compressed_bytes / 1000).toFixed(2)} KB` : 'not measured',
        limit: 'informational',
        status: 'INFO',
        note: staticResult?.reference_source === 'manifest' ? 'excluded from dashboard transfer' : 'all files counted as an upper bound',
      },
    );
  }
  const retentionPassed = retention.length > 0;
  rows.push({ metric: 'History retention policy', measured: `${retention.length} tiers parsed`, limit: 'docs/HISTORY.md', status: retentionPassed ? 'PASS' : 'FAIL', note: retention.map((tier) => `${tier.tier} ${tier.kept}`).join(', ') });
  if (!retentionPassed) evaluation.failures.push('History retention policy: no tiers parsed');
  const report = {
    schema: 1,
    measured_at: new Date().toISOString(),
    mode: options.input ? 'input' : options.browser ? 'browser' : 'static',
    budget,
    history_caps: historyCaps,
    history_retention: retention,
    input,
    rows,
    failures: evaluation.failures,
  };
  const table = renderTable(['Metric', 'Measured', 'Limit', 'Status', 'Note'], rows.map((row) => [row.metric, row.measured, row.limit, row.status, row.note]));
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else console.log(table);
  saveReport(options.out, report);
  if (evaluation.failures.length) {
    console.error(`Budget failed: ${evaluation.failures.length} check(s).`);
    for (const failure of evaluation.failures) console.error(`- ${failure}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
