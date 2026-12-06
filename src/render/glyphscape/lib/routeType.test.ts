import { describe, expect, it } from 'vitest'
import { extractServerRoutes, getRouteTier, normalizeRouteLabel, routeText } from './routeType'

describe('routeType utility', () => {
  it('normalizes labels by stripping control chars and angle brackets, collapsing whitespace, and capping at 32 chars', () => {
    expect(normalizeRouteLabel(undefined)).toBe('')
    expect(normalizeRouteLabel(null)).toBe('')
    expect(normalizeRouteLabel('')).toBe('')
    expect(normalizeRouteLabel('  <CN2\t\n GIA>\u0007  ')).toBe('CN2 GIA')
    expect(normalizeRouteLabel('A'.repeat(40))).toBe('A'.repeat(32))
  })

  it('classifies route tiers in strict precedence order', () => {
    expect(getRouteTier('CN2 GIA')).toBe('premium')
    expect(getRouteTier('gia')).toBe('premium')
    expect(getRouteTier('AS9929')).toBe('premium')
    expect(getRouteTier('CMIN2')).toBe('premium')
    expect(getRouteTier('IEPL 专线')).toBe('premium')
    expect(getRouteTier('CTGNet')).toBe('premium')

    expect(getRouteTier('CN2 GT')).toBe('optimized')
    expect(getRouteTier('CN2')).toBe('optimized')
    expect(getRouteTier('4837')).toBe('optimized')
    expect(getRouteTier('CMI')).toBe('optimized')
    expect(getRouteTier('BGP')).toBe('optimized')

    expect(getRouteTier('163')).toBe('standard')
    expect(getRouteTier('AS4134 普通线路')).toBe('standard')
    expect(getRouteTier('NTT 绕路')).toBe('standard')
    expect(getRouteTier('Cogent')).toBe('standard')

    expect(getRouteTier('自定义线路')).toBe('default')
    expect(getRouteTier('')).toBe('default')
  })

  it('extracts only non-empty routes using custom carrier labels with fallbacks', () => {
    expect(extractServerRoutes({ route_ct: '', route_cu: '   ', route_cm: undefined })).toEqual([])

    const routes = extractServerRoutes(
      {
        route_ct: 'CN2 GIA',
        route_cu: '4837',
        route_cm: '<\u0000>',
      },
      { custom_ct_name: '电信专线', custom_cu_name: '联通', custom_cm_name: '移动' },
    )
    expect(routes).toEqual([
      { key: 'ct', field: 'route_ct', label: '电信专线', value: 'CN2 GIA', tier: 'premium', go: '', back: 'CN2 GIA', probe: '' },
      { key: 'cu', field: 'route_cu', label: '联通', value: '4837', tier: 'optimized', go: '', back: '4837', probe: '' },
    ])

    const fallbackRoutes = extractServerRoutes(
      {
        route_ct: 'CN2 GIA',
        route_cu: '9929',
        sysConfig: { custom_ct_name: '电信回落', custom_cu_name: '' },
      },
      { ct: '', custom_ct_name: '', custom_cu_name: '' },
    )
    expect(fallbackRoutes.map((r) => [r.key, r.label])).toEqual([
      ['ct', '电信回落'],
      ['cu', '联通'],
    ])
  })

  it('reads outbound routes, takes the weaker tier, and keeps the probe only while it matches the route', () => {
    const meta = JSON.stringify({
      ct: { route: '163', city: "Xi'an", country: 'CN', asn: 4134, network: 'Chinanet Backbone' },
      cu: { route: '4837', city: 'Wuxi', country: 'CN', asn: 4837 },
    })
    const routes = extractServerRoutes({
      route_ct: 'CN2 GIA',
      route_go_ct: '163',
      route_cu: '9929',
      route_go_cu: '9929',
      route_go_cm: 'CMI',
      route_go_meta: meta,
    })
    expect(routes.map((r) => [r.key, r.go, r.back, r.value, r.tier, r.probe])).toEqual([
      ['ct', '163', 'CN2 GIA', '163 CN2 GIA', 'standard', "Xi'an, CN AS4134"],
      // The probe found 4837 but an admin has since typed 9929: the probe no longer describes it.
      ['cu', '9929', '9929', '9929', 'premium', ''],
      ['cm', 'CMI', '', 'CMI', 'optimized', ''],
    ])
    expect(routes.map(routeText)).toEqual(['去 163 · 回 CN2 GIA', '9929', '去 CMI'])

    // Older hubs send no outbound fields; a malformed meta is ignored.
    expect(extractServerRoutes({ route_ct: 'CN2 GT', route_go_meta: '{oops' })).toEqual([
      { key: 'ct', field: 'route_ct', label: '电信', value: 'CN2 GT', tier: 'optimized', go: '', back: 'CN2 GT', probe: '' },
    ])
  })
})
