import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  root: here('../'),
  resolve: {
    alias: [
      { find: '@', replacement: here('../glyphscape') },
      { find: /^react$/, replacement: here('../../../node_modules/preact/compat/dist/compat.mjs') },
      { find: /^react-dom$/, replacement: here('../../../node_modules/preact/compat/dist/compat.mjs') },
      { find: /^react-dom\/client$/, replacement: here('../../../node_modules/preact/compat/dist/compat.mjs') },
      { find: /^react\/jsx-runtime$/, replacement: here('../../../node_modules/preact/jsx-runtime/dist/jsxRuntime.mjs') },
    ],
  },
  test: { include: ['admin/**/*.test.tsx'], environment: 'node' },
})
