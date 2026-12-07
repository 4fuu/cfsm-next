import assert from 'node:assert/strict'
import { test } from 'node:test'

const { classifyDashboardOutputs } = await import(new URL('../scripts/lib/manifest.mjs', import.meta.url).href)

const root = '/repo'
const output = (entryPoint: string | undefined, imports: [string, string][]) => ({
  entryPoint: entryPoint ? `${root}/${entryPoint}` : undefined,
  imports: imports.map(([path, kind]) => ({ path, kind, external: false })),
})

test('dashboard manifest counts unknown startup imports and separates deferred decoration', () => {
  const metafile = {
    outputs: {
      'dist/assets/app.js': output('src/render/glyphscape/main.tsx', [
        ['dist/assets/core.js', 'import-statement'],
        ['dist/assets/scene.js', 'dynamic-import'],
        ['dist/assets/globe.js', 'dynamic-import'],
        ['dist/assets/globe-island.js', 'dynamic-import'],
        ['dist/assets/hydrate.js', 'dynamic-import'],
        ['dist/assets/detail.js', 'dynamic-import'],
        ['dist/assets/future.js', 'dynamic-import'],
      ]),
      'dist/assets/core.js': output('', []),
      'dist/assets/scene.js': output('src/render/glyphscape/components/SceneStage.tsx', [
        ['dist/assets/core.js', 'import-statement'],
        ['dist/assets/scene-shared.js', 'import-statement'],
        ['dist/assets/pond.js', 'dynamic-import'],
        ['dist/assets/ghost.js', 'dynamic-import'],
      ]),
      'dist/assets/scene-shared.js': output('', []),
      'dist/assets/pond.js': output('src/render/glyphscape/vendor/ascii-pond/pond.js', []),
      'dist/assets/ghost.js': output('src/render/glyphscape/vendor/ascii-ghost/scene.js', []),
      'dist/assets/globe.js': output('src/render/glyphscape/components/Globe.tsx', [
        ['dist/assets/core.js', 'import-statement'],
      ]),
      'dist/assets/globe-island.js': output('src/render/globe-island.tsx', [
        ['dist/assets/core.js', 'import-statement'],
        ['dist/assets/globe.js', 'import-statement'],
      ]),
      'dist/assets/hydrate.js': output('src/render/hydrate.tsx', [
        ['dist/assets/core.js', 'import-statement'],
        ['dist/assets/detail.js', 'dynamic-import'],
      ]),
      'dist/assets/detail.js': output('src/render/glyphscape/components/NodeDetail.tsx', []),
      'dist/assets/future.js': output('src/render/glyphscape/components/Future.tsx', []),
    },
  }

  assert.deepEqual(classifyDashboardOutputs(metafile, 'dist/assets/app.js', root), {
    dashboard: ['dist/assets/app.js', 'dist/assets/core.js', 'dist/assets/future.js'],
    deferred: ['dist/assets/globe-island.js', 'dist/assets/globe.js', 'dist/assets/hydrate.js', 'dist/assets/pond.js', 'dist/assets/scene-shared.js', 'dist/assets/scene.js'],
  })
})
