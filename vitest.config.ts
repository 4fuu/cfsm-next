import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

const repo = import.meta.dirname
const root = resolve(repo, 'src/render/glyphscape')

export default defineConfig({
  resolve: {
    alias: [
      { find: '@', replacement: root },
      { find: /^react$/, replacement: resolve(repo, 'node_modules/preact/compat') },
      { find: /^react-dom\/client$/, replacement: resolve(repo, 'node_modules/preact/compat') },
      { find: /^react-dom$/, replacement: resolve(repo, 'node_modules/preact/compat') },
      { find: /^react\/jsx-runtime$/, replacement: resolve(repo, 'node_modules/preact/jsx-runtime') },
    ],
  },
  test: {
    environment: 'node',
    include: ['src/render/**/*.test.{ts,tsx}'],
    deps: { inline: ['lucide-react'] },
  },
})
