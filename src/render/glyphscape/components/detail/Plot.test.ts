import { h } from "preact"
import render from "preact-render-to-string"
import { expect, test } from "vitest"

import { Plot } from "./Plot.tsx"

test("server-renders chart markup and breaks connected lines at a reported gap", () => {
  const html = render(h(Plot, {
    rows: [
      { ts: 0, cpu: 1 },
      { ts: 50, cpu: 2 },
      { ts: 100, gap: true },
      { ts: 150, cpu: 3 },
      { ts: 200, cpu: 4 },
    ],
    time: { domain: [0, 200], ticks: [], format: String },
    value: { domain: [0, 4], ticks: [0, 4], format: String, width: 10 },
    series: [{ kind: "line", key: "cpu", stroke: "black", connect: true }],
  }))

  expect(html).toContain("<svg")
  const paths = [...html.matchAll(/ d="([^"]+)"/g)].map((match) => match[1])
  const line = paths.find((path) => path?.includes("L"))
  expect(line).toBeDefined()
  expect(line?.match(/M/g)).toHaveLength(2)
})
