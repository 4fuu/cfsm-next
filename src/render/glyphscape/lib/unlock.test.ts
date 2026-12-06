import { describe, expect, it } from 'vitest'
import { isUnlockStale, parseUnlock, UNLOCK_STALE_MS, unlockTier } from './unlock'

describe('unlock results', () => {
  it('is absent when the hub sends nothing, an empty string or junk (upstream hubs, hidden from visitors)', () => {
    expect(parseUnlock(undefined)).toBeNull()
    expect(parseUnlock('')).toBeNull()
    expect(parseUnlock('  ')).toBeNull()
    expect(parseUnlock('{not json')).toBeNull()
    expect(parseUnlock('[]')).toBeNull()
    expect(parseUnlock('{"at":1,"v4":{"netflix":{"s":"maybe"}}}')).toBeNull()
  })

  it('lists checked services in a fixed order, keeping each stack and the better of the two', () => {
    const info = parseUnlock(JSON.stringify({
      at: 1764000000000,
      v4: { tiktok: { s: 'yes', r: 'jp' }, netflix: { s: 'originals', r: 'JP' }, unknown: { s: 'yes' }, chatgpt: { s: 'no', r: 'x1' } },
      v6: { netflix: { s: 'yes', r: 'JP' }, chatgpt: { s: 'failed' } },
    }))
    expect(info?.at).toBe(1764000000000)
    expect(info?.hasV6).toBe(true)
    expect(info?.rows.map((r) => [r.key, r.v4?.s ?? null, r.v6?.s ?? null, r.best.s, r.best.r])).toEqual([
      ['netflix', 'originals', 'yes', 'yes', 'JP'],
      ['chatgpt', 'no', 'failed', 'no', ''],
      ['tiktok', 'yes', null, 'yes', 'JP'],
    ])
  })

  it('returns the same object for the same string, so an unchanged node is reused', () => {
    const raw = JSON.stringify({ at: 5, v4: { youtube: { s: 'yes', r: 'US' } } })
    expect(parseUnlock(raw)).toBe(parseUnlock(raw))
    expect(parseUnlock(raw)?.hasV6).toBe(false)
  })

  it('maps statuses to tiers and marks old results stale', () => {
    expect(unlockTier('yes')).toBe('good')
    expect(['originals', 'web', 'soon'].map((s) => unlockTier(s as 'web'))).toEqual(['partial', 'partial', 'partial'])
    expect(unlockTier('no')).toBe('bad')
    expect(unlockTier('failed')).toBe('unknown')
    const now = 2_000_000_000_000
    expect(isUnlockStale({ at: now - UNLOCK_STALE_MS - 1 }, now)).toBe(true)
    expect(isUnlockStale({ at: now - 60_000 }, now)).toBe(false)
    expect(isUnlockStale({ at: 0 }, now)).toBe(false)
  })
})
