import { useEffect, useState } from "react"

import type { Rates } from "@/lib/cost"

type Answer = { date: string; perCny: Record<string, number> }

// The first two are the ones the hub's CSP allows (`DEFAULT_CONNECT_DOMAINS` in
// its `src/utils/csp.js`), so a theme served by the Worker still gets rates;
// the other two only answer where the page's CSP lets them (GitHub Pages, or
// the hub's `csp_api`). Frankfurter carries the ECB's ~30 currencies and skips
// weekends, so it is never the only one asked.
const SOURCES: { url: string; read: (body: unknown) => Answer }[] = [
  {
    url: "https://open.er-api.com/v6/latest/CNY",
    read: (b) => {
      const j = b as { result: string; time_last_update_unix: number; rates: Record<string, number> }
      if (j.result !== "success") throw new Error(j.result)
      return { date: new Date(j.time_last_update_unix * 1000).toISOString(), perCny: j.rates }
    },
  },
  {
    url: "https://api.frankfurter.dev/v1/latest?base=CNY",
    read: (b) => { const j = b as { date: string; rates: Record<string, number> }; return { date: j.date, perCny: j.rates } },
  },
  {
    url: "https://latest.currency-api.pages.dev/v1/currencies/cny.min.json",
    read: (b) => { const j = b as { date: string; cny: Record<string, number> }; return { date: j.date, perCny: j.cny } },
  },
  {
    url: "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.min.json",
    read: (b) => { const j = b as { date: string; cny: Record<string, number> }; return { date: j.date, perCny: j.cny } },
  },
]

/** Every currency the hub's admin panel offers that has an ISO code (see `normalizeCurrencyCode`), and a few more. */
export const BUILT_IN: Rates = {
  date: "2026-12-01",
  live: false,
  cny: {
    USD: 6.668, EUR: 7.259, HKD: 0.8514, JPY: 0.04174, GBP: 8.695, SGD: 5.166, KRW: 0.004991, AUD: 4.407,
    CAD: 4.67, TWD: 0.2019, MYR: 1.624, THB: 0.1968, RUB: 0.081, INR: 0.07157, CHF: 7.926, NZD: 3.612,
    VND: 0.000258, PHP: 0.1044, IDR: 0.000364, TRY: 0.1316, AED: 1.816, BRL: 1.199, SEK: 0.6474,
    NOK: 0.679, DKK: 0.9737, PLN: 1.638, ZAR: 0.384, MXN: 0.3406, ILS: 2.017, BDT: 0.0531, PKR: 0.02407,
    LKR: 0.01998, MNT: 0.001843, UAH: 0.1478, KZT: 0.0145, NGN: 0.004864, EGP: 0.1225, SAR: 1.778,
    GTQ: 0.8706,
  },
}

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

function timeout(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms)
  // Safari before 16
  const controller = new AbortController()
  setTimeout(() => controller.abort(), ms)
  return controller.signal
}

async function ask(source: (typeof SOURCES)[number]): Promise<Rates> {
  const res = await fetch(source.url, { signal: timeout(8000), credentials: "omit", cache: "no-store" })
  if (!res.ok) throw new Error(String(res.status))
  const { date, perCny } = source.read(await res.json())
  const cny: Record<string, number> = {}
  for (const [code, per] of Object.entries(perCny)) {
    if (typeof per === "number" && per > 0 && /^[a-z]{3}$/i.test(code)) cny[code.toUpperCase()] = 1 / per
  }
  if (!(cny.USD > 0)) throw new Error("no USD")
  return { cny, date: String(date).slice(0, 10), live: true }
}

/**
 * The newest answer, with any currency it lacks taken from the others and then
 * from the built-in table, so asking live never loses a currency the theme
 * already knew.
 */
export function combine(answers: Rates[]): Rates | null {
  if (answers.length === 0) return null
  const ordered = [...answers].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  const cny = { ...BUILT_IN.cny }
  for (const r of [...ordered].reverse()) Object.assign(cny, r.cny)
  return { cny, date: ordered[0].date, live: true }
}

async function fetchRates(): Promise<Rates | null> {
  const answers = await Promise.allSettled(SOURCES.map(ask))
  return combine(answers.flatMap((a) => (a.status === "fulfilled" ? [a.value] : [])))
}

export function useRates(live: boolean): Rates {
  const [rates, setRates] = useState<Rates>(() => (live && cached()) || BUILT_IN)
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
