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

test("a connected area bridges missing values but still breaks at a reported gap", () => {
  const html = render(h(Plot, {
    rows: [
      { ts: 0, disk: 2 },
      { ts: 50 },
      { ts: 100, disk: 3 },
      { ts: 150, gap: true },
      { ts: 200, disk: 4 },
    ],
    time: { domain: [0, 200], ticks: [], format: String },
    value: { domain: [0, 4], ticks: [0, 4], format: String, width: 10 },
    series: [{ kind: "area", key: "disk", stroke: "black", fillOpacity: 0.15, connect: true }],
  }))
  const paths = [...html.matchAll(/ d="([^"]+)"/g)].map((match) => match[1])
  const line = paths.find((path) => path?.startsWith("M") && !path.endsWith("Z"))
  // One run across the missing value at ts 50, a second after the gap.
  expect(line?.match(/M/g)).toHaveLength(2)
  const fill = paths.find((path) => path?.endsWith("Z"))
  expect(fill?.match(/M/g)).toHaveLength(2)
})

test("an area without connect breaks at every missing value", () => {
  const html = render(h(Plot, {
    rows: [
      { ts: 0, disk: 2 },
      { ts: 50 },
      { ts: 100, disk: 3 },
    ],
    time: { domain: [0, 100], ticks: [], format: String },
    value: { domain: [0, 4], ticks: [0, 4], format: String, width: 10 },
    series: [{ kind: "area", key: "disk", stroke: "black", fillOpacity: 0.15 }],
  }))
  const paths = [...html.matchAll(/ d="([^"]+)"/g)].map((match) => match[1])
  const fill = paths.find((path) => path?.endsWith("Z"))
  expect(fill?.match(/M/g)).toHaveLength(2)
})
