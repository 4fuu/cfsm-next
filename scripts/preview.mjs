import { build } from 'esbuild'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = resolve(root, 'dist')
const output = resolve(root, '.amp-tmp/preview')
const scratch = resolve(root, '.amp/in/orb-backup')
const generator = resolve(scratch, 'preview-generator.mjs')

await mkdir(scratch, { recursive: true })
await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })
await cp(dist, output, { recursive: true })

const alias = {
  react: 'preact/compat',
  'react-dom': 'preact/compat',
  'react-dom/client': 'preact/compat',
  'react/jsx-runtime': 'preact/jsx-runtime',
}

await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import { readFile, writeFile } from 'node:fs/promises'
      import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG, fixtureHistory, withOffline } from './test/fixtures.ts'
      import { renderStatusPage } from './src/render/server-impl.tsx'
      import { renderAdminPage } from './src/render/admin-server-impl.tsx'
      import { createAdminState } from './src/render/admin/types.ts'

      const output = ${JSON.stringify(output)}
      const css = await readFile(${JSON.stringify(resolve(dist, 'assets/dashboard.css'))}, 'utf8')
      const adminCss = await readFile(${JSON.stringify(resolve(dist, 'assets/admin.css'))}, 'utf8')
      const now = Math.max(...FIXTURE_SERVERS.map((server) => server.last_updated))
      const page = (name, servers, route = { id: null, tab: 'resources' }, history, siteConfig = FIXTURE_SITE_CONFIG) => renderStatusPage({
        config: siteConfig, servers, now, lang: 'zh', route, history, css,
      })
      const first = FIXTURE_SERVERS[0]
      const pages = {
        'dashboard.html': await page('dashboard', FIXTURE_SERVERS),
        'dashboard-offline.html': await page('offline', withOffline(first.id)),
        'dashboard-empty.html': await page('empty', []),
        'dashboard-pond.html': await page('pond', FIXTURE_SERVERS, { id: null, tab: 'resources' }, undefined, { ...FIXTURE_SITE_CONFIG, theme_options: { ...FIXTURE_SITE_CONFIG.theme_options, pond: true, scene: 'pond' } }),
        'dashboard-wraith.html': await page('wraith', FIXTURE_SERVERS, { id: null, tab: 'resources' }, undefined, { ...FIXTURE_SITE_CONFIG, theme_options: { ...FIXTURE_SITE_CONFIG.theme_options, pond: true, scene: 'wraith' } }),
        'detail-1h.html': await page('detail', [first], { id: first.id, tab: 'resources' }, fixtureHistory(first.id, 1, 300_000, now)),
        'detail-90d.html': await page('detail', [first], { id: first.id, tab: 'resources' }, fixtureHistory(first.id, 2160, 3_600_000, now)),
        'admin-login.html': await renderAdminPage(createAdminState({ lang: 'zh', siteTitle: FIXTURE_SITE_CONFIG.site_title }), adminCss),
      }
      await Promise.all(Object.entries(pages).map(([name, html]) => writeFile(output + '/' + name, html)))
    `,
    resolveDir: root,
    sourcefile: 'preview-generator.ts',
    loader: 'ts',
  },
  bundle: true,
  splitting: false,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outfile: generator,
  alias,
  tsconfig: resolve(root, 'src/render/tsconfig.json'),
  logLevel: 'silent',
})

await import(`${pathToFileURL(generator).href}?${Date.now()}`)
await writeFile(resolve(output, 'index.html'), await readFile(resolve(output, 'dashboard.html')))
console.log(`Rendered 8 preview pages in ${output}`)
