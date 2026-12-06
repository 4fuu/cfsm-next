import type { HistoryPoint, HistoryResolution, HistoryResponse } from "../../../../shared/types.ts"

export type DetailMetricRow = {
  ts: number
  cpu?: number
  cpu_max?: number
  mem_used?: number
  swap_used?: number
  disk_used?: number
  net_rx?: number
  net_rx_max?: number
  net_tx?: number
  net_tx_max?: number
  tcp?: number
  udp?: number
  procs?: number
}

export type DetailPingPoint = {
  task_id: number
  ts: number
  latency: number | null
  max: number | null
  loss?: number
}

export type DetailHistory = {
  metrics: DetailMetricRow[]
  ping: DetailPingPoint[]
  probes: Record<string, string>
  loss: Record<string, number>
  step: number
  resolution: HistoryResolution
  gaps: Array<{ from: number; to: number }>
}

export type DetailProbe = { id: number; key: string; name: string }

const MB = 1024 * 1024

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function bytes(value: unknown): number | undefined {
  const n = number(value)
  return n === undefined ? undefined : Math.max(0, n) * MB
}

export function mapHistory(history: HistoryResponse, carriers: DetailProbe[]): DetailHistory {
  const points = [...history.points].sort((a, b) => a.ts - b.ts)
  const metrics = points.map((point): DetailMetricRow => {
    const row: DetailMetricRow = { ts: point.ts / 1000 }
    const cpu = number(point.cpu)
    const memUsed = bytes(point.ram_used)
    const swapUsed = bytes(point.swap_used)
    const diskUsed = bytes(point.disk_used)
    const rx = number(point.net_in_speed)
    const tx = number(point.net_out_speed)
    const tcp = number(point.tcp_conn)
    const udp = number(point.udp_conn)
    const procs = number(point.processes)
    if (cpu !== undefined) row.cpu = Math.max(0, cpu)
    const cpuMax = number(point.cpu_max)
    if (cpuMax !== undefined) row.cpu_max = Math.max(0, cpuMax)
    if (memUsed !== undefined) row.mem_used = memUsed
    if (swapUsed !== undefined) row.swap_used = swapUsed
    if (diskUsed !== undefined) row.disk_used = diskUsed
    if (rx !== undefined) row.net_rx = Math.max(0, rx)
    const rxMax = number(point.net_in_speed_max)
    if (rxMax !== undefined) row.net_rx_max = Math.max(0, rxMax)
    if (tx !== undefined) row.net_tx = Math.max(0, tx)
    const txMax = number(point.net_out_speed_max)
    if (txMax !== undefined) row.net_tx_max = Math.max(0, txMax)
    if (tcp !== undefined) row.tcp = Math.max(0, tcp)
    if (udp !== undefined) row.udp = Math.max(0, udp)
    if (procs !== undefined) row.procs = Math.max(0, procs)
    return row
  })

  const probes: Record<string, string> = {}
  const loss: Record<string, number> = {}
  const ping: DetailPingPoint[] = []
  for (const carrier of carriers) {
    if (probes[carrier.id] !== undefined) continue
    const pingKey = `ping_${carrier.key}` as keyof HistoryPoint
    const maxKey = `ping_${carrier.key}_max` as keyof HistoryPoint
    const lossKey = `loss_${carrier.key}` as keyof HistoryPoint
    if (!points.some((point) => point[pingKey] !== undefined)) continue
    probes[carrier.id] = carrier.name
    let lossSum = 0
    let lossCount = 0
    for (const point of points) {
      const raw = point[pingKey]
      if (raw === undefined) continue
      const latency = raw === null ? null : Math.max(0, number(raw) ?? 0)
      const peak = latency === null ? null : Math.max(latency, number(point[maxKey]) ?? latency)
      const dropped = latency === null ? number(point[lossKey]) ?? 100 : number(point[lossKey]) ?? 0
      lossSum += dropped
      lossCount++
      ping.push({
        task_id: carrier.id,
        ts: point.ts / 1000,
        latency,
        max: peak,
        loss: dropped > 0 ? dropped : undefined,
      })
    }
    loss[carrier.id] = lossCount ? lossSum / lossCount : 0
  }

  return {
    metrics,
    ping,
    probes,
    loss,
    step: history.step / 1000,
    resolution: history.resolution,
    gaps: history.gaps.map((gap) => ({ from: gap.from / 1000, to: gap.to / 1000 })),
  }
}

export function insertGaps<T extends { ts: number }>(
  rows: T[],
  gaps: Array<{ from: number; to: number }>,
): Array<T | { ts: number; gap: true }> {
  const markers = gaps.map((gap) => ({ ts: (gap.from + gap.to) / 2, gap: true as const }))
  return [...rows, ...markers].sort((a, b) => a.ts - b.ts)
}
