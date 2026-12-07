import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { RouteBadge, RouteStrip } from "@/components/RouteBadge"
import { SPEED_GAP, type Node } from "@/lib/api"
import { getCfsmCarriers, isProbeHiddenValue } from "@/lib/cfsmAdapter"
import { t } from "@/lib/i18n"
import { blockTier, MID_MS, SLOW_MS } from "@/lib/latency"
import { carrierName, routeText, type RouteEntry } from "@/lib/routeType"
import { cn } from "@/lib/utils"

export type PingStyle = "blocks" | "chart" | "compact"
export type EmptyPingMode = "compact" | "info" | "placeholder"
/** `rows`: one carrier per line (1 × 4). `grid`: two carriers per line (2 × 2). */
export type PingLayout = "rows" | "grid"
export type PingSettings = {
  show: boolean
  probes: string
  layout: PingLayout
  hours?: number
  style: PingStyle
  /** Resolved mode: the setting's `auto` is decided upstream from whether any node has latency. */
  emptyMode: EmptyPingMode
  /** Lines the empty fill is sized to: the most any card draws (`maxProbeLines`). */
  ghostLines?: number
}
export const PingConfig = createContext<PingSettings>({
  show: true,
  probes: "",
  layout: "rows",
  hours: 2,
  style: "blocks",
  emptyMode: "compact",
})

type ChartModule = typeof import("./CardPingChart")
type CompactModule = typeof import("./CardPingCompact")
type TrafficModule = typeof import("./CardPingTraffic")
let chartModule: ChartModule | null = null
let compactModule: CompactModule | null = null
let trafficModule: TrafficModule | null = null
let chartPromise: Promise<ChartModule> | null = null
let compactPromise: Promise<CompactModule> | null = null
let trafficPromise: Promise<TrafficModule> | null = null
const loadChart = () => chartPromise ??= import("./CardPingChart").then((module) => (chartModule = module))
const loadCompact = () => compactPromise ??= import("./CardPingCompact").then((module) => (compactModule = module))
const loadTraffic = () => trafficPromise ??= import("./CardPingTraffic").then((module) => (trafficModule = module))

function useAsyncModule<T>(load: () => Promise<T>, current: T | null): T | null {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (current) return
    let live = true
    void load().then(() => {
      if (live) setTick((n) => n + 1)
    }, () => {})
    return () => { live = false }
  }, [load, current])
  return current
}

/** Optional eager load for server rendering and tests; normal clients load on selection. */
export async function preloadPingVariant(style: PingStyle, emptyMode?: EmptyPingMode) {
  const loads: Promise<unknown>[] = []
  if (style === "chart") loads.push(loadChart())
  if (style === "compact") loads.push(loadCompact())
  if (emptyMode === "info") loads.push(loadTraffic())
  await Promise.all(loads)
}

export type ProbeSeriesPoint = { ts: number; value: number | null }

export type ProbeLine = {
  id: number
  key: string
  name: string
  route?: RouteEntry
  /** Latest round trip in ms, null for a timeout, undefined when no samples exist. */
  latest: number | null | undefined
  /** Latest packet loss percentage, null for timeout, undefined if unavailable. */
  loss: number | null | undefined
  slots: (number | null | undefined)[]
  slotTimes: (number | undefined)[]
  /** Real chronological samples (from backend 2h window or live WS accumulation), excluding hidden probes. */
  series: ProbeSeriesPoint[]
  typical: number | null
}

const median = (xs: number[]) => {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2
}

const toMetricNumber = (v: unknown): number | null | undefined => {
  if (v === null) return null
  if (isProbeHiddenValue(v as number | string | null | false | undefined)) return undefined
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, n) : undefined
}

/** `false` (or `'false'` / `''`): the probe is not configured. Unlike `isProbeHiddenValue`, a missing value is not. */
const isProbeOff = (v: unknown) => v === false || v === "false" || v === ""

/**
 * Whether the admin has turned this probe off for the node (its target cleared, or
 * set to 0), so it leaves the card on the next report rather than once its last old
 * point has left the 2-hour window. Like the hub's own dashboard
 * (`isDisabledByLatestLoss` in its `useServerCardData.js`) it reads the live values
 * first and, when the REST snapshot has dropped them, the window's last point. It
 * asks more than the hub, though: ping and loss must both read `false` (a loss of 0
 * is a valid 0 %, a ping of `null` a timeout). The hub can go by the loss alone
 * because it puts such probes back to fill its panel; this theme does not, and an
 * agent that reports ping without loss would lose its rows.
 */
function isProbeDisabled(node: Node, c: ReturnType<typeof getCfsmCarriers>[number]) {
  const offOrAbsent = (v: unknown) => v === undefined || isProbeOff(v)
  const server = node.cfsmServer
  const livePing = server[c.pingField] as unknown
  const liveLoss = server[c.lossField] as unknown
  if (livePing !== undefined || liveLoss !== undefined) return offOrAbsent(livePing) && offOrAbsent(liveLoss)
  if (c.windowKey === undefined) return false
  const lastOf = (w: unknown) => (Array.isArray(w) && w.length ? w[w.length - 1]?.[c.windowKey!] : undefined)
  const lastPing = lastOf(node.cfsmPing)
  const lastLoss = lastOf(node.cfsmLoss)
  return (lastPing !== undefined || lastLoss !== undefined) && offOrAbsent(lastPing) && offOrAbsent(lastLoss)
}

/**
 * The carriers a node actually reports (live ping/loss or a visible window point),
 * in backend order, less those the admin has turned off.
 */
function probeCandidates(node: Node) {
  const allowWindowBlocks = node.sysConfig?.show_three_net_details !== false
  const server = node.cfsmServer
  const pingWindow = allowWindowBlocks && Array.isArray(node.cfsmPing) ? node.cfsmPing : []
  return getCfsmCarriers(node.siteConfig).filter((c) => {
    if (isProbeDisabled(node, c)) return false
    const livePing = server[c.pingField] as number | null | false | undefined
    const liveLoss = server[c.lossField] as number | null | false | undefined
    const winHas =
      allowWindowBlocks &&
      c.windowKey !== undefined &&
      pingWindow.some((pt) => !isProbeHiddenValue(pt[c.windowKey!]))
    return !isProbeHiddenValue(livePing) || !isProbeHiddenValue(liveLoss) || winHas
  })
}


/**
 * A probe filter written with the admin panel's seeded name (`电信`) still finds
 * that carrier once the UI shows it as `CT`.
 */
const seededMatch = (key: string, name: string, term: string) =>
  (key === "ct" || key === "cu" || key === "cm") && carrierName(key, term) === name

/**
 * The carriers a card draws, in order: the ones `wanted` names (a comma list of
 * names or keys), the first three when it names none of them, else up to four.
 */
function selectProbes(node: Node, wanted: string) {
  const candidates = probeCandidates(node)
  if (!candidates.length) return candidates

  const names = wanted
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)

  let selected = candidates
  if (names.length > 0) {
    const matched = names.flatMap((n) =>
      candidates.filter((c) => c.name === n || c.name.includes(n) || c.key.toUpperCase() === n.toUpperCase() || seededMatch(c.key, c.name, n)).slice(0, 1)
    )
    selected = matched.length ? [...new Set(matched)] : candidates.slice(0, 3)
  } else {
    selected = candidates.slice(0, 4)
  }
  return selected
}

/**
 * The most latency lines any of `nodes` draws: what a card without latency sizes
 * its fill to, so it lines up with the cards that have some.
 */
export function maxProbeLines(nodes: readonly Node[], wanted: string): number {
  let most = 0
  for (const n of nodes) most = Math.max(most, selectProbes(n, wanted).length)
  return most
}

export function buildNodeProbeLines(node: Node, wanted: string): ProbeLine[] {
  const allowWindowBlocks = node.sysConfig?.show_three_net_details !== false
  const server = node.cfsmServer
  const rawPingWindow = Array.isArray(node.cfsmPing) ? node.cfsmPing : []
  const pingWindow = allowWindowBlocks ? rawPingWindow : []
  const lossWindow = allowWindowBlocks && Array.isArray(node.cfsmLoss) ? node.cfsmLoss : []

  const selected = selectProbes(node, wanted)
  if (!selected.length) return []

  const routeByKey = new Map(node.routes.map((r) => [r.key, r]))

  return selected.map((c) => {
    const livePing = server[c.pingField] as number | null | false | undefined
    const liveLoss = server[c.lossField] as number | null | false | undefined

    let slots: (number | null | undefined)[] = []
    let slotTimes: (number | undefined)[] = []

    if (allowWindowBlocks && c.windowKey && pingWindow.length > 0) {
      const slice = pingWindow.slice(-20)
      const pad = Math.max(0, 20 - slice.length)
      slots = [
        ...Array<undefined>(pad).fill(undefined),
        ...slice.map((pt) => toMetricNumber(pt[c.windowKey!])),
      ]
      slotTimes = [
        ...Array<undefined>(pad).fill(undefined),
        ...slice.map((pt) => (Number.isFinite(pt.ts) ? Number(pt.ts) : undefined)),
      ]
    }

    const series: ProbeSeriesPoint[] = []
    if (c.windowKey && rawPingWindow.length > 0) {
      for (const pt of rawPingWindow) {
        const val = toMetricNumber(pt[c.windowKey])
        if (val === undefined) continue
        const rawTs = Number(pt.ts)
        if (!Number.isFinite(rawTs) || rawTs <= 0) continue
        series.push({ ts: rawTs < 1e12 ? rawTs * 1000 : rawTs, value: val })
      }
      series.sort((a, b) => a.ts - b.ts)
    }

    // Determine latest reading (prefer explicit livePing when not false/undefined, else last window point)
    let latest: number | null | undefined = toMetricNumber(livePing)
    if (latest === undefined && allowWindowBlocks && c.windowKey && pingWindow.length > 0) {
      latest = toMetricNumber(pingWindow[pingWindow.length - 1]?.[c.windowKey])
    }

    let loss: number | null | undefined = toMetricNumber(liveLoss)
    if (loss === undefined && allowWindowBlocks && c.windowKey && lossWindow.length > 0) {
      const vals = lossWindow
        .map((pt) => toMetricNumber(pt[c.windowKey!]))
        .filter((v): v is number => typeof v === "number")
      if (vals.length > 0) {
        loss = vals[vals.length - 1]
      }
    }

    const answered = slots.filter((v): v is number => typeof v === "number" && Number.isFinite(v))

    return {
      id: c.id,
      key: c.key,
      name: c.name,
      route: c.key === 'ct' || c.key === 'cu' || c.key === 'cm' ? routeByKey.get(c.key) : undefined,
      latest,
      loss,
      slots,
      slotTimes,
      series,
      typical: median(answered),
    }
  })
}

export function usePingRanks(
  nodes: Node[],
  active: boolean,
  settings: PingSettings
): ReadonlyMap<string, number | null> {
  const { show, probes } = settings
  return useMemo(() => {
    const map = new Map<string, number | null>()
    if (!active || !show) return map
    for (const n of nodes) {
      const lines = buildNodeProbeLines(n, probes)
      if (!lines.length) continue
      const answered = lines.map((l) => l.latest).filter((v): v is number => typeof v === "number")
      const timeouts = lines.filter((l) => l.latest === null).length
      if (answered.length) {
        const mean = answered.reduce((sum, v) => sum + v, 0) / answered.length
        map.set(n.id, timeouts * 10_000 + mean)
      } else if (timeouts > 0) {
        map.set(n.id, Infinity)
      }
    }
    return map
  }, [nodes, active, show, probes])
}

const TONES = {
  ok: ["bg-online/60", "bg-online/85", "bg-online"],
  warn: ["bg-warn/60", "bg-warn/85", "bg-warn"],
  hot: ["bg-hot/65", "bg-hot/85", "bg-hot"],
  timeout: ["bg-hot", "bg-hot", "bg-hot"],
  none: ["bg-foreground/10", "bg-foreground/10", "bg-foreground/10"],
} as const

function shade(v: number | null | undefined, typical: number | null): string {
  const { tone, depth } = blockTier(v, typical)
  return TONES[tone][depth]
}

export function latencyTone(v: number | null | undefined): string {
  if (v === undefined) return "text-muted-foreground"
  if (v === null || v >= SLOW_MS) return "text-hot"
  if (v >= MID_MS) return "text-warn"
  return "[color:color-mix(in_srgb,var(--online)_80%,var(--foreground))]"
}

export function lossTone(loss: number): string {
  if (loss >= 10) return "text-hot"
  if (loss >= 3) return "text-warn"
  return "text-muted-foreground"
}

export const ms = (v: number | null | undefined, tight = false) =>
  v === undefined ? "—" : v === null ? t("超时") : `${Math.round(v)}${tight ? "" : " "}ms`

export function hhmm(tsMs: number | undefined, withSeconds = false): string {
  if (!tsMs) return t("近期")
  const normalized = tsMs < 1e12 ? tsMs * 1000 : tsMs
  const d = new Date(normalized)
  const base = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  return withSeconds ? `${base}:${String(d.getSeconds()).padStart(2, "0")}` : base
}

const TRAFFIC_W = 100
const TRAFFIC_H = 40
const TRAFFIC_PAD = 3

type TrafficPoint = { at: number; rx: number; tx: number }

export function trafficPaths(history: TrafficPoint[], pick: (p: TrafficPoint) => number, top: number) {
  if (history.length < 2) return { lines: [] as string[], areas: [] as string[] }
  const t0 = history[0].at
  const span = Math.max(1, history[history.length - 1].at - t0)
  const x = (at: number) => ((at - t0) / span) * TRAFFIC_W
  const y = (v: number) => TRAFFIC_H - TRAFFIC_PAD - (Math.max(0, v) / top) * (TRAFFIC_H - TRAFFIC_PAD * 2)
  const runs: TrafficPoint[][] = []
  for (const p of history) {
    const run = runs[runs.length - 1]
    if (run && p.at - run[run.length - 1].at <= SPEED_GAP) run.push(p)
    else runs.push([p])
  }
  const lines: string[] = []
  const areas: string[] = []
  for (const run of runs) {
    const pts = run.map((p) => `${x(p.at).toFixed(2)},${y(pick(p)).toFixed(2)}`)
    // A lone sample still gets a short tick so it is visible.
    const d = run.length === 1 ? `M${pts[0]} h0.6` : `M${pts.join(" L")}`
    lines.push(d)
    if (run.length > 1) areas.push(`${d} L${x(run[run.length - 1].at).toFixed(2)},${TRAFFIC_H} L${x(run[0].at).toFixed(2)},${TRAFFIC_H} Z`)
  }
  return { lines, areas }
}

export const ROW_H = 18

/**
 * Height (px) of a card's latency block for `lines` carriers in the given style
 * and layout, mirroring the classes of ProbeRow / ProbeCell / CompactPingGrid /
 * SparkPingChart. The no-latency fill takes this height so a row of mixed cards
 * lines up instead of leaving a gap under the shorter ones.
 */
export function pingBlockHeight(style: PingStyle, layout: PingLayout, lines: number): number {
  const n = Math.max(1, lines)
  const rows = layout === "grid" && n > 1 ? Math.ceil(n / 2) : n
  if (style === "chart") return rows * ROW_H + (rows - 1) * 4 + 6 + 52 + 4 + 15
  if (style === "blocks" && layout === "grid" && n > 1) return rows * (ROW_H + 4 + 8) + (rows - 1) * 8
  return rows * ROW_H + (rows - 1) * 6
}

/** A dim label bar standing in for a carrier name. */
const GhostLabel = () => <span className="h-2 w-8 shrink-0 rounded-sm bg-foreground/10" />
const GhostValue = () => <span className="tnum shrink-0 text-muted-foreground/60">—</span>
const GhostBlocks = ({ className }: { className: string }) => (
  <span className={cn("-mr-px flex min-w-0", className)}>
    {Array.from({ length: 20 }, (_, i) => (
      <span key={i} className="h-full min-w-0 flex-1 pr-px">
        <span className="block h-full w-full rounded-[1px] bg-foreground/[0.07]" />
      </span>
    ))}
  </span>
)

/**
 * Placeholder for a card with no latency probes: an empty outline of the latency
 * block in the current style and layout, so it lines up with its neighbours.
 */
function PingSkeleton({ lines, style, layout, routes }: { lines: number; style: PingStyle; layout: PingLayout; routes?: ReactNode }) {
  const grid = layout === "grid" && lines > 1
  const rows = Array.from({ length: lines }, (_, i) => i)
  const leaderRow = (i: number) => (
    <div key={i} className="flex min-h-[1.125rem] min-w-0 items-center gap-1.5">
      {style === "chart" && <span className="size-1.5 shrink-0 rounded-full bg-foreground/15" />}
      <GhostLabel />
      <span className="min-w-0 flex-1 border-b border-dotted border-border/55" />
      <GhostValue />
    </div>
  )
  let body
  if (style === "blocks") {
    body = grid ? (
      <div className={cn(GRID_CLS, "gap-y-2")}>
        {rows.map((i) => (
          <div key={i} className="min-w-0 space-y-1">
            <div className="flex min-h-[1.125rem] items-center justify-between gap-1.5">
              <GhostLabel />
              <GhostValue />
            </div>
            <GhostBlocks className="h-2" />
          </div>
        ))}
      </div>
    ) : (
      <div className="space-y-1.5">
        {rows.map((i) => (
          <div key={i} className="grid min-h-[1.125rem] grid-cols-[4.25rem_minmax(0,1fr)_5.25rem] items-center gap-2">
            <GhostLabel />
            <GhostBlocks className="h-2.5" />
            <span className="text-right"><GhostValue /></span>
          </div>
        ))}
      </div>
    )
  } else {
    body = (
      <>
        <div className={grid ? cn(GRID_CLS, style === "chart" ? "gap-y-1" : "gap-y-1.5") : style === "chart" ? "space-y-1" : "space-y-1.5"}>
          {rows.map(leaderRow)}
        </div>
        {style === "chart" && (
          <div className="mt-1.5">
            <div className="flex h-13 flex-col justify-between py-1.5">
              <div className="border-t border-dashed border-border" />
              <div className="border-t border-dashed border-border" />
            </div>
            <div className="mt-1 h-[15px]" />
          </div>
        )}
      </>
    )
  }
  return (
    <div className="relative pt-1 text-xs select-none">
      <div aria-hidden className="opacity-70">{body}</div>
      {/* The route badges sit here too, under the notice, so they add no height above the outline. */}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
        <span className="rounded-full border bg-card px-2.5 py-0.5 text-[11px] text-muted-foreground shadow-xs">
          {t("未配置三网监测")}
        </span>
        {routes && <div className="flex max-w-full justify-center rounded-md bg-card/90 px-1 py-0.5">{routes}</div>}
      </div>
    </div>
  )
}

function ChartVariant(props: { lines: ProbeLine[]; hours: number; realtimeOnly: boolean; grid: boolean }) {
  const loaded = useAsyncModule(loadChart, chartModule)
  const Chart = loaded?.SparkPingChart
  const height = pingBlockHeight("chart", props.grid ? "grid" : "rows", props.lines.length)
  return (
    <div className="min-w-0" style={{ minHeight: height }} aria-hidden={Chart ? undefined : true}>
      {Chart && <Chart {...props} />}
    </div>
  )
}

function CompactVariant(props: { lines: ProbeLine[]; hours: number; grid: boolean }) {
  const loaded = useAsyncModule(loadCompact, compactModule)
  const Compact = loaded?.CompactPingGrid
  const height = pingBlockHeight("compact", props.grid ? "grid" : "rows", props.lines.length)
  return (
    <div className="min-w-0" style={{ minHeight: height }} aria-hidden={Compact ? undefined : true}>
      {Compact && <Compact {...props} />}
    </div>
  )
}

function TrafficVariant({ node, height }: { node: Node; height: number }) {
  const loaded = useAsyncModule(loadTraffic, trafficModule)
  const Traffic = loaded?.TrafficFill
  return (
    <div className="min-w-0" style={{ minHeight: height }} aria-hidden={Traffic ? undefined : true}>
      {Traffic && <Traffic node={node} height={height} />}
    </div>
  )
}

/** What a card with no latency lines shows in their place, under any route badges. */
function EmptyPingSlot({ node, mode, ghostLines, style, layout }: {
  node: Node
  mode: EmptyPingMode
  ghostLines: number
  style: PingStyle
  layout: PingLayout
}) {
  const routes = node.routes.length > 0 ? <RouteStrip routes={node.routes} compact /> : null
  // The strip above the traffic fill comes out of the fill's height, so the card
  // still ends level with neighbours whose routes sit inside their latency rows.
  const stripRef = useRef<HTMLDivElement>(null)
  const [stripH, setStripH] = useState(0)
  useLayoutEffect(() => {
    const el = stripRef.current
    setStripH(el ? el.offsetHeight + 4 : 0) // + mb-1
  }, [node.routes, mode])
  if (mode === "compact") {
    return routes && <div className="mt-3 border-t pt-2.5">{routes}</div>
  }
  return (
    // Same top padding as the latency block (pt-2 here, pt-1 inside), so both start level.
    <div className="mt-3 flex flex-1 flex-col border-t pt-2">
      {mode === "info" ? (
        <>
          {routes && <div ref={stripRef} className="mb-1 pt-0.5">{routes}</div>}
          <TrafficVariant node={node} height={Math.max(ROW_H * 2, pingBlockHeight(style, layout, ghostLines) - stripH)} />
        </>
      ) : (
        <PingSkeleton lines={ghostLines} style={style} layout={layout} routes={routes} />
      )}
    </div>
  )
}

export function alignProbeLineForBlocks(line: ProbeLine, lastSeenSec: number): ProbeLine {
  if (line.slots.length > 0) return line
  if (line.series.length > 0) {
    const slice = line.series.slice(-20)
    const pad = Math.max(0, 20 - slice.length)
    const slots: (number | null | undefined)[] = [
      ...Array<undefined>(pad).fill(undefined),
      ...slice.map((pt) => pt.value),
    ]
    const slotTimes: (number | undefined)[] = [
      ...Array<undefined>(pad).fill(undefined),
      ...slice.map((pt) => pt.ts),
    ]
    const answered = slice.map((pt) => pt.value).filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    return {
      ...line,
      slots,
      slotTimes,
      typical: median(answered),
    }
  }
  return {
    ...line,
    slots: [...Array<undefined>(19).fill(undefined), line.latest],
    slotTimes: [...Array<undefined>(19).fill(undefined), lastSeenSec > 0 ? lastSeenSec * 1000 : undefined],
    typical: typeof line.latest === "number" && Number.isFinite(line.latest) ? line.latest : null,
  }
}

/** Latest reading plus a loss marker (`丢` for a loss timeout, `n%` from 1 %). */
export function LatestValue({ line, value = line.latest, showLoss = true, tight = false }: {
  line: ProbeLine
  value?: number | null
  showLoss?: boolean
  /** `12ms` rather than `12 ms`, for the half-width cells of the 2 × 2 grid. */
  tight?: boolean
}) {
  const lossNum = typeof line.loss === "number" ? line.loss : 0
  return (
    <>
      {ms(value, tight)}
      {showLoss &&
        (line.loss === null ? (
          <span className={cn("text-[10px] text-hot", tight ? "ml-0.5" : "ml-1")}>{t("丢")}</span>
        ) : lossNum >= 1 ? (
          <span className={cn("text-[10px]", tight ? "ml-0.5" : "ml-1", lossTone(lossNum))}>{Math.round(lossNum)}%</span>
        ) : null)}
    </>
  )
}

/**
 * Carrier name with its route badge. In a single column the name keeps a fixed
 * width and the badge sits beside it. In the 2 × 2 grid (inside `GRID_LABEL_CLS`)
 * the badge is shown whole or not at all: when the value and loss leave too little
 * room it wraps onto the clipped second line, and the route stays in the tooltip.
 * A badge with differing outbound and return legs that would not fit whole, in
 * either layout, is drawn shorter instead (see `LEG_FORMS` and `useLegsFit`), so it
 * does not end in "…" or drop out while a shorter form fits.
 */
export function ProbeLabel({ line, grid, rowsNameMax = "max-w-[4.5rem]", color }: {
  line: ProbeLine
  grid: boolean
  rowsNameMax?: string
  /** Tints the name, standing in for the chart's colour dot where space is short. */
  color?: string
}) {
  const route = line.route
  const twoLegs = !!route?.go && !!route.back && route.go !== route.back
  const [nameRef, badgeRef, form] = useLegsFit(twoLegs ? `${route.go}|${route.back}` : "")
  return (
    <>
      <span
        ref={nameRef}
        className={cn("truncate", route && (grid ? "min-w-[1.5rem]" : cn("shrink-0", rowsNameMax)))}
        style={color ? { color } : undefined}
      >
        {line.name}
      </span>
      {route && (
        <RouteBadge
          ref={badgeRef}
          route={route}
          form={form}
          compact
          short={grid}
          shortLegs
          className={grid ? "shrink-0" : undefined}
        />
      )}
    </>
  )
}

/**
 * A two-leg badge's forms, longest first: "去X 回Y", "X/Y", the return leg behind a
 * dot that says the outbound differs, then the return leg alone (as before outbound
 * routes), so the dot never costs a cell the badge it showed before.
 */
const LEG_FORMS = [undefined, "bare", "back", "plain"] as const

/**
 * Which form a two-leg badge (`legs` names its legs; '' for any other badge) can
 * be drawn in: the first that fits. Each form's natural width is taken when it is
 * drawn (its text's full width even while truncated, or its width on the clipped
 * second line of a 2 × 2 cell) and kept, so a form not yet measured is drawn once
 * to learn it. The room is what the label has, less the name and its gap: the
 * label's own width when it is a grid track (the single-column row), else the
 * row's width less its non-growing siblings (the value) and the gaps. Rechecked on
 * every render, as the value's width changes with each sample, and on resize.
 * Should even the last form not fit, a 2 × 2 cell drops it whole as before.
 */
function useLegsFit(legs: string) {
  const nameRef = useRef<HTMLSpanElement>(null)
  const badgeRef = useRef<HTMLSpanElement>(null)
  const widths = useRef<{ legs: string; of: (number | undefined)[] }>({ legs: "", of: [] })
  const [level, setLevel] = useState(0)
  const [, setTick] = useState(0)
  useLayoutEffect(() => {
    const name = nameRef.current
    const label = name?.parentElement
    const row = label?.parentElement
    if (!legs || !name || !label || !row) {
      if (level) setLevel(0)
      return
    }
    if (widths.current.legs !== legs) {
      widths.current = { legs, of: [] }
      if (level) {
        setLevel(0)
        return
      }
    }
    const badge = badgeRef.current
    if (badge) {
      const text = badge.lastElementChild as HTMLElement | null
      widths.current.of[level] = badge.offsetWidth + (text ? text.scrollWidth - text.clientWidth : 0)
    }
    const gap = (el: Element) => parseFloat(getComputedStyle(el).columnGap) || 0
    let room = label.clientWidth
    if (!getComputedStyle(row).display.includes("grid")) {
      room = row.clientWidth - gap(row) * (row.children.length - 1)
      for (const el of row.children) {
        if (el !== label && !(parseFloat(getComputedStyle(el).flexGrow) > 0)) room -= (el as HTMLElement).offsetWidth
      }
    }
    // A name that may shrink (the 2 × 2 cell) is counted at its full width.
    room -= (getComputedStyle(name).flexShrink === "0" ? name.offsetWidth : name.scrollWidth) + gap(label)
    // A pixel spare: widths are whole pixels while layout is not, and a form judged to fit
    // by a hair would wrap out of a 2 × 2 cell (or truncate) where a shorter one fits.
    const fits = widths.current.of.map((w) => w !== undefined && w <= room - 1)
    let want = LEG_FORMS.length - 1
    for (let i = 0; i < LEG_FORMS.length; i++) {
      if (widths.current.of[i] === undefined || fits[i]) {
        want = i
        break
      }
    }
    if (want !== level) setLevel(want)
  })
  useLayoutEffect(() => {
    const row = nameRef.current?.parentElement?.parentElement
    if (!legs || !row || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => setTick((n) => n + 1))
    ro.observe(row)
    return () => ro.disconnect()
  }, [legs])
  return [nameRef, badgeRef, LEG_FORMS[level]] as const
}

/** The colour key of the latency blocks, for tooltips. */
export const toneLegend = () =>
  t("绿 <{mid} ms · 黄 {mid}–{slow} ms · 红 ≥{slow} ms / 超时", { mid: MID_MS, slow: SLOW_MS })

function probeSummary(line: ProbeLine, hours: number, realtimeOnly: boolean) {
  const lossNum = typeof line.loss === "number" ? line.loss : 0
  const lossSuffix =
    line.loss === null ? ` · ${t("丢包 超时")}` : lossNum > 0 ? ` · ${t("丢包 {n} %", { n: lossNum.toFixed(1) })}` : ""
  const windowLabel = realtimeOnly
    ? t("实时采样窗口（后台开启三网详情可看近 {n} 小时历史）", { n: hours })
    : t("近 {n} 小时窗口", { n: hours })
  return `${windowLabel} · ${t("常态 {v}", { v: line.typical === null ? "—" : ms(line.typical) })}${lossSuffix}\n${toneLegend()}`
}

function ProbeBlocks({ line, realtimeOnly, className }: { line: ProbeLine; realtimeOnly: boolean; className?: string }) {
  const clockKey = `${realtimeOnly ? "seconds" : "minutes"}:${line.slotTimes.join(",")}`
  const [clock, setClock] = useState<{ key: string; labels: string[] } | null>(null)
  useEffect(() => {
    setClock({ key: clockKey, labels: line.slotTimes.map((ts) => hhmm(ts, realtimeOnly)) })
  }, [clockKey])
  const labels = clock?.key === clockKey ? clock.labels : null
  return (
    <span
      className={cn("-mr-px flex min-w-0", className)}
      role="img"
      aria-label={t("{name} 延迟色块，绿顺畅、黄偏高、红较慢或超时", { name: line.name })}
    >
      {line.slots.map((v, i) => (
        <span
          key={i}
          className="h-full min-w-0 flex-1 pr-px"
          data-tip={`${v === undefined ? t("未采样") : labels?.[i] ?? t("近期")} · ${v === undefined ? t("无数据") : ms(v)}`}
        >
          <span className={cn("block h-full w-full rounded-[1px]", shade(v, line.typical))} />
        </span>
      ))}
    </span>
  )
}

function ProbeRow({
  line,
  hours,
  realtimeOnly = false,
  wideLabel = false,
}: {
  line: ProbeLine
  hours: number
  realtimeOnly?: boolean
  wideLabel?: boolean
}) {
  const summary = probeSummary(line, hours, realtimeOnly)

  return (
    <div
      className={cn(
        "grid min-h-[1.125rem] items-center gap-2 text-xs",
        wideLabel ? "grid-cols-[minmax(0,7.5rem)_minmax(4rem,1fr)_4.75rem]" : "grid-cols-[4.25rem_minmax(0,1fr)_5.25rem]",
      )}
    >
      <span
        className="flex min-w-0 items-center gap-1 text-muted-foreground transition-colors group-hover/ping:text-foreground"
        data-tip={`${line.name}${line.route ? ` (${routeText(line.route)})` : ""} · ${summary}`}
      >
        <ProbeLabel line={line} grid={false} rowsNameMax="max-w-[3.25rem]" />
      </span>
      <ProbeBlocks line={line} realtimeOnly={realtimeOnly} className="h-2.5" />
      <span data-live={`ping-${line.key}`} className={cn("tnum text-right whitespace-nowrap", latencyTone(line.latest))} data-tip={summary}>
        <LatestValue line={line} />
      </span>
    </div>
  )
}

/** One carrier in the 2 × 2 grid: name and value on a line, the 20 blocks under them. */
function ProbeCell({ line, hours, realtimeOnly = false }: { line: ProbeLine; hours: number; realtimeOnly?: boolean }) {
  const summary = probeSummary(line, hours, realtimeOnly)
  return (
    <div className="min-w-0 space-y-1 text-xs">
      <div className="flex min-h-[1.125rem] min-w-0 items-center gap-1">
        <span
          className={cn(GRID_LABEL_CLS, "text-muted-foreground transition-colors group-hover/ping:text-foreground")}
          data-tip={`${line.name}${line.route ? ` (${routeText(line.route)})` : ""} · ${summary}`}
        >
          <ProbeLabel line={line} grid />
        </span>
        <span data-live={`ping-${line.key}`} className={cn("tnum ml-auto shrink-0 whitespace-nowrap", latencyTone(line.latest))} data-tip={summary}>
          <LatestValue line={line} tight />
        </span>
      </div>
      <ProbeBlocks line={line} realtimeOnly={realtimeOnly} className="h-2" />
    </div>
  )
}

export const GRID_CLS = "grid grid-cols-2 gap-x-4"
/**
 * Name + badge in a 2 × 2 cell: one 16 px line, wrapping hidden below it, so a
 * badge that does not fit beside the name drops out whole instead of truncating.
 */
export const GRID_LABEL_CLS = "flex h-4 min-w-0 flex-wrap content-start items-center gap-x-1 overflow-hidden"

export type OpenNode = (id: string, tab?: "resources" | "latency") => void

/**
 * Node card latency block: strictly computed synchronously from /api/servers 20-point
 * sliding window & latest ping/loss fields. Never polls history API from cards.
 * Also displays configured `route_ct/cu/cm` route badges inline or as a compact strip.
 */
export const CardPing = memo(function CardPing({ node, onOpen }: { node: Node; onOpen?: OpenNode }) {
  const { show, probes, layout, hours = 2, style, emptyMode, ghostLines = 3 } = useContext(PingConfig)
  if (!show) {
    if (!node.routes.length) return null
    return (
      <div className="mt-3 border-t pt-2.5">
        <RouteStrip routes={node.routes} compact />
      </div>
    )
  }
  const lines = buildNodeProbeLines(node, probes)
  if (!lines.length) {
    return <EmptyPingSlot node={node} mode={emptyMode} ghostLines={ghostLines} style={style} layout={layout} />
  }
  const clickable = !!onOpen
  const realtimeOnly = node.sysConfig?.show_three_net_details === false
  // A single carrier has nothing to pair with, so it keeps the full-width row.
  const grid = layout === "grid" && lines.length > 1
  const hasInlineRoutes = lines.some((l) => Boolean(l.route))
  const shownKeys = new Set(lines.map((l) => l.key))
  const extraRoutes = node.routes.filter((r) => !shownKeys.has(r.key))

  return (
    <div className="mt-3 border-t pt-2">
      <div
        role={clickable ? "button" : undefined}
        tabIndex={clickable ? 0 : undefined}
        aria-label={clickable ? t("查看网络延迟图表") : undefined}
        onClick={clickable ? (e) => { e.stopPropagation(); onOpen(node.id, "latency") } : undefined}
        onKeyDown={clickable ? (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            e.stopPropagation()
            onOpen(node.id, "latency")
          }
        } : undefined}
        className={cn(
          "space-y-1.5 rounded-md pt-1",
          clickable && "group/ping -mx-1.5 -mb-1 cursor-pointer px-1.5 pb-1 transition-colors outline-none hover:bg-secondary/50 focus-visible:ring-[3px] focus-visible:ring-ring/50",
        )}
      >
        {style === "chart" ? (
          <ChartVariant lines={lines} hours={hours} realtimeOnly={realtimeOnly} grid={grid} />
        ) : style === "compact" ? (
          <CompactVariant lines={lines} hours={hours} grid={grid} />
        ) : grid ? (
          <div className={cn(GRID_CLS, "gap-y-2")}>
            {lines.map((l) => (
              <ProbeCell
                key={l.key}
                line={alignProbeLineForBlocks(l, node.last_seen)}
                hours={hours}
                realtimeOnly={realtimeOnly}
              />
            ))}
          </div>
        ) : (
          lines.map((l) => (
            <ProbeRow
              key={l.key}
              line={alignProbeLineForBlocks(l, node.last_seen)}
              hours={hours}
              realtimeOnly={realtimeOnly}
              wideLabel={hasInlineRoutes}
            />
          ))
        )}
        {extraRoutes.length > 0 && <RouteStrip routes={extraRoutes} compact className="pt-1" />}
      </div>
    </div>
  )
})

export const PingCell = memo(function PingCell({ node, onOpen }: { node: Node; onOpen?: OpenNode }) {
  const { show, probes } = useContext(PingConfig)
  const lines = show ? buildNodeProbeLines(node, probes) : []
  const clickable = !!onOpen && lines.length > 0
  const cellTip = lines.length
    ? `${lines
        .map((l) => {
          const lossStr =
            l.loss === null ? ` · ${t("丢包 超时")}` : typeof l.loss === "number" && l.loss >= 1 ? ` · ${t("丢包 {n} %", { n: l.loss.toFixed(1) })}` : ""
          const routeStr = l.route ? ` (${routeText(l.route)})` : ""
          return `${l.name}${routeStr} ${ms(l.latest)}${lossStr}`
        })
        .join("\n")}${clickable ? `\n${t("点击查看延迟图表")}` : ""}`
    : undefined

  return (
    <div
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      aria-label={clickable ? t("查看网络延迟图表") : undefined}
      data-tip={cellTip}
      onClick={clickable ? (e) => { e.stopPropagation(); onOpen(node.id, "latency") } : undefined}
      onKeyDown={clickable ? (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          e.stopPropagation()
          onOpen(node.id, "latency")
        }
      } : undefined}
      className={cn(
        "tnum min-w-0 text-xs",
        clickable && "group/ping -mx-1.5 cursor-pointer rounded-md px-1.5 py-1 transition-colors outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50",
      )}
    >
      {!show ? null : lines.length ? (
        <>
          <div className="truncate">
            {lines.map((l, i) => (
              <span key={l.key} className={latencyTone(l.latest)}>
                {i > 0 && <span className="text-muted-foreground"> · </span>}
                {l.latest === undefined ? "—" : l.latest === null ? t("超时") : Math.round(l.latest)}
              </span>
            ))}
            {lines.some((l) => typeof l.latest === "number") && <span className="text-muted-foreground"> ms</span>}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground transition-colors group-hover/ping:text-foreground">
            {lines.map((l) => l.name).join(" · ")}
          </div>
        </>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </div>
  )
})

export function PingSummaryLines({ lines, onClick }: { lines: ProbeLine[]; onClick?: () => void }) {
  if (!lines.length) return null
  const content = lines.map((l, i) => (
    <span key={l.key}>
      {i > 0 && <span className="text-muted-foreground"> · </span>}
      <span className="whitespace-nowrap">
        <span className="text-muted-foreground">{l.name}</span>
        {l.route && <RouteBadge route={l.route} compact className="ml-1 align-middle" />}
        {" "}
        <span className={latencyTone(l.latest)}>{ms(l.latest)}</span>
        {l.loss === null ? (
          <span className="ml-1 text-[11px] text-hot">({t("丢包超时")})</span>
        ) : typeof l.loss === "number" && l.loss > 0 ? (
          <span className={cn("ml-1 text-[11px]", lossTone(l.loss))}>({l.loss.toFixed(1)}%)</span>
        ) : null}
      </span>
    </span>
  ))
  if (!onClick) return <span>{content}</span>
  return (
    <button
      type="button"
      onClick={onClick}
      data-tip={t("查看网络延迟图表")}
      className="min-h-11 cursor-pointer rounded-sm text-right outline-none hover:underline hover:decoration-border hover:underline-offset-4 focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-0"
    >
      {content}
    </button>
  )
}

export function PingSummary({ node, onClick }: { node: Node; onClick?: () => void }) {
  const { show, probes } = useContext(PingConfig)
  const lines = useMemo(() => (show ? buildNodeProbeLines(node, probes) : []), [show, node, probes])
  if (!show || !lines.length) return null
  return <PingSummaryLines lines={lines} onClick={onClick} />
}
