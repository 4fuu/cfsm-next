import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const { compileStylesheet } = await import(new URL('../scripts/lib/styles.mjs', import.meta.url).href)
const root = fileURLToPath(new URL('..', import.meta.url))
const lazyThemeClasses = [
  'size-full',
  'touch-pan-y',
  'cursor-grab',
  'ring-card',
  'border-border/55',
  'h-[15px]',
  'border-t-[1.5px]',
  'bg-rx',
  'text-tx',
]

const selector = (className: string) => `.${className.replace(/[^a-zA-Z0-9_-]/g, '\\$&')}`

test('route stylesheets include classes from lazy theme components', async () => {
  for (const route of ['dashboard', 'detail']) {
    const css = await compileStylesheet(resolve(root, `src/render/styles/${route}.css`))
    for (const className of lazyThemeClasses) {
      assert.ok(css.includes(selector(className)), `${route}.css is missing .${className} used by a lazy theme component`)
    }
  }
})
