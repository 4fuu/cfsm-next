import { useEffect, useState } from "react"

import type { Rates } from "@/lib/cost"
import { BUILT_IN } from "./ratesData"

export { BUILT_IN, combine } from "./ratesData"

const KEY = "glyphscape:rates"
const TRIED_KEY = "glyphscape:rates_tried"
const FRESH = 6 * 3600_000
/** However stale the rates held, the sources are asked at most this often. */
const RETRY = 3600_000

const today = () => new Date().toLocaleDateString("sv-SE")
const dayBefore = (date: string) => new Date(new Date(`${date}T12:00:00`).getTime() - 86400_000).toLocaleDateString("sv-SE")

function cached(): (Rates & { at: number }) | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null")
    return saved && typeof saved.at === "number" && saved.cny?.USD > 0 ? saved : null
  } catch {
    return null
  }
}

/** When the sources were last asked, kept across reloads; a failed or stale answer counts. */
function triedAt(): number {
  try {
    return Number(localStorage.getItem(TRIED_KEY)) || 0
  } catch {
    return 0
  }
}

function markTried(at: number) {
  try {
    localStorage.setItem(TRIED_KEY, String(at))
  } catch {
    // ignore storage restrictions
  }
}

function current(saved: Rates & { at: number }): boolean {
  const now = today()
  return Date.now() - saved.at < FRESH
    && new Date(saved.at).toLocaleDateString("sv-SE") === now
    && saved.date >= dayBefore(now)
}

export function useRates(live: boolean): Rates {
  const [rates, setRates] = useState<Rates>(BUILT_IN)
  useEffect(() => {
    if (!live) {
      setRates(BUILT_IN)
      return
    }
    let active = true
    let asking = false
    const refresh = async () => {
      const saved = cached()
      if (saved && current(saved)) {
        if (active) setRates(saved)
        return
      }
      if (asking || Date.now() - triedAt() < RETRY) return
      asking = true
      markTried(Date.now())
      const { fetchRates } = await import("./ratesFetch")
      const next = await fetchRates()
      asking = false
      if (!active || !next) return
      const keep = saved && saved.date > next.date ? { ...saved, at: Date.now() } : { ...next, at: Date.now() }
      setRates(keep)
      try {
        localStorage.setItem(KEY, JSON.stringify(keep))
      } catch {
        // ignore storage restrictions
      }
    }
    const onVisible = () => {
      if (!document.hidden) void refresh()
    }
    void refresh()
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      active = false
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [live])
  return rates
}
