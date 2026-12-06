// One Vitest program for the ported theme: the `@/` alias and React mapped to
// preact/compat, the same way src/render/tsconfig.json does for the type checker.
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const root = fileURLToPath(new URL('../../', import.meta.url));
const glyphscape = fileURLToPath(new URL('./glyphscape/', import.meta.url));
const modules = fileURLToPath(new URL('../../node_modules/', import.meta.url));

export default defineConfig({
  root,
  resolve: {
    alias: [
      { find: '@', replacement: glyphscape },
      { find: /^react-dom\/client$/, replacement: `${modules}preact/compat/client.mjs` },
      { find: /^react-dom$/, replacement: `${modules}preact/compat/dist/compat.mjs` },
      { find: /^react\/jsx-runtime$/, replacement: `${modules}preact/jsx-runtime/dist/jsxRuntime.mjs` },
      { find: /^react$/, replacement: `${modules}preact/compat/dist/compat.mjs` },
    ],
  },
  test: {
    environment: 'node',
    include: ['src/render/**/*.test.{ts,tsx}'],
    setupFiles: [fileURLToPath(new URL('./vitest.setup.ts', import.meta.url))],
  },
});
