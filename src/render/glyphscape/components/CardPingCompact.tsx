import { GRID_CLS, GRID_LABEL_CLS, LatestValue, ProbeLabel, latencyTone, lossTone, toneLegend, type ProbeLine } from "./CardPing"
import { t } from "@/lib/i18n"
import { routeText } from "@/lib/routeType"
import { cn } from "@/lib/utils"

export function CompactPingGrid({ lines, hours, grid }: { lines: ProbeLine[]; hours: number; grid: boolean }) {
  return (
    <div className={cn("text-xs", grid ? cn(GRID_CLS, "gap-y-1.5") : "space-y-1.5")}>
      {lines.map((line) => {
        const lossNum = typeof line.loss === "number" ? line.loss : 0
        const lossSuffix =
          line.loss === null ? ` · ${t("丢包 超时")}` : lossNum > 0 ? ` · ${t("丢包 {n} %", { n: lossNum.toFixed(1) })}` : ""
        const routeSuffix = line.route ? ` (${routeText(line.route)})` : ""
        const summary = `${line.name}${routeSuffix} · ${t("实时延迟（近 {n} 小时详细曲线请点击查看）", { n: hours })}${lossSuffix}\n${toneLegend()}`
        return (
          <div key={line.key} className={cn("flex min-h-[1.125rem] min-w-0 items-center", grid ? "gap-1" : "gap-1.5")} data-tip={summary}>
            <span className={cn("text-muted-foreground transition-colors group-hover/ping:text-foreground", grid ? GRID_LABEL_CLS : "flex min-w-0 items-center gap-1.5")}>
              <ProbeLabel line={line} grid={grid} />
            </span>
            <span aria-hidden className="min-w-0 flex-1 border-b border-dotted border-border/55" />
            <span data-live={`ping-${line.key}`} className={cn("tnum shrink-0 whitespace-nowrap", latencyTone(line.latest))}>
              <LatestValue line={line} tight={grid} />
            </span>
          </div>
        )
      })}
    </div>
  )
}
