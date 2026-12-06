import { memo, type Ref } from "react"

import { t } from "@/lib/i18n"
import { getRouteTier, shortRouteLabel, type RouteEntry, type RouteSide, type RouteTier } from "@/lib/routeType"
import { cn } from "@/lib/utils"

const TIER_STYLES: Record<RouteTier, string> = {
  premium:
    "[border-color:color-mix(in_srgb,var(--online)_42%,transparent)] bg-[color-mix(in_srgb,var(--online)_14%,transparent)] [color:color-mix(in_srgb,var(--online)_82%,var(--foreground))]",
  optimized:
    "[border-color:color-mix(in_srgb,var(--rx)_42%,transparent)] bg-[color-mix(in_srgb,var(--rx)_14%,transparent)] [color:color-mix(in_srgb,var(--rx)_82%,var(--foreground))]",
  standard:
    "[border-color:color-mix(in_srgb,var(--warn)_42%,transparent)] bg-[color-mix(in_srgb,var(--warn)_14%,transparent)] [color:color-mix(in_srgb,var(--warn)_84%,var(--foreground))]",
  default: "border-border bg-secondary/70 text-muted-foreground",
}

/** The outbound leg's colour, for the dot a return-only badge carries when the outbound differs. */
const TIER_DOT: Record<RouteTier, string> = {
  premium: "bg-[var(--online)]",
  optimized: "bg-[var(--rx)]",
  standard: "bg-[var(--warn)]",
  default: "bg-muted-foreground",
}

/** The tooltip line for one direction of a carrier's route. */
function sideTip(route: RouteEntry, side: RouteSide): string {
  if (side === "go") {
    if (!route.go) return ""
    return [t("{carrier}去程", { carrier: route.label }), route.go, route.probe].filter(Boolean).join(" · ")
  }
  return route.back ? `${t("{carrier}回程", { carrier: route.label })} · ${route.back}` : ""
}

/**
 * A carrier's route badge. A route with only a return leg looks as it always has;
 * outbound and return that agree show once; an outbound alone is prefixed 去; two
 * differing legs split the badge in two halves, 去 X | 回 Y, each in its own leg's
 * colour (the hub instead colours one badge by the weaker leg, which made a
 * CN2 GIA return read as 163 next to a 163 outbound). `side` draws one leg alone, unprefixed,
 * for a place already labelled with the direction. Where a two-leg badge does not
 * fit, `form` draws it shorter, the tooltip still naming each leg: "bare" as
 * "out/ret" with no marks, "back" as the return leg behind a dot in the outbound
 * leg's colour (a sign that the outbound differs), "plain" as the return leg
 * alone, as it looked before the hub reported outbound routes.
 */
export const RouteBadge = memo(function RouteBadge({
  ref,
  route,
  side,
  showCarrier = false,
  compact = false,
  short = false,
  shortLegs = false,
  form,
  className,
}: {
  ref?: Ref<HTMLSpanElement>
  route: RouteEntry
  side?: RouteSide
  showCarrier?: boolean
  compact?: boolean
  /** Show `shortRouteLabel` (the tooltip keeps the full route). */
  short?: boolean
  /** Shorten only a two-leg badge, so a single route keeps its full name in a tight row. */
  shortLegs?: boolean
  form?: "bare" | "back" | "plain"
  className?: string
}) {
  const split = !side && !!route.go && route.go !== route.back
  const tip = side ? sideTip(route, side) : [sideTip(route, "go"), sideTip(route, "back")].filter(Boolean).join("\n")
  if (split && !form && route.back) {
    // Each half pads itself, so a compact one keeps to the tightest padding to stay near
    // the width a single badge would take.
    const seg = cn("inline-flex items-center border py-0.5", compact ? "px-1" : "px-1.5")
    const leg = (mark: string, value: string) => (
      <>
        <span className="mr-[0.25em] text-[0.85em] opacity-60">{mark}</span>
        <span className="font-medium">{short || shortLegs ? shortRouteLabel(value) : value}</span>
      </>
    )
    return (
      <span
        ref={ref}
        data-tip={tip}
        className={cn(
          "inline-flex shrink-0 items-stretch font-normal leading-none whitespace-nowrap",
          compact ? "text-[10px]" : "text-[11px]",
          className,
        )}
      >
        {showCarrier && <span className={cn(seg, "rounded-l-[4px] border-r-0", TIER_STYLES.default)}>{route.label}</span>}
        <span className={cn(seg, !showCarrier && "rounded-l-[4px]", TIER_STYLES[getRouteTier(route.go)])}>{leg(t("去"), route.go)}</span>
        <span className={cn(seg, "rounded-r-[4px] border-l-0", TIER_STYLES[getRouteTier(route.back)])}>{leg(t("回"), route.back)}</span>
      </span>
    )
  }
  // Every other case is a single badge: one route, the bare "X/Y", or a lone leg.
  const backOnly = split && !!route.back && (form === "back" || form === "plain")
  const [prefix, value] = side
    ? ["", side === "go" ? route.go : route.back]
    : !split || backOnly
      ? ["", route.back]
      : route.back
        ? ["", `${shortRouteLabel(route.go)}/${shortRouteLabel(route.back)}`]
        : [t("去"), route.go]
  if (!value) return null
  const tier = side ? getRouteTier(value) : backOnly ? getRouteTier(route.back) : route.tier
  return (
    <span
      ref={ref}
      data-tip={tip}
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1 rounded-[4px] border font-normal leading-none whitespace-nowrap",
        compact ? cn(short ? "px-1" : "px-1.5", "py-0.5 text-[10px]") : "px-2 py-0.5 text-[11px]",
        TIER_STYLES[tier],
        className,
      )}
    >
      {showCarrier && <span className="shrink-0 opacity-75">{route.label}</span>}
      <span className="truncate font-medium">
        {backOnly && form === "back" && (
          <span
            aria-hidden
            className={cn("mr-[0.3em] inline-block size-[5px] rounded-full align-[0.1em]", TIER_DOT[getRouteTier(route.go)])}
          />
        )}
        {prefix && <span className="mr-[0.25em] text-[0.85em] font-normal opacity-70">{prefix}</span>}
        {short ? shortRouteLabel(value) : value}
      </span>
    </span>
  )
})

export const RouteStrip = memo(function RouteStrip({
  routes,
  side,
  compact = false,
  className,
}: {
  routes: RouteEntry[]
  side?: RouteSide
  compact?: boolean
  className?: string
}) {
  const shown = side ? routes.filter((r) => (side === "go" ? r.go : r.back)) : routes
  if (!shown.length) return null
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1", className)}>
      {shown.map((route) => (
        <RouteBadge key={route.key} route={route} side={side} showCarrier compact={compact} />
      ))}
    </div>
  )
})
