import { build } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { renderAdminConsole } from '../src/render/admin.ts';
import { renderDashboard } from '../src/render/dashboard.ts';
import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG, FIXTURE_SYS_CONFIG } from '../test/fixtures.ts';

const root = new URL('../', import.meta.url);
const publicDir = new URL('public/', root);
const distDir = new URL('dist/', root);
const fixtureNow = 1_796_566_070_000;
const path = (relative) => new URL(relative, root).pathname;

await mkdir(publicDir, { recursive: true });
await rm(distDir, { recursive: true, force: true });
const bundles = [
  ['app', 'src/render/islands/app.ts', 'iife'],
  ['detail', 'src/render/islands/detail.ts', 'iife'],
  ['admin', 'src/render/islands/admin.ts', 'iife'],
  ['scene', 'src/render/islands/scene.ts', 'iife'],
  ['pond', 'src/render/islands/pond-entry.ts', 'esm'],
  ['ghost', 'src/render/islands/ghost-entry.ts', 'esm'],
];
for (const [name, entry, format] of bundles) {
  await build({
    entryPoints: [path(entry)],
    outfile: path(`public/${name}.js`),
    bundle: true,
    minify: true,
    format,
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'silent',
  });
}
await mkdir(distDir, { recursive: true });
await cp(publicDir, distDir, { recursive: true });
await cp(new URL('THIRD_PARTY_NOTICES.md', root), new URL('THIRD_PARTY_NOTICES.md', distDir));
await mkdir(new URL('licenses/', distDir), { recursive: true });
await cp(new URL('src/render/vendor/ascii-pond/LICENSE', root), new URL('licenses/ascii-pond-LICENSE', distDir));
await cp(new URL('src/render/vendor/ascii-ghost/LICENSE', root), new URL('licenses/ascii-ghost-LICENSE', distDir));

const dashboard = renderDashboard({ servers: FIXTURE_SERVERS, config: FIXTURE_SITE_CONFIG, sysConfig: FIXTURE_SYS_CONFIG, now: fixtureNow });
await writeFile(new URL('preview.html', distDir), dashboard);
const admin = renderAdminConsole({ config: FIXTURE_SITE_CONFIG, servers: FIXTURE_SERVERS, settings: {}, now: fixtureNow });
const css = dashboard.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
const appJs = await readFile(new URL('public/app.js', root), 'utf8');
const adminJs = await readFile(new URL('public/admin.js', root), 'utf8');
const dashboardGzip = gzipSync(dashboard).length;
const cssGzip = gzipSync(css).length;
const appGzip = gzipSync(appJs).length;
const adminGzip = gzipSync(adminJs).length;
const adminHtmlGzip = gzipSync(admin).length;
const fontFiles = (await readdir(new URL('public/fonts/', root))).filter((name) => name.endsWith('.woff2'));
const fontBytes = (await Promise.all(fontFiles.map((name) => stat(new URL(`public/fonts/${name}`, root)).then((entry) => entry.size)))).reduce((sum, size) => sum + size, 0);
const fontGzip = (await Promise.all(fontFiles.map((name) => readFile(new URL(`public/fonts/${name}`, root)).then((data) => gzipSync(data).length)))).reduce((sum, size) => sum + size, 0);

if (cssGzip > 6000) throw new Error(`CSS budget exceeded: ${cssGzip} B > 6000 B`);
if (appGzip > 10_000) throw new Error(`Dashboard JS budget exceeded: ${appGzip} B > 10000 B`);
if (dashboardGzip + appGzip > 30_000) throw new Error(`Dashboard transfer budget exceeded: ${dashboardGzip + appGzip} B > 30000 B`);
if (adminHtmlGzip + appGzip + adminGzip > 80_000) throw new Error(`Admin transfer budget exceeded: ${adminHtmlGzip + appGzip + adminGzip} B > 80000 B`);
if (appGzip + adminGzip > 25_000) throw new Error(`Admin JS budget exceeded: ${appGzip + adminGzip} B > 25000 B`);
if (fontFiles.length > 1 || fontBytes > 10_000 || fontGzip > 10_000) throw new Error(`Font budget exceeded: ${fontFiles.length} files, ${fontBytes} B raw, ${fontGzip} B gzip`);

console.log(`Built dist/ (${bundles.length} bundles, ${fontFiles.length} font file, ${fontBytes} B raw / ${fontGzip} B gzip)`);
console.log(`Dashboard HTML: ${Buffer.byteLength(dashboard)} B raw / ${dashboardGzip} B gzip`);
console.log(`Inline CSS: ${Buffer.byteLength(css)} B raw / ${cssGzip} B gzip`);
console.log(`Dashboard JS: ${Buffer.byteLength(appJs)} B raw / ${appGzip} B gzip`);
console.log(`Dashboard HTML + JS: ${dashboardGzip + appGzip} B gzip (budget 30000 B)`);
console.log(`Admin HTML + JS: ${adminHtmlGzip + appGzip + adminGzip} B gzip (budget 80000 B)`);
console.log(`Admin JS: ${appGzip + adminGzip} B gzip (budget 25000 B)`);
