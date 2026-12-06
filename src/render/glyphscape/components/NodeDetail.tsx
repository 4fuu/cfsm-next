import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react"

import { Skeleton } from "@/components/ui/skeleton"
import { daysLeft, monthUsage } from "@/components/NodeCard"
import { LatencyChart, type PingRow } from "@/components/detail/LatencyChart"
import { ResourceCharts, ResourceSkeleton } from "@/components/detail/ResourceCharts"
import {
  CHART_MARGIN, isDense, PALETTE, pct, Placeholder, RING, Swatch, axisWidth, binaryAxis, useNarrow,
} from "@/components/detail/chart"
import type { Node } from "@/lib/api"
import { getCfsmCarriers } from "@/lib/cfsmAdapter"
import { httpRequest } from "@/lib/cfsmHttp"
import { getLang, t, tk } from "@/lib/i18n"
import { HISTORY_RANGES, type HistoryResponse } from "../../../shared/types.ts"
import { insertGaps, mapHistory, type DetailHistory, type DetailMetricRow } from "./detail/history"
import { PingConfig, PingSummaryLines, buildNodeProbeLines } from "@/components/CardPing"
import { RouteBadge, RouteStrip } from "@/components/RouteBadge"
import { UnlockTable } from "@/components/UnlockBadges"
import { convert, remaining, type Rates } from "@/lib/cost"
import {
  axisTop, bytes, cycle, despike, quarters, rollingMean, cpuName, FOREVER, money, pair,
  RATE_FLOOR, sinceSeen, withGaps,
} from "@/lib/format"

const TABS = [
  { key: "resources", label: tk("资源") },
  { key: "latency", label: tk("网络延迟") },
] as const
type TabKey = (typeof TABS)[number]["key"]

type Loaded = { nodeId: string; hours: number; attempt: number; history: DetailHistory; failed: string }

const EMPTY: DetailHistory = { metrics: [], ping: [], probes: {}, loss: {}, step: 0, resolution: "raw", gaps: [] }

const UPTIME_SLICES = 96
const UPTIME_SLICES_NARROW = 48
const LATENCY_HEIGHT = "h-[clamp(18rem,45svh,28rem)]"

function resolutionLabel(history: DetailHistory): string {
  const lang = getLang()
  if (history.resolution === "raw") return lang === "en" ? "Raw samples" : lang === "zh-TW" ? "原始樣本" : "原始样本"
  const minutes = history.step / 60
  const value = minutes >= 60 && minutes % 60 === 0 ? minutes / 60 : minutes
  const unit = minutes >= 1440 && minutes % 1440 === 0 ? "day" : minutes >= 60 && minutes % 60 === 0 ? "hour" : "minute"
  if (lang === "en") return `${value}-${unit} averages`
  if (lang === "zh-TW") return `${value} ${unit === "day" ? "天" : unit === "hour" ? "小時" : "分鐘"}平均值`
  return `${value} ${unit === "day" ? "天" : unit === "hour" ? "小时" : "分钟"}平均值`
}

const rateRung = (index: number) => 1024 ** Math.floor(index / 3) * 10 ** (index % 3)

function rateRungs(low: number, high: number): [number, number] {
  let bottom = 3
  while (rateRung(bottom + 1) <= Math.min(low, high)) bottom++
  let top = bottom + 1
  while (rateRung(top) < high) top++
  return [bottom, top]
}

function rateTicks(bottom: number, top: number): number[] {
  const step = Math.ceil((top - bottom) / 5)
  const ticks: number[] = []
  for (let i = top; i >= bottom; i -= step) ticks.unshift(rateRung(i))
  return ticks
}

function snugRateAxis(low: number, high: number, narrow: boolean): { domain: [number, number]; ticks: number[] } {
  const [bottom, top] = rateRungs(low, high)
  const below = rateRung(top - 1)
  const times = top - 1 > bottom ? [2, 5].find((k) => below * k >= high * 1.1) : undefined
  if (times === undefined) {
    return { domain: [rateRung(bottom), rateRung(top)], ticks: rateTicks(bottom, top) }
  }
  const ticks = rateTicks(bottom, top - 1)
  return { domain: [rateRung(bottom), below * times], ticks: times === 5 && !narrow ? [...ticks, below * 5] : ticks }
}

function windowOf(last: number | undefined, hours: number, step: number | undefined, gone: number): [number, number] {
  const end = last === undefined ? 0 : last + gone * (step ?? 0) * 1_000
  return [end - hours * 3_600_000, end]
}

function despikeWindow(points: { ts: number }[]): number {
  let step = Infinity
  for (let i = 1; i < points.length; i++) step = Math.min(step, points[i].ts - points[i - 1].ts)
  if (!Number.isFinite(step) || step <= 0) return 3
  return Math.min(15, Math.max(3, Math.round(420 / step) | 1))
}

function Fact({ label, value }: { label: string; value?: React.ReactNode }) {
  if (value === null || value === undefined || value === "") return null
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-4 border-b border-dashed py-2 last:border-b-0">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="tnum min-w-0 text-right text-[13px] break-words">{value}</dd>
    </div>
  )
}

/**
 * Joins the present items with " · ". Each item is an inline-block, so a short
 * one moves to the next line whole instead of splitting at its spaces, while one
 * wider than the column (a vendor OS name on a phone) wraps inside its own box
 * rather than pushing the page sideways.
 */
function parts(...items: (string | undefined | null)[]): React.ReactNode {
  const kept = items.filter((s): s is string => !!s)
  if (!kept.length) return null
  return kept.map((s, i) => (
    <span key={i}>
      {i > 0 && " · "}
      <span className="inline-block max-w-full break-words">{s}</span>
    </span>
  ))
}

function Facts({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className="mb-1 text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase">{title}</h3>
      <dl>{children}</dl>
    </section>
  )
}

const RESOURCE_KEYS = ["cpu", "mem_used", "swap_used", "rx", "tx", "disk_used", "tcp", "udp", "procs"] as const

export function NodeDetail({
  node,
  initialHistory,
  initialHours,
  price,
  rates,
  primary,
  turnstileEnabled,
  onUnauthorized,
  onForbidden,
  tab: controlledTab,
  onTab
}: {
  node: Node
  initialHistory?: HistoryResponse
  initialHours?: number
  allowLongHistory: boolean
  price: boolean
  rates: Rates
  primary: "CNY" | "USD"
  turnstileEnabled: boolean
  onUnauthorized: (baseUrl: string) => void
  onForbidden: (baseUrl: string) => void
  tab?: TabKey
  onTab?: (tab: TabKey) => void
}) {
  const ranges = HISTORY_RANGES
  const startHours = initialHours ?? initialHistory?.hours ?? ranges[0].hours
  const initialMapped = useMemo(
    () => initialHistory && initialHistory.id === node.rawId ? mapHistory(initialHistory, getCfsmCarriers(node.siteConfig)) : null,
    [initialHistory, node.rawId, node.siteConfig],
  )
  const [localTab, setLocalTab] = useState<TabKey>(controlledTab ?? "resources")
  const tab = controlledTab ?? localTab
  const setTab = useCallback((next: TabKey) => {
    setLocalTab(next)
    onTab?.(next)
  }, [onTab])

  const [picked, setPicked] = useState({ resources: startHours, latency: startHours })
  const rawHours = picked[tab]
  const hours = ranges.some((r) => r.hours === rawHours) ? rawHours : startHours

  const [smooth, setSmooth] = useState(false)
  const [hiddenProbes, setHiddenProbes] = useState<number[]>([])
  const [loaded, setLoaded] = useState<Loaded | null>(() => initialMapped
    ? { nodeId: node.id, hours: startHours, attempt: 0, history: initialMapped, failed: "" }
    : null)
  const [attempt, setAttempt] = useState(0)
  const [, startDrawing] = useTransition()
  const narrow = useNarrow()

  useEffect(() => {
    setPicked({ resources: startHours, latency: startHours })
    setAttempt(0)
    setLoaded(initialMapped ? { nodeId: node.id, hours: startHours, attempt: 0, history: initialMapped, failed: "" } : null)
  }, [node.id, startHours, initialHistory, initialMapped])

  const current = loaded?.nodeId === node.id ? loaded : undefined
  const data = current?.history ?? null
  const shownHours = current?.hours ?? hours
  const failed = current?.failed ?? ""
  const stale = !!current && (current.hours !== hours || current.attempt !== attempt)

  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, desktop: false })
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const measure = () => setSize((was) => {
      const width = Math.round(el.clientWidth / 8) * 8
      const desktop = window.innerWidth >= 1024
      return was.width === width && was.desktop === desktop ? was : { width, desktop }
    })
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  const panelWidth = tab === "resources" && size.desktop ? (size.width - 40) / 2 : size.width
  const plot = Math.max(120, panelWidth - axisWidth(narrow) - CHART_MARGIN.right)
  const widePlot = panelWidth === size.width ? null : Math.max(120, size.width - axisWidth(narrow) - CHART_MARGIN.right)

  useEffect(() => {
    let active = true
    const settle = (history: DetailHistory, failMsg = "") => {
      if (!active) return
      startDrawing(() => setLoaded({ nodeId: node.id, hours, attempt, history, failed: failMsg }))
    }
    if (initialMapped && hours === startHours && attempt === 0) {
      if (current?.history !== initialMapped) settle(initialMapped)
      return
    }
    void httpRequest<HistoryResponse>(
      "GET",
      node.apiBase,
      `/api/history?id=${encodeURIComponent(node.rawId)}&hours=${hours}`,
      undefined,
      {
        includeAuth: true,
        includeTurnstile: turnstileEnabled,
        includeTurnstileToken: turnstileEnabled,
        includeTurnstileVerified: turnstileEnabled,
        timeoutMs: 20000,
        onUnauthorized,
        onForbidden,
      },
    )
      .then((res) => {
        if (res.error || !res.data || !Array.isArray(res.data.points)) {
          settle(EMPTY, res.error || tk("无法读取历史数据"))
          return
        }
        settle(mapHistory(res.data, getCfsmCarriers(node.siteConfig)))
      })
      .catch((error: unknown) => settle(EMPTY, error instanceof Error && error.message ? error.message : tk("网络异常")))
    return () => {
      active = false
    }
  }, [node.id, node.rawId, node.apiBase, node.siteConfig, hours, attempt, turnstileEnabled, onUnauthorized, onForbidden, initialMapped, startHours])

  const shownKey = current ? `${tab}:${current.nodeId}:${current.hours}:${current.attempt}` : ""
  const [painted, setPainted] = useState(shownKey)
  useEffect(() => {
    if (!shownKey) return
    let second = 0
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setPainted(shownKey))
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [shownKey])

  const [drawnStage, setDrawnStage] = useState(shownKey)
  const [zoomSlot, setZoomSlot] = useState<HTMLElement | null>(null)

  const floorKey = `${node.id}:${size.width}`
  const [floor, setFloor] = useState({ key: "", height: 0 })
  const region = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = content.current
    if (!el) return
    const watch = new ResizeObserver(() => {
      const height = el.offsetHeight
      const room = Math.max(0, document.documentElement.scrollHeight - innerHeight - scrollY)
      setFloor((f) => {
        const held = f.key === floorKey ? f.height : 0
        if (height >= held) return height === held ? f : { key: floorKey, height }
        const next = Math.max(height, held - room)
        return next === held ? f : { key: floorKey, height: next }
      })
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [floorKey])

  useEffect(() => {
    let frame = 0
    const relax = () => {
      frame = 0
      const outer = region.current
      const inner = content.current
      if (!outer || !inner) return
      const reach = Math.ceil(innerHeight - outer.getBoundingClientRect().top)
      setFloor((f) => {
        if (f.key !== floorKey || f.height <= inner.offsetHeight) return f
        const height = Math.max(inner.offsetHeight, Math.min(f.height, reach))
        return height === f.height ? f : { key: floorKey, height }
      })
    }
    const scrolled = () => {
      frame ||= requestAnimationFrame(relax)
    }
    addEventListener("scroll", scrolled, { passive: true })
    return () => {
      removeEventListener("scroll", scrolled)
      cancelAnimationFrame(frame)
    }
  }, [floorKey])

  const minHeight = floor.key === floorKey ? floor.height : 0
  const m = node.metrics

  const pingSeries = useMemo(
    () =>
      [...new Set((data?.ping ?? []).map((p) => p.task_id))]
        .map((id) => {
          const points = (data?.ping ?? []).filter((p) => p.task_id === id)
          const loss = data?.loss?.[id] ?? 0
          return { id, name: data?.probes?.[id] ?? t("探测 {n}", { n: id }), points, loss }
        })
        .filter((s) => s.points.length > 0),
    [data],
  )
  const probeOrder = useMemo(() => pingSeries.map((s) => s.id), [pingSeries])

  const gapSpans = useMemo(
    () => (data?.gaps ?? []).map((gap) => ({ from: gap.from * 1_000, to: gap.to * 1_000 })),
    [data],
  )

  const metricRows = useMemo(() => {
    const lift = (v: number) => Math.max(v, RATE_FLOOR)
    return (data?.metrics ?? []).map((p) => {
      const row: DetailMetricRow & {
        cpu_band?: [number, number]
        rx?: number
        tx?: number
        rx_band?: [number, number]
        tx_band?: [number, number]
      } = { ...p, ts: p.ts * 1_000 }
      if (p.cpu !== undefined) row.cpu_band = [p.cpu, Math.max(p.cpu, p.cpu_max ?? p.cpu)]
      if (p.net_rx !== undefined) {
        row.rx = lift(p.net_rx)
        row.rx_band = [row.rx, lift(Math.max(p.net_rx, p.net_rx_max ?? p.net_rx))]
      }
      if (p.net_tx !== undefined) {
        row.tx = lift(p.net_tx)
        row.tx_band = [row.tx, lift(Math.max(p.net_tx, p.net_tx_max ?? p.net_tx))]
      }
      return row
    })
  }, [data])

  const { chartRows, solo } = useMemo(() => {
    const rows = withGaps(insertGaps(metricRows, gapSpans)) as Record<string, unknown>[]
    const soloSet = new Set<string>()
    const has = (r: Record<string, unknown> | undefined, k: string) => r?.[k] !== undefined && r[k] !== null
    rows.forEach((r, i) => {
      for (const k of RESOURCE_KEYS) {
        if (has(r, k) && !has(rows[i - 1], k) && !has(rows[i + 1], k)) {
          r.solo = { ...(r.solo as object), [k]: true }
          soloSet.add(k)
        }
      }
    })
    return { chartRows: rows as { ts: number }[], solo: soloSet }
  }, [metricRows, gapSpans])

  const peak = useMemo(() => {
    let cpu: number | null = null
    let rx = 0
    let tx = 0
    for (const row of metricRows) {
      cpu = Math.max(cpu ?? 0, row.cpu_max ?? row.cpu ?? 0)
      rx = Math.max(rx, row.net_rx_max ?? row.net_rx ?? 0)
      tx = Math.max(tx, row.net_tx_max ?? row.net_tx ?? 0)
    }
    return { cpu, net: rx || tx ? { rx, tx } : null }
  }, [metricRows])

  const axes = useMemo(() => {
    const max = (pick: (m: (typeof metricRows)[number]) => number | undefined) =>
      metricRows.reduce((hi, item) => Math.max(hi, pick(item) ?? 0), 0)
    const cpu = axisTop(max((item) => item.cpu_band?.[1]), 4, 100)
    const mem = Math.max(node.mem_total, max((item) => item.swap_used))
    const counts = axisTop(max((item) => Math.max(item.tcp ?? 0, item.udp ?? 0, item.procs ?? 0)), 8, Infinity)
    let low = Infinity
    let high = 0
    for (const item of metricRows) {
      for (const value of [item.rx, item.tx, item.rx_band?.[1], item.tx_band?.[1]]) {
        if (value === undefined) continue
        low = Math.min(low, value)
        high = Math.max(high, value)
      }
    }
    return {
      cpu: { domain: [0, cpu], ticks: quarters(cpu) },
      mem: binaryAxis(mem),
      counts: { domain: [0, counts], ticks: quarters(counts) },
      rate: snugRateAxis(Number.isFinite(low) ? low : RATE_FLOOR, high, narrow),
    }
  }, [metricRows, node.mem_total, narrow])

  const has = useMemo(() => {
    const rows = data?.metrics ?? []
    return {
      swap: node.swap_total > 0 && rows.some((item) => item.swap_used !== undefined),
      counts: rows.some((item) => item.tcp !== undefined || item.procs !== undefined),
    }
  }, [data, node.swap_total])

  const step = data?.step
  const gone = !node.online && step ? Math.floor(sinceSeen(node) / step) : 0
  const lastMetric = metricRows.length ? metricRows[metricRows.length - 1].ts : undefined
  const resourceWindow = useMemo(
    () => windowOf(lastMetric, shownHours, step, gone),
    [lastMetric, shownHours, step, gone],
  )

  const availability = useMemo(() => {
    const rows = data?.metrics ?? []
    if (!step || rows.length < 3) return null
    const first = rows[0].ts
    const buckets = Math.max(2, Math.round((rows[rows.length - 1].ts - first) / step) + 1)
    const [from, to] = resourceWindow
    const slicesMax = narrow ? UPTIME_SLICES_NARROW : UPTIME_SLICES
    const count = Math.max(1, Math.min(slicesMax, rows.length))
    const presentSet = new Set(rows.map((r) => Math.round((r.ts - first) / step)))
    const slices = Array.from({ length: count }, (_, s) => {
      const a = from + ((to - from) * s) / count
      const b = from + ((to - from) * (s + 1)) / count
      const midBucket = Math.round(((a + b) / 2000 - first) / step)
      const hit = presentSet.has(midBucket)
      return { up: hit ? 1 : 0, from: a, to: b }
    })
    return { up: Math.min(1, rows.length / buckets), slices }
  }, [data, step, narrow, resourceWindow])

  const shownProbes = useMemo(
    () => pingSeries.filter((s) => !hiddenProbes.includes(s.id)),
    [pingSeries, hiddenProbes],
  )
  const spread = useMemo(() => {
    const typical = shownProbes.flatMap((s) => {
      const answered = s.points.flatMap((p) => (p.latency === null ? [] : [p.latency])).sort((a, b) => a - b)
      return answered.length ? [answered[answered.length >> 1]] : []
    })
    return typical.length > 1 && Math.max(...typical) >= 6 * Math.max(1, Math.min(...typical))
  }, [shownProbes])

  const style = useCallback(
    (id: number) => PALETTE[Math.max(0, pingSeries.findIndex((p) => p.id === id)) % PALETTE.length],
    [pingSeries],
  )

  const pingRows = useMemo(() => {
    const rows = new Map<number, PingRow>()
    for (const s of pingSeries) {
      const windowSize = despikeWindow(s.points)
      const smoothed = despike(s.points.map((p) => p.latency), windowSize)
      const trend = rollingMean(smoothed, Math.max(5, Math.round(s.points.length / 30)) | 1)
      s.points.forEach((p, i) => {
        const row: PingRow = rows.get(p.ts) ?? { ts: p.ts * 1_000 }
        row[`t${s.id}`] = p.latency
        row[`s${s.id}`] = smoothed[i]
        row[`m${s.id}`] = trend[i]
        row[`l${s.id}`] = p.loss ?? 0
        row[`b${s.id}`] = p.latency === null ? null : [p.latency, Math.max(p.latency, p.max ?? p.latency)]
        row[`c${s.id}`] = smoothed[i] === null || p.latency === null
          ? null
          : [smoothed[i]!, Math.max(smoothed[i]!, p.max ?? p.latency)]
        rows.set(p.ts, row)
      })
    }
    return insertGaps([...rows.values()].sort((a, b) => a.ts - b.ts), gapSpans)
  }, [pingSeries, gapSpans])

  const lastPing = pingSeries.reduce((last, series) => {
    for (const point of series.points) last = Math.max(last, point.ts * 1_000)
    return last
  }, 0) || undefined
  const latencyWindow = useMemo(
    () => windowOf(lastPing, shownHours, step, gone),
    [lastPing, shownHours, step, gone],
  )
  const denseProbes = useMemo(() => isDense(pingRows, latencyWindow, plot), [pingRows, latencyWindow, plot])

  const staging = tab === "resources" && !failed && !!data && data.metrics.length > 0 && drawnStage !== shownKey
  const dim = !!data && (stale || painted !== shownKey || staging)

  const days = daysLeft(node)
  const showPrice = price && node.priced && node.sysConfig?.show_price !== false
  const showExpire = node.sysConfig?.show_expire !== false
  const showTf = node.sysConfig?.show_tf !== false
  const worth = showPrice ? remaining(node, days) : null
  const both = (amount: number) => {
    const c = convert(amount, node.currency, rates)
    if (!c) return money(amount, node.currency)
    const pairTexts = primary === "CNY" ? [money(c.cny, "CNY"), money(c.usd, "USD")] : [money(c.usd, "USD"), money(c.cny, "CNY")]
    return pairTexts.join(" · ")
  }
  const billedIn = node.currency.toUpperCase()
  const used = monthUsage(node)
  const pingSettings = useContext(PingConfig)
  const routeByProbeId = useMemo(() => {
    const idMap: Record<"ct" | "cu" | "cm", number> = { ct: 1, cu: 2, cm: 3 }
    return new Map(node.routes.map((r) => [idMap[r.key], r]))
  }, [node.routes])
  const pingLines = useMemo(
    () => (pingSettings.show ? buildNodeProbeLines(node, pingSettings.probes) : []),
    [pingSettings.show, node, pingSettings.probes],
  )
  const openLatencyTab = useCallback(() => {
    setTab("latency")
    area.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }, [setTab])
  const pingNow = pingLines.length ? <PingSummaryLines lines={pingLines} onClick={openLatencyTab} /> : null
  const expired = days !== null && days < 0
  // `aside` marks the bracketed conversion, which follows the price without a separator.
  const renewal: { text: string; tone?: string; aside?: boolean }[] = [
    ...(showPrice
      ? node.price > 0
        ? [
            { text: `${money(node.price, node.currency)} / ${cycle(node.billing_cycle)}` },
            ...(billedIn === "CNY" || billedIn === "USD" ? [] : [{ text: t("（≈ {v}）", { v: both(node.price) }), aside: true }]),
          ]
        : [{ text: t("免费") }]
      : []),
    ...(showExpire
      ? [!node.expires_at
          ? { text: t("长期") }
          : expired
            ? { text: `${node.expires_at} ${t("已过期 {n} 天", { n: -days })}`, tone: "text-warn" }
            : { text: t("{date} 到期", { date: node.expires_at }) }]
      : []),
  ]

  return (
    <div className="space-y-4">
      <div className="grid gap-x-10 gap-y-6 md:grid-cols-2">
        <Facts title={t("机器")}>
          <Fact label={t("系统")} value={parts(node.os, node.kernel)} />
          <Fact
            label="CPU"
            value={node.cpu_name ? `${cpuName(node.cpu_name)} × ${node.cpu_cores}` : t("{n} 核", { n: node.cpu_cores })}
          />
          <Fact label={t("内存 / 硬盘")} value={`${bytes(node.mem_total)} / ${bytes(node.disk_total)}`} />
          <Fact
            label={t("架构")}
            value={parts(node.arch, node.virt !== "none" ? node.virt : "", m ? t("{n} 进程", { n: m.procs }) : "")}
          />
          <Fact label={t("负载")} value={m ? m.load.map((n) => n.toFixed(2)).join(" · ") : null} />
          <Fact
            label={t("Swap / 连接")}
            value={
              m
                ? parts(node.swap_total > 0 ? pair(m.swap_used, node.swap_total) : "", `TCP ${m.tcp}`, `UDP ${m.udp}`)
                : null
            }
          />
          {node.diskIo && (
            <Fact
              label={t("磁盘 I/O")}
              value={`${t("读")} ${bytes(node.diskIo.read_bps, 1)}/s · ${t("写")} ${bytes(node.diskIo.write_bps, 1)}/s · Util ${pct(node.diskIo.util.toFixed(1))}`}
            />
          )}
          {node.gpuItems.length > 0 && (
            <Fact
              label="GPU"
              value={node.gpuItems.map((g) => `${g.name}${typeof g.info === "number" ? ` (${g.info}%)` : ""}`).join(" · ")}
            />
          )}
          <Fact
            label={t("网络可达")}
            value={parts(node.ipv4Ok ? t("IPv4 可达") : null, node.ipv6Ok ? t("IPv6 可达") : null)}
          />
          {node.routes.some((r) => r.go) ? (
            // A hub that reports outbound routes gets one row per direction.
            <>
              <Fact label={t("三网去程")} value={<RouteStrip routes={node.routes} side="go" className="justify-end" />} />
              {node.routes.some((r) => r.back) && (
                <Fact label={t("三网回程")} value={<RouteStrip routes={node.routes} side="back" className="justify-end" />} />
              )}
            </>
          ) : (
            <Fact
              label={t("三网线路")}
              value={node.routes.length > 0 ? <RouteStrip routes={node.routes} className="justify-end" /> : null}
            />
          )}
        </Facts>
        <div className="min-w-0 space-y-6">
          <Facts title={t("流量")}>
            {showTf && (
              <Fact
                label={t("本期流量")}
                value={[
                  node.traffic_limit > 0 ? pair(used, node.traffic_limit) : `${bytes(used)} · ${FOREVER}`,
                  node.traffic_limit > 0 ? t(TRAFFIC_MODES[node.traffic_mode] ?? "") : "",
                ].filter(Boolean).join(" · ")}
              />
            )}
            <Fact label={t("实时速率")} value={m ? `↓ ${bytes(m.net_rx, 1)}/s · ↑ ${bytes(m.net_tx, 1)}/s` : null} />
            <Fact label={t("累计流量")} value={`↓ ${bytes(node.total_rx)} · ↑ ${bytes(node.total_tx)}`} />
            <Fact label={t("延迟")} value={pingNow} />
          </Facts>
          {(showPrice || showExpire) && (
            <Facts title={showPrice ? t("费用") : t("到期")}>
              <Fact
                label={showPrice ? t("续费") : t("到期")}
                value={renewal.map((part, i) => (
                  <span key={i}>
                    {i > 0 && (part.aside ? (getLang() === "zh" || getLang() === "zh-TW" ? "" : " ") : renewal[i - 1].aside ? (getLang() === "en" ? " · " : "· ") : " · ")}
                    <span className={`whitespace-nowrap ${part.tone ?? ""}`}>{part.text}</span>
                  </span>
                ))}
              />
              <Fact
                label={t("剩余价值")}
                value={
                  worth !== null ? (
                    `${both(worth)} · ${t("剩 {n} 天", { n: days })}`
                  ) : showPrice && days !== null && days <= 0 && node.price > 0 ? (
                    <span className="text-warn">{days === 0 ? t("今天到期") : t("已过期 {n} 天", { n: -days })}</span>
                  ) : null
                }
              />
            </Facts>
          )}
          {node.unlock && <UnlockTable info={node.unlock} />}
        </div>
      </div>

      <div ref={area} id="node-charts" className="space-y-3 scroll-mt-4 border-t pt-3">
        <div
          role="tablist"
          aria-label={t("图表")}
          className="flex gap-5 border-b"
          onKeyDown={(e) => {
            const at = TABS.findIndex((x) => x.key === tab)
            const to =
              e.key === "ArrowRight" ? (at + 1) % TABS.length
              : e.key === "ArrowLeft" ? (at + TABS.length - 1) % TABS.length
              : e.key === "Home" ? 0
              : e.key === "End" ? TABS.length - 1
              : -1
            if (to < 0) return
            e.preventDefault()
            setTab(TABS[to].key)
            document.getElementById(`node-tab-${TABS[to].key}`)?.focus({ preventScroll: true })
          }}
        >
          {TABS.map((x) => (
            <button
              key={x.key}
              id={`node-tab-${x.key}`}
              type="button"
              role="tab"
              aria-selected={tab === x.key}
              aria-controls="node-tabpanel"
              tabIndex={tab === x.key ? 0 : -1}
              onClick={() => setTab(x.key)}
              className={`-mb-px inline-flex min-h-9 items-center border-b-2 px-0.5 text-sm transition-colors sm:min-h-8 ${RING} ${
                tab === x.key
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t(x.label)}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div role="group" aria-label={t("时间范围")} className="flex flex-wrap gap-1">
            {ranges.map((r) => (
              <button
                key={r.hours}
                type="button"
                aria-pressed={hours === r.hours}
                onClick={() => setPicked((all) => ({ ...all, [tab]: r.hours }))}
                className={`inline-flex min-h-8 items-center justify-center rounded-full px-2.5 text-xs whitespace-nowrap transition-colors sm:min-h-6 ${RING} ${
                  hours === r.hours
                    ? "bg-muted text-foreground ring-1 ring-border"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          {data && <span className="text-xs text-muted-foreground">{resolutionLabel(data)}</span>}
          {tab === "latency" && (
            <button
              type="button"
              role="switch"
              aria-checked={smooth}
              onClick={() => setSmooth((s) => !s)}
              data-tip={t("滤掉偶发的单点尖峰")}
              className={`inline-flex min-h-8 items-center gap-2 rounded-md px-1 text-xs text-muted-foreground hover:text-foreground sm:min-h-6 ${RING}`}
            >
              <span
                aria-hidden
                className={`relative h-4 w-7 rounded-full transition-colors ${smooth ? "bg-primary" : "bg-muted ring-1 ring-border ring-inset"}`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 size-3 rounded-full shadow-sm transition-transform ${
                    smooth ? "translate-x-3 bg-primary-foreground" : "bg-muted-foreground/70"
                  }`}
                />
              </span>
              {t("削峰")}
            </button>
          )}
          {tab === "latency" && <span ref={setZoomSlot} className="contents" />}
        </div>
      </div>

      <div
        ref={region}
        id="node-tabpanel"
        role="tabpanel"
        aria-labelledby={`node-tab-${tab}`}
        style={minHeight ? { minHeight } : undefined}
      >
        <div ref={content}>
          {!data ? (
            tab === "latency" ? (
              <div className="space-y-3" aria-busy>
                <Skeleton className={`${LATENCY_HEIGHT} w-full`} />
                <Skeleton className="mx-auto h-7 w-64" />
              </div>
            ) : (
              <ResourceSkeleton />
            )
          ) : (
            <div aria-busy={dim} className={`transition-opacity duration-300 ${dim ? "opacity-60" : ""}`}>
              {failed ? (
                <Placeholder className={LATENCY_HEIGHT} tone="error">
                  <span>{t("读取历史数据失败：")}{t(failed)}</span>
                  <button
                    type="button"
                    className={`rounded-md border px-2.5 py-1 text-xs text-foreground hover:bg-muted ${RING}`}
                    onClick={() => setAttempt((n) => n + 1)}
                  >
                    {t("重试")}
                  </button>
                </Placeholder>
              ) : tab === "latency" ? (
                pingSeries.length === 0 ? (
                  <Placeholder className={LATENCY_HEIGHT}>{t("这段时间没有延迟数据")}</Placeholder>
                ) : (
                  <div className="space-y-3">
                    <div className={`w-full text-muted-foreground ${LATENCY_HEIGHT}`}>
                      {shownProbes.length === 0 ? (
                        <Placeholder className="h-full">{t("没有选中任何探测")}</Placeholder>
                      ) : (
                        <LatencyChart
                          key={`${node.id}:${shownHours}`}
                          rows={pingRows}
                          window={latencyWindow}
                          plot={plot}
                          narrow={narrow}
                          probes={shownProbes}
                          order={probeOrder}
                          style={style}
                          spread={spread}
                          smooth={smooth}
                          hours={shownHours}
                          controls={zoomSlot}
                        />
                      )}
                    </div>

                    {(pingSeries.length > 1 ||
                      pingSeries.some((s) => s.loss > 0) ||
                      pingSeries.some((s) => routeByProbeId.has(s.id))) && (
                      <div className="flex flex-wrap items-center justify-center gap-1.5">
                        {pingSeries.map((s) => {
                          const shown = !hiddenProbes.includes(s.id)
                          const route = routeByProbeId.get(s.id)
                          return (
                            <button
                              key={s.id}
                              type="button"
                              aria-pressed={shown}
                              onClick={() =>
                                setHiddenProbes((h) => (shown ? [...h, s.id] : h.filter((id) => id !== s.id)))
                              }
                              className={`inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2 text-xs transition-opacity sm:min-h-7 ${RING} ${
                                shown ? "" : "opacity-40"
                              }`}
                            >
                              <Swatch color={style(s.id).stroke} dash={denseProbes ? undefined : style(s.id).dash} />
                              {s.name}
                              {route && <RouteBadge route={route} compact />}
                              {s.loss > 0 && (
                                <span className="tnum opacity-60">
                                  {t("丢")} {pct(s.loss < 1 ? "<1" : Math.round(s.loss))}
                                </span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              ) : data.metrics.length === 0 ? (
                <Placeholder className={LATENCY_HEIGHT}>{t("这段时间没有历史数据")}</Placeholder>
              ) : (
                <ResourceCharts
                  rows={chartRows}
                  window={resourceWindow}
                  plot={plot}
                  widePlot={widePlot}
                  narrow={narrow}
                  solo={solo}
                  axes={axes}
                  peak={peak}
                  has={has}
                  availability={availability}
                  hours={shownHours}
                  memTotal={node.mem_total}
                  swapTotal={node.swap_total}
                  diskTotal={node.disk_total}
                  stage={shownKey}
                  onDrawn={setDrawnStage}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const TRAFFIC_MODES: Record<string, string> = { sum: tk("双向"), up: tk("仅上行"), down: tk("仅下行"), max: tk("上下行取大") }
