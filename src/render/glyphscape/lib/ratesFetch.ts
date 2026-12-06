import { combine } from "./ratesData"
import type { Rates } from "@/lib/cost"

type Answer = { date: string; perCny: Record<string, number> }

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

function timeout(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms)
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

export async function fetchRates(): Promise<Rates | null> {
  const answers = await Promise.allSettled(SOURCES.map(ask))
  return combine(answers.flatMap((a) => (a.status === "fulfilled" ? [a.value] : [])))
}
