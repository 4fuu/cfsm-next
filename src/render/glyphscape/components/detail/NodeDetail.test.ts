import { h } from "preact"
import render from "preact-render-to-string"
import { afterEach, expect, test } from "vitest"

import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG, FIXTURE_SYS_CONFIG, fixtureHistory } from "../../../../../test/fixtures.ts"
import { HISTORY_RANGES } from "../../../../shared/types.ts"
import { setLang } from "../../lib/i18n.ts"
import { liveServerToNode } from "../../lib/live.ts"
import { NodeDetail } from "../NodeDetail.tsx"

afterEach(() => setLang("zh"))

test("server-renders the detail facts, every range and gapped history charts", () => {
  setLang("en")
  const now = Date.now()
  const fixture = {
    ...FIXTURE_SERVERS[0]!,
    last_updated: now,
    last_seen_ts: now,
    is_online: true,
    sysConfig: FIXTURE_SYS_CONFIG,
  }
  const node = { ...liveServerToNode(fixture), siteConfig: FIXTURE_SITE_CONFIG }
  const generated = fixtureHistory(fixture.id, 1, 300_000)
  const missing = generated.points[2]!
  const history = {
    ...generated,
    points: generated.points.filter((_, index) => index !== 2),
    gaps: [{ from: missing.ts - 150_000, to: missing.ts + 150_000 }],
  }

  const props = {
    node,
    initialHistory: history,
    initialHours: 1,
    allowLongHistory: false,
    price: true,
    rates: { cny: { USD: 7 }, date: "2026-12-06", live: false },
    primary: "CNY" as const,
    turnstileEnabled: false,
    onUnauthorized: () => {},
    onForbidden: () => {},
  }
  const html = render(h(NodeDetail, props))

  expect(html).toContain("Machine")
  expect(html).toContain("Memory / Disk")
  expect(html).toContain("5-minute averages")
  expect(html).toContain("CPU · Peak")
  for (const range of HISTORY_RANGES) expect(html).toContain(`>${range.label}</button>`)
  expect(html).toContain('aria-label="CPU usage, use left and right arrow keys to step through"')
  expect(html).toContain('stroke="var(--ink)"')
  expect(html.match(/<svg/g)?.length).toBeGreaterThanOrEqual(5)

  const cpu = html.match(/<svg[^>]*aria-label="CPU usage[^>]*"[^>]*>([\s\S]*?)<\/svg>/)?.[1] ?? ""
  const paths = [...cpu.matchAll(/ d="([^"]+)"/g)].map((match) => match[1])
  expect(paths.some((path) => (path?.match(/M/g)?.length ?? 0) >= 2)).toBe(true)

  const latencyHtml = render(h(NodeDetail, { ...props, tab: "latency" }))
  expect(latencyHtml).toContain('stroke="var(--chart-1)"')
  const latency = latencyHtml.match(/<svg[^>]*aria-label="Latency"[^>]*>([\s\S]*?)<\/svg>/)?.[1] ?? ""
  const latencyPaths = [...latency.matchAll(/ d="([^"]+)"/g)].map((match) => match[1])
  expect(latencyPaths.some((path) => (path?.match(/M/g)?.length ?? 0) >= 2)).toBe(true)
})

test("opens on a day of stored history when the page carries no range of its own", () => {
  setLang("en")
  const now = Date.now()
  const fixture = { ...FIXTURE_SERVERS[0]!, last_updated: now, last_seen_ts: now, is_online: true }
  const node = { ...liveServerToNode(fixture), siteConfig: FIXTURE_SITE_CONFIG }
  const html = render(h(NodeDetail, {
    node,
    allowLongHistory: false,
    price: false,
    rates: { cny: { USD: 7 }, date: "2026-12-06", live: false },
    primary: "CNY" as const,
    turnstileEnabled: false,
    onUnauthorized: () => {},
    onForbidden: () => {},
  }))
  const pressed = [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>([^<]+)<\/button>/g)].map((match) => match[1])
  expect(pressed).toEqual(["1d"])
})

test("labels the raw tier as averages once a range buckets it", () => {
  setLang("en")
  const now = Date.now()
  const fixture = { ...FIXTURE_SERVERS[0]!, last_updated: now, last_seen_ts: now, is_online: true }
  const node = { ...liveServerToNode(fixture), siteConfig: FIXTURE_SITE_CONFIG }
  const props = {
    node,
    allowLongHistory: false,
    price: false,
    rates: { cny: { USD: 7 }, date: "2026-12-06", live: false },
    primary: "CNY" as const,
    turnstileEnabled: false,
    onUnauthorized: () => {},
    onForbidden: () => {},
  }
  const bucketed = { ...fixtureHistory(fixture.id, 24, 300_000), resolution: "raw" as const }
  expect(render(h(NodeDetail, { ...props, initialHours: 24, initialHistory: bucketed }))).toContain("5-minute averages")
  const raw = { ...fixtureHistory(fixture.id, 0.5, 10_000), resolution: "raw" as const }
  expect(render(h(NodeDetail, { ...props, initialHours: 0.5, initialHistory: raw }))).toContain("Raw samples")
})
