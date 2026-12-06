import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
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

for (const route of ['dashboard', 'detail', 'admin']) {
  const input = resolve(root, `src/render/styles/${route}.css`)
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

await build({
  absWorkingDir: root,
  entryPoints: [resolve(root, 'src/render/glyphscape/main.tsx')],
  outdir: assets,
  outExtension: { '.js': '.js' },
  entryNames: '[name]',
  chunkNames: 'chunk-[hash]',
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

const adminClient = resolve(root, 'src/render/admin/client.tsx')
try {
  await access(adminClient)
  await build({
    absWorkingDir: root,
    entryPoints: [adminClient],
    outdir: assets,
    entryNames: '[name]',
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

await writeFile(resolve(dist, '.keep'), '')
