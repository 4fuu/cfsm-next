import type { Rates } from "@/lib/cost"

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

/** The newest answer, with any currency it lacks taken from the others and then the built-in table. */
export function combine(answers: Rates[]): Rates | null {
  if (answers.length === 0) return null
  const ordered = [...answers].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  const cny = { ...BUILT_IN.cny }
  for (const r of [...ordered].reverse()) Object.assign(cny, r.cny)
  return { cny, date: ordered[0].date, live: true }
}
