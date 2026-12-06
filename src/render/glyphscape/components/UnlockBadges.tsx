import { memo } from "react"

import { seenAt } from "@/lib/format"
import { t } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import {
  isUnlockStale,
  UNLOCK_STATUS_LABELS,
  unlockTier,
  type UnlockInfo,
  type UnlockResult,
  type UnlockRow,
  type UnlockTier,
} from "@/lib/unlock"

/** Same tints as the route badges: green unlocked, amber partly, struck through when not. */
const TIER_STYLES: Record<UnlockTier, string> = {
  good:
    "[border-color:color-mix(in_srgb,var(--online)_42%,transparent)] bg-[color-mix(in_srgb,var(--online)_14%,transparent)] [color:color-mix(in_srgb,var(--online)_82%,var(--foreground))]",
  partial:
    "[border-color:color-mix(in_srgb,var(--warn)_42%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,transparent)] [color:color-mix(in_srgb,var(--warn)_84%,var(--foreground))]",
  bad: "border-border text-muted-foreground/70 line-through decoration-[0.5px]",
  unknown: "border-dashed border-border text-muted-foreground/70",
}

const resultText = (r: UnlockResult) => [t(UNLOCK_STATUS_LABELS[r.s]), r.r].filter(Boolean).join(" · ")

function checkedText(info: UnlockInfo): string {
  if (!info.at) return ""
  return t("检测于 {v}", { v: seenAt(info.at) }) + (isUnlockStale(info) ? t("（可能已过时）") : "")
}

function rowTip(row: UnlockRow, info: UnlockInfo): string {
  const lines = [row.label]
  if (row.v4) lines.push(`IPv4 · ${resultText(row.v4)}`)
  if (row.v6) lines.push(`IPv6 · ${resultText(row.v6)}`)
  const checked = checkedText(info)
  if (checked) lines.push(checked)
  return lines.join("\n")
}

/**
 * A card's unlock row: one short chip per checked service, coloured by the better
 * of its IPv4 / IPv6 result, with the details in the tooltip. Chips wrap to a
 * second line on a narrow card rather than being cut off.
 */
export const UnlockStrip = memo(function UnlockStrip({ info, className }: { info: UnlockInfo; className?: string }) {
  const stale = isUnlockStale(info)
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1", stale && "opacity-60", className)}>
      {info.rows.map((row) => (
        <span
          key={row.key}
          data-tip={rowTip(row, info)}
          className={cn(
            "inline-flex items-center rounded-[4px] border px-1 py-0.5 text-[10px] leading-none font-medium whitespace-nowrap",
            TIER_STYLES[unlockTier(row.best.s)],
          )}
        >
          {row.short}
        </span>
      ))}
    </div>
  )
})

function ResultBadge({ result }: { result: UnlockResult | null }) {
  if (!result) return <span className="text-muted-foreground">—</span>
  return (
    <span
      className={cn(
        "inline-block max-w-full rounded-[4px] border px-1.5 py-0.5 text-[11px] leading-tight break-words",
        TIER_STYLES[unlockTier(result.s)],
        // Struck through reads poorly on a full word; the colour carries it here.
        result.s === "no" && "no-underline",
      )}
    >
      {resultText(result)}
    </span>
  )
}

/** The detail page's unlock table: one row per service, a column per IP stack. */
export function UnlockTable({ info }: { info: UnlockInfo }) {
  const checked = checkedText(info)
  return (
    <section className="min-w-0">
      <h3 className="mb-1 text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase">{t("流媒体 / AI 解锁")}</h3>
      <div
        className={cn(
          "grid items-center gap-x-3 text-[13px]",
          info.hasV6 ? "grid-cols-[minmax(0,1fr)_auto_auto]" : "grid-cols-[minmax(0,1fr)_auto]",
        )}
      >
        <span className="py-1.5 text-[11px] text-muted-foreground">{t("服务")}</span>
        <span className="py-1.5 text-right text-[11px] text-muted-foreground">IPv4</span>
        {info.hasV6 && <span className="py-1.5 text-right text-[11px] text-muted-foreground">IPv6</span>}
        {info.rows.map((row) => (
          <div key={row.key} className="col-span-full grid grid-cols-subgrid items-center border-t border-dashed py-1.5">
            <span className="min-w-0 text-xs break-words text-muted-foreground">{row.label}</span>
            <span className="min-w-0 text-right">
              <ResultBadge result={row.v4} />
            </span>
            {info.hasV6 && (
              <span className="min-w-0 text-right">
                <ResultBadge result={row.v6} />
              </span>
            )}
          </div>
        ))}
      </div>
      {checked && (
        <p className={cn("mt-1 text-[11px] text-muted-foreground", isUnlockStale(info) && "text-warn")}>{checked}</p>
      )}
    </section>
  )
}
