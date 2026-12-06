import { useEffect, useId, useMemo, useState } from "react"

import { InIcon, OutIcon } from "@/components/icons"
import { evenGrain, nodeThroughput, SPEED_GAP, type Node } from "@/lib/api"
import { rate } from "@/lib/format"
import { t } from "@/lib/i18n"
import { ROW_H, hhmm, trafficPaths } from "./CardPing"

const TRAFFIC_W = 100
const TRAFFIC_H = 40
const TRAFFIC_PAD = 3

type TrafficPoint = { at: number; rx: number; tx: number }

/** `近 N 分钟` for a span of samples, seconds below a minute. */
function spanLabel(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000))
  return sec < 60 ? t("近 {n} 秒", { n: sec }) : t("近 {n} 分钟", { n: Math.round(sec / 60) })
}

/** Below this the fill drops its footer (time span and legend): the coloured arrows carry the legend. */
const FOOTER_MIN_H = 84

/**
 * Fill for a card with no latency probes: the node's own up/down throughput over
 * the last minutes, accumulated in memory from the WebSocket feed (the same
 * samples as the hero chart). No extra request is made for it.
 */
export function TrafficFill({ node, height }: { node: Node; height: number }) {
  const footer = height >= FOOTER_MIN_H
  const chartMin = Math.max(16, height - ROW_H - 6 - (footer ? 19 : 0))
  // A gradient id inside `url(#…)` must not carry useId's punctuation.
  const gid = `tf${useId().replace(/[^\w-]/g, "")}`
  const [hover, setHover] = useState<number | null>(null)
  const [history, setHistory] = useState<TrafficPoint[]>([])
  useEffect(() => {
    // The server and the first client render both start empty; live samples arrive after hydration.
    setHistory(node.online ? evenGrain(nodeThroughput(node.id)) : [])
  }, [node])
  const model = useMemo(() => {
    if (history.length < 2) return null
    const peakRx = Math.max(...history.map((p) => p.rx))
    const peakTx = Math.max(...history.map((p) => p.tx))
    const top = Math.max(peakRx, peakTx, 1024) * 1.12
    return {
      peakRx,
      peakTx,
      rx: trafficPaths(history, (p) => p.rx, top),
      tx: trafficPaths(history, (p) => p.tx, top),
      t0: history[0].at,
      span: Math.max(1, history[history.length - 1].at - history[0].at),
    }
  }, [history])

  const active = model && hover !== null ? history[Math.min(hover, history.length - 1)] : null
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!model) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const target = model.t0 + Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * model.span
    let best = 0
    for (let i = 1; i < history.length; i++) {
      if (Math.abs(history[i].at - target) < Math.abs(history[best].at - target)) best = i
    }
    setHover(best)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col pt-1 text-xs">
      <div className="flex min-h-[1.125rem] items-center justify-between gap-1.5">
        <span className="tnum shrink-0 text-muted-foreground">
          {active && !footer ? hhmm(active.at, true) : t("实时流量")}
        </span>
        {model && (
          <span className="tnum inline-flex min-w-0 items-center gap-1.5 truncate text-[11px]">
            {!active && <span className="text-muted-foreground">{t("峰值")}</span>}
            <span className="inline-flex items-center gap-0.5">
              <InIcon className="size-3 text-rx" />
              {rate(active ? active.rx : model.peakRx)}
            </span>
            <span className="inline-flex items-center gap-0.5">
              <OutIcon className="size-3 text-tx" />
              {rate(active ? active.tx : model.peakTx)}
            </span>
          </span>
        )}
      </div>

      {model ? (
        <>
          <div
            className="relative mt-1.5 flex-1 select-none"
            style={{ minHeight: chartMin }}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            role="img"
            aria-label={t("实时流量曲线，{span}，下行峰值 {rx}，上行峰值 {tx}", { span: spanLabel(model.span), rx: rate(model.peakRx), tx: rate(model.peakTx) })}
          >
            <svg
              viewBox={`0 0 ${TRAFFIC_W} ${TRAFFIC_H}`}
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full overflow-visible"
              aria-hidden
            >
              <defs>
                <linearGradient id={`${gid}rx`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="var(--rx)" stopOpacity="0.26" />
                  <stop offset="1" stopColor="var(--rx)" stopOpacity="0" />
                </linearGradient>
              </defs>
              <line x1="0" y1={TRAFFIC_H - 0.5} x2={TRAFFIC_W} y2={TRAFFIC_H - 0.5} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
              {model.rx.areas.map((d, i) => <path key={`a${i}`} d={d} fill={`url(#${gid}rx)`} />)}
              {model.rx.lines.map((d, i) => (
                <path key={`r${i}`} d={d} fill="none" stroke="var(--rx)" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              ))}
              {model.tx.lines.map((d, i) => (
                <path key={`t${i}`} d={d} fill="none" stroke="var(--tx)" strokeWidth={1.5} strokeDasharray="4 3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            {active && (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-foreground/30"
                style={{ left: `${((active.at - model.t0) / model.span) * 100}%` }}
              />
            )}
          </div>
          {footer && (
            <div className="tnum mt-1 flex h-[15px] items-center justify-between gap-2 text-[10px] text-muted-foreground/80">
              <span>{active ? hhmm(active.at, true) : spanLabel(model.span)}</span>
              <span className="inline-flex items-center gap-2.5">
                <span className="inline-flex items-center gap-1"><span className="h-0.5 w-2.5 rounded-full bg-rx" />{t("下行")}</span>
                <span className="inline-flex items-center gap-1"><span className="h-0 w-2.5 border-t-[1.5px] border-dashed border-tx" />{t("上行")}</span>
              </span>
            </div>
          )}
        </>
      ) : (
        <div className="mt-1.5 flex flex-1 flex-col justify-end" style={{ minHeight: chartMin + (footer ? 19 : 0) }}>
          <div className="border-t border-dashed border-muted-foreground/40" />
          <div className="mt-1 h-[15px] text-[10px] text-muted-foreground/80">
            {node.online ? t("正在记录实时流量…") : t("离线，暂无实时流量")}
          </div>
        </div>
      )}
    </div>
  )
}
