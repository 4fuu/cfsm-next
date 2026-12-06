import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, relative, resolve } from 'node:path'
import { build } from 'esbuild'
import { compile, optimize } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = resolve(root, 'dist')
const assets = resolve(dist, 'assets')

await rm(dist, { recursive: true, force: true })
await mkdir(assets, { recursive: true })
await cp(resolve(root, 'public'), dist, { recursive: true }).catch((error) => {
  if (error?.code !== 'ENOENT') throw error
})

for (const [route, input] of [
  ['dashboard', resolve(root, 'src/render/styles/dashboard.css')],
  ['detail', resolve(root, 'src/render/styles/detail.css')],
  ['admin', resolve(root, 'src/render/admin/index.css')],
]) {
  const compiler = await compile(await readFile(input, 'utf8'), {
    base: dirname(input),
    onDependency: () => {},
  })
  const scanner = new Scanner({ sources: compiler.sources })
  const candidates = new Set(scanner.scan())
  const output = compiler.build([...candidates])
  await writeFile(resolve(assets, `${route}.css`), optimize(output, { minify: true }).code)
}

const alias = {
  react: 'preact/compat',
  'react-dom': 'preact/compat',
  'react-dom/client': 'preact/compat',
  'react/jsx-runtime': 'preact/jsx-runtime',
}

async function bundleClient(entryName, entryPath, chunkPrefix) {
  return build({
    absWorkingDir: root,
    entryPoints: { [entryName]: resolve(root, entryPath) },
    outdir: assets,
    outExtension: { '.js': '.js' },
    entryNames: '[name]',
    chunkNames: `${chunkPrefix}-[hash]`,
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    tsconfig: resolve(root, 'src/render/tsconfig.json'),
    alias,
    metafile: true,
  })
}

const appBuild = await bundleClient('app', 'src/render/glyphscape/main.tsx', 'app-chunk')
await bundleClient('detail', 'src/render/glyphscape/detail.tsx', 'detail-chunk')

const adminClient = resolve(root, 'src/render/admin/client.tsx')
try {
  await access(adminClient)
  await build({
    absWorkingDir: root,
    entryPoints: [adminClient],
    outdir: assets,
    entryNames: 'admin',
    chunkNames: 'admin-chunk-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    tsconfig: resolve(root, 'src/render/tsconfig.json'),
    alias,
  })
} catch (error) {
  if (error?.code !== 'ENOENT') throw error
}

async function filesUnder(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) files.push(...await filesUnder(path))
    else if (entry.isFile()) files.push(path)
  }
  return files
}

function staticOutputs(metafile, entry) {
  const outputs = new Set()
  const visit = (path) => {
    if (outputs.has(path)) return
    const output = metafile.outputs[path]
    if (!output) throw new Error(`Missing esbuild output metadata for ${path}`)
    outputs.add(path)
    for (const dependency of output.imports ?? []) {
      if (dependency.external || dependency.kind === 'dynamic-import') continue
      visit(dependency.path)
    }
  }
  visit(entry)
  return [...outputs].map((path) => relative(dist, path)).sort()
}

const dashboardScripts = staticOutputs(appBuild.metafile, 'dist/assets/app.js')
const dashboardStylesheets = ['assets/dashboard.css']
const dashboardFonts = (await filesUnder(resolve(dist, 'fonts')))
  .filter((path) => /\.(?:woff2?|ttf|otf)$/i.test(path))
  .map((path) => relative(dist, path))
  .sort()
const dashboardReferences = [...dashboardScripts, ...dashboardStylesheets, ...dashboardFonts]
const referenced = new Set(dashboardReferences)
const onDemand = (await filesUnder(dist))
  .map((path) => relative(dist, path))
  .filter((path) => path !== 'assets/manifest.json' && path !== '.keep' && !referenced.has(path))
  .sort()

await writeFile(resolve(assets, 'manifest.json'), JSON.stringify({
  schema: 1,
  dashboard: {
    scripts: dashboardScripts,
    stylesheets: dashboardStylesheets,
    fonts: dashboardFonts,
    references: dashboardReferences,
  },
  onDemand: { references: onDemand },
}, null, 2))
await writeFile(resolve(dist, '.keep'), '')
