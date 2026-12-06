import { expect, test } from "vitest"

import { BUILT_IN, combine } from "./rates.ts"

test("live rates fill their gaps from older answers and the built-in table", () => {
  expect(combine([])).toBeNull()
  const ecb = { date: "2026-11-27", live: true, cny: { USD: 7, EUR: 8 } }
  const daily = { date: "2026-11-30", live: true, cny: { USD: 6.9, VND: 0.0003 } }
  const got = combine([ecb, daily])!
  expect(got.date).toBe("2026-11-30")
  expect(got.live).toBe(true)
  expect(got.cny.USD).toBe(6.9) // the newest answer wins
  expect(got.cny.EUR).toBe(8) // an older answer fills what the newest lacks
  expect(got.cny.RUB).toBe(BUILT_IN.cny.RUB) // and the built-in table what no answer has
})
