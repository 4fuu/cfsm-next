import { expect, test } from "vitest"

import type { HistoryResponse } from "../../../../shared/types.ts"
import { insertGaps, mapHistory } from "./history.ts"

test("maps history averages, peaks, units, probes and gaps", () => {
  const history: HistoryResponse = {
    id: "node-1",
    hours: 1,
    resolution: "5m",
    step: 300_000,
    points: [
      {
        ts: 1_800_000,
        cpu: 10,
        cpu_max: 30,
        ram_used: 2,
        net_in_speed: 100,
        net_in_speed_max: 500,
        ping_ct: 20,
        ping_ct_max: 40,
        loss_ct: 0,
      },
      {
        ts: 2_100_000,
        cpu: 12,
        cpu_max: 18,
        ram_used: 3,
        net_in_speed: 200,
        net_in_speed_max: 600,
        ping_ct: null,
        ping_ct_max: null,
        loss_ct: 100,
      },
    ],
    gaps: [{ from: 1_950_000, to: 2_025_000 }],
  }

  const mapped = mapHistory(history, [{ id: 1, key: "ct", name: "CT" }])

  expect(mapped.metrics).toEqual([
    {
      ts: 1_800,
      cpu: 10,
      cpu_max: 30,
      mem_used: 2 * 1024 * 1024,
      net_rx: 100,
      net_rx_max: 500,
    },
    {
      ts: 2_100,
      cpu: 12,
      cpu_max: 18,
      mem_used: 3 * 1024 * 1024,
      net_rx: 200,
      net_rx_max: 600,
    },
  ])
  expect(mapped.ping).toEqual([
    { task_id: 1, ts: 1_800, latency: 20, max: 40, loss: undefined },
    { task_id: 1, ts: 2_100, latency: null, max: null, loss: 100 },
  ])
  expect(mapped.probes).toEqual({ 1: "CT" })
  expect(mapped.loss).toEqual({ 1: 50 })
  expect(mapped.step).toBe(300)
  expect(mapped.resolution).toBe("5m")
  expect(mapped.gaps).toEqual([{ from: 1_950, to: 2_025 }])
})

test("inserts one ordered marker for each reported gap", () => {
  const rows = [{ ts: 0, cpu: 1 }, { ts: 300, cpu: 2 }, { ts: 900, cpu: 3 }]
  expect(insertGaps(rows, [{ from: 150, to: 750 }])).toEqual([
    { ts: 0, cpu: 1 },
    { ts: 300, cpu: 2 },
    { ts: 450, gap: true },
    { ts: 900, cpu: 3 },
  ])
})
