import { useMemo, useState } from "react"

import { GRID_CLS, GRID_LABEL_CLS, LatestValue, ProbeLabel, hhmm, latencyTone, type ProbeLine } from "./CardPing"
import { t } from "@/lib/i18n"
import { routeText } from "@/lib/routeType"
import { cn } from "@/lib/utils"

const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const

const SPARK_W = 240
const SPARK_H = 52
const SPARK_PAD_X = 2
const SPARK_PAD_Y = 6

export function SparkPingChart({
  lines,
  hours,
  realtimeOnly,
  grid,
}: {
  lines: ProbeLine[]
  hours: number
  realtimeOnly: boolean
  grid: boolean
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const model = useMemo(() => {
    const timeSet = new Set<number>()
    const numericVals: number[] = []
    for (const line of lines) {
      for (const pt of line.series) {
        timeSet.add(pt.ts)
        if (typeof pt.value === "number" && Number.isFinite(pt.value)) {
          numericVals.push(pt.value)
        }
      }
    }
    const times = [...timeSet].sort((a, b) => a - b)
    if (times.length < 2) {
      return { times, paths: [] as { key: string; color: string; segments: string[]; dots: { xp: number; yp: number }[]; timeouts: { xp: number }[]; byTs: Map<number, number | null> }[], minVal: null as number | null, maxVal: null as number | null, lo: 0, hi: 100, tMin: 0, tSpan: 1 }
    }

    const tMin = times[0]
    const tSpan = Math.max(1, times[times.length - 1] - tMin)
    const minVal = numericVals.length ? Math.min(...numericVals) : null
    const maxVal = numericVals.length ? Math.max(...numericVals) : null

    let lo = 0
    let hi = 100
    if (minVal !== null && maxVal !== null) {
      if (maxVal - minVal < 2) {
        lo = Math.max(0, minVal - 2)
        hi = maxVal + 2
      } else {
        const pad = (maxVal - minVal) * 0.1
        lo = Math.max(0, minVal - pad)
        hi = maxVal + pad
      }
    }
    const ySpan = Math.max(1, hi - lo)
    const xOf = (t: number) => SPARK_PAD_X + ((t - tMin) / tSpan) * (SPARK_W - SPARK_PAD_X * 2)
    const yOf = (v: number) => SPARK_H - SPARK_PAD_Y - ((v - lo) / ySpan) * (SPARK_H - SPARK_PAD_Y * 2)

    const paths = lines.map((line, i) => {
      const color = CHART_COLORS[i % CHART_COLORS.length]
      const byTs = new Map<number, number | null>()
      for (const pt of line.series) byTs.set(pt.ts, pt.value)

      const segments: string[] = []
      const dots: { xp: number; yp: number }[] = []
      const timeouts: { xp: number }[] = []
      let run: { x: number; y: number }[] = []

      const flushRun = () => {
        if (run.length >= 2) {
          segments.push(
            run.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "),
          )
        } else if (run.length === 1) {
          dots.push({ xp: (run[0].x / SPARK_W) * 100, yp: (run[0].y / SPARK_H) * 100 })
        }
        run = []
      }

      for (const t of times) {
        if (!byTs.has(t)) {
          flushRun()
          continue
        }
        const v = byTs.get(t) ?? null
        const x = xOf(t)
        if (v === null) {
          flushRun()
          timeouts.push({ xp: (x / SPARK_W) * 100 })
        } else {
          run.push({ x, y: yOf(v) })
        }
      }
      flushRun()

      return { key: line.key, color, segments, dots, timeouts, byTs }
    })

    return { times, paths, minVal, maxVal, lo, hi, tMin, tSpan }
  }, [lines])

  const activeIdx =
    hoverIdx !== null && model.times.length >= 2 ? Math.min(hoverIdx, model.times.length - 1) : null
  const activeTs = activeIdx !== null ? model.times[activeIdx] : null
  const showSeconds = model.tSpan < 15 * 60_000

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (model.times.length < 2) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const targetTs = model.tMin + ratio * model.tSpan
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < model.times.length; i++) {
      const dist = Math.abs(model.times[i] - targetTs)
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    setHoverIdx(best)
  }

  return (
    <div>
      <div className={cn("text-xs", grid ? cn(GRID_CLS, "gap-y-1") : "space-y-1")}>
        {lines.map((line, i) => {
          const color = CHART_COLORS[i % CHART_COLORS.length]
          const hoveredVal = activeTs !== null ? model.paths[i]?.byTs.get(activeTs) : undefined
          const shownVal = activeTs !== null ? hoveredVal : line.latest
          return (
            <div key={line.key} className={cn("flex min-h-[1.125rem] min-w-0 items-center", grid ? "gap-1" : "gap-1.5")}>
              <span
                className={cn("text-muted-foreground transition-colors group-hover/ping:text-foreground", grid ? GRID_LABEL_CLS : "flex min-w-0 items-center gap-1.5")}
                // A badge that does not fit drops out of the grid cell whole; the route stays here.
                data-tip={grid && line.route ? `${line.name} (${routeText(line.route)})` : undefined}
              >
                {/* In the 2 × 2 grid the name itself takes the line colour, saving the dot's width. */}
                {!grid && <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />}
                <ProbeLabel line={line} grid={grid} color={grid ? color : undefined} />
              </span>
              <span aria-hidden className="min-w-0 flex-1 border-b border-dotted border-border/55" />
              <span data-live={`ping-${line.key}`} className={cn("tnum shrink-0 whitespace-nowrap", latencyTone(shownVal))}>
                <LatestValue line={line} value={shownVal} showLoss={activeTs === null} tight={grid} />
              </span>
            </div>
          )
        })}
      </div>

      {model.times.length >= 2 ? (
        <div
          className="mt-1.5 select-none"
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoverIdx(null)}
        >
          <div className="relative h-13 w-full">
            <svg
              viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
              preserveAspectRatio="none"
              className="h-full w-full overflow-visible"
              role="img"
              aria-label={t("三网延迟迷你折线图")}
            >
              <line
                x1={SPARK_PAD_X}
                y1={SPARK_PAD_Y}
                x2={SPARK_W - SPARK_PAD_X}
                y2={SPARK_PAD_Y}
                stroke="var(--border)"
                strokeDasharray="2 3"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={SPARK_PAD_X}
                y1={SPARK_H - SPARK_PAD_Y}
                x2={SPARK_W - SPARK_PAD_X}
                y2={SPARK_H - SPARK_PAD_Y}
                stroke="var(--border)"
                strokeDasharray="2 3"
                vectorEffect="non-scaling-stroke"
              />
              {model.paths.map((p) =>
                p.segments.map((d, segIdx) => (
                  <path
                    key={`${p.key}-${segIdx}`}
                    d={d}
                    fill="none"
                    stroke={p.color}
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                )),
              )}
            </svg>

            {model.paths.map((p) => (
              <span key={p.key} className="pointer-events-none contents">
                {p.dots.map((dot, idx) => (
                  <span
                    key={`d-${idx}`}
                    className="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                    style={{ left: `${dot.xp}%`, top: `${dot.yp}%`, backgroundColor: p.color }}
                  />
                ))}
                {p.timeouts.map((to, idx) => (
                  <span
                    key={`t-${idx}`}
                    className="pointer-events-none absolute bottom-1 h-1.5 w-[2px] -translate-x-1/2 rounded-full bg-hot"
                    style={{ left: `${to.xp}%` }}
                  />
                ))}
              </span>
            ))}

            {activeTs !== null && (
              <>
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-1 bottom-1 w-px -translate-x-1/2 bg-foreground/30"
                  style={{
                    left: `${((SPARK_PAD_X + ((activeTs - model.tMin) / model.tSpan) * (SPARK_W - SPARK_PAD_X * 2)) / SPARK_W) * 100}%`,
                  }}
                />
                {model.paths.map((p) => {
                  const val = p.byTs.get(activeTs)
                  if (typeof val !== "number") return null
                  const xp =
                    ((SPARK_PAD_X + ((activeTs - model.tMin) / model.tSpan) * (SPARK_W - SPARK_PAD_X * 2)) / SPARK_W) *
                    100
                  const ySpan = Math.max(1, model.hi - model.lo)
                  const yPx = SPARK_H - SPARK_PAD_Y - ((val - model.lo) / ySpan) * (SPARK_H - SPARK_PAD_Y * 2)
                  const yp = (yPx / SPARK_H) * 100
                  return (
                    <span
                      key={`cur-${p.key}`}
                      aria-hidden
                      className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card"
                      style={{ left: `${xp}%`, top: `${yp}%`, backgroundColor: p.color }}
                    />
                  )
                })}
              </>
            )}
          </div>

          <div className="tnum mt-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground/80">
            <span>{activeTs !== null ? hhmm(activeTs, showSeconds) : realtimeOnly ? t("实时采样") : t("近 {n} 小时", { n: hours })}</span>
            <span>
              {model.minVal !== null && model.maxVal !== null
                ? Math.round(model.minVal) === Math.round(model.maxVal)
                  ? `${Math.round(model.minVal)} ms`
                  : `${Math.round(model.minVal)}–${Math.round(model.maxVal)} ms`
                : t("超时")}
            </span>
          </div>
        </div>
      ) : (
        <div
          className="mt-1.5 flex h-9 items-center justify-center rounded-md border border-dashed border-border/70 bg-secondary/20 px-2 text-[11px] text-muted-foreground"
          data-tip={
            realtimeOnly
              ? t("后台已关闭三网详情窗口，当前通过 WebSocket 实时累积采样点后绘制曲线")
              : t("等待下一次采样到达后绘制延迟曲线")
          }
        >
          {t("等待实时采样绘制曲线…")}
        </div>
      )}
    </div>
  )
}
