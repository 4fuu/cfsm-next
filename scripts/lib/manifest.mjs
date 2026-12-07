import { isAbsolute, relative } from 'node:path'

const sourcePath = (root, path) => (isAbsolute(path) ? relative(root, path) : path).replaceAll('\\', '/')

export const DEFERRED_DYNAMIC_MODULES = new Set([
  'src/render/globe-island.tsx',
  'src/render/hydrate.tsx',
  'src/render/glyphscape/components/Globe.tsx',
  'src/render/glyphscape/components/SceneStage.tsx',
])

export const ON_DEMAND_DYNAMIC_MODULES = new Set([
  'src/render/glyphscape/components/AuthGates.tsx',
  'src/render/glyphscape/components/CardPingChart.tsx',
  'src/render/glyphscape/components/CardPingCompact.tsx',
  'src/render/glyphscape/components/CardPingTraffic.tsx',
  'src/render/glyphscape/components/NodeDetail.tsx',
  'src/render/glyphscape/components/NodeTable.tsx',
  'src/render/glyphscape/components/SettingsPanel.tsx',
  'src/render/glyphscape/lib/palette.ts',
  'src/render/glyphscape/lib/pond.ts',
  'src/render/glyphscape/lib/ratesFetch.ts',
  'src/render/glyphscape/lib/realm.ts',
  'src/render/glyphscape/locales/en.ts',
  'src/render/glyphscape/locales/zh-TW.ts',
  'src/render/glyphscape/vendor/ascii-ghost/scene.js',
])

function staticClosure(metafile, entry, root) {
  const outputs = new Set()
  const dynamic = new Set()
  const visit = (path) => {
    if (outputs.has(path)) return
    const output = metafile.outputs[path]
    if (!output) throw new Error(`Missing esbuild output metadata for ${path}`)
    outputs.add(path)
    for (const dependency of output.imports ?? []) {
      if (dependency.external) continue
      if (dependency.kind === 'dynamic-import') dynamic.add(dependency.path)
      else visit(dependency.path)
    }
  }
  visit(entry)
  return { outputs, dynamic }
}

export function classifyDashboardOutputs(metafile, entry, root = process.cwd()) {
  const dashboard = new Set()
  const deferred = new Set()
  const startupQueue = []
  const deferredQueue = []

  const absorb = (closure, target, queue) => {
    for (const path of closure.outputs) {
      if (target.has(path)) continue
      target.add(path)
      for (const dependency of closure.dynamic) queue.push(dependency)
    }
  }

  absorb(staticClosure(metafile, entry, root), dashboard, startupQueue)

  while (startupQueue.length || deferredQueue.length) {
    while (startupQueue.length) {
      const path = startupQueue.shift()
      if (dashboard.has(path) || deferred.has(path)) continue
      const output = metafile.outputs[path]
      if (!output) throw new Error(`Missing esbuild output metadata for ${path}`)
      const module = output.entryPoint ? sourcePath(root, output.entryPoint) : ''
      if (DEFERRED_DYNAMIC_MODULES.has(module)) {
        absorb(staticClosure(metafile, path, root), deferred, deferredQueue)
      } else if (!ON_DEMAND_DYNAMIC_MODULES.has(module)) {
        absorb(staticClosure(metafile, path, root), dashboard, startupQueue)
      }
    }
    while (deferredQueue.length) {
      const path = deferredQueue.shift()
      if (dashboard.has(path) || deferred.has(path)) continue
      const output = metafile.outputs[path]
      if (!output) throw new Error(`Missing esbuild output metadata for ${path}`)
      const module = output.entryPoint ? sourcePath(root, output.entryPoint) : ''
      if (ON_DEMAND_DYNAMIC_MODULES.has(module)) continue
      absorb(staticClosure(metafile, path, root), deferred, deferredQueue)
    }
  }

  const sort = (paths) => [...paths].sort()
  return { dashboard: sort(dashboard), deferred: sort([...deferred].filter((path) => !dashboard.has(path))) }
}
