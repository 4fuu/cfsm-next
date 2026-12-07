import { describe, expect, it } from 'vitest'

import { resolveTheme } from './theme'

describe('theme resolution', () => {
  it('keeps an explicit visitor choice across site defaults and system changes', () => {
    expect(resolveTheme('light', 'dark', false)).toBe(true)
    expect(resolveTheme('dark', 'light', true)).toBe(false)
  })

  it('uses the site default before the system preference', () => {
    expect(resolveTheme('dark', null, false)).toBe(true)
    expect(resolveTheme('light', null, true)).toBe(false)
    expect(resolveTheme('auto', null, true)).toBe(true)
    expect(resolveTheme('auto', null, false)).toBe(false)
  })
})
