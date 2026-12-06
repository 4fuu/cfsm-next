// The Hub's LiveServer as the theme's data shapes. The theme's components and
// cfsmAdapter.ts expect `Server` (probe values as `ping_*` / `loss_*` fields and a
// `ping` window), so the conversion happens once, here, and every ported area uses it.
import type { LiveServer } from '../../../shared/types.ts'
import { PROBE_KEYS } from '../../../shared/types.ts'
import type { Server } from '@/types/cfsm'
import type { Node } from '@/lib/api'
import { serverToNode } from '@/lib/cfsmAdapter'

/**
 * The Hub keeps only the latest loss per probe, so the theme's `loss` window is empty;
 * its components already treat an empty loss window as "no loss history".
 */
export function liveServerToServer(live: LiveServer): Server {
  const { ping, loss, latency_window, ...rest } = live
  const server: Record<string, unknown> = { ...rest, ping: latency_window, loss: [] }
  for (const key of PROBE_KEYS) {
    server[`ping_${key}`] = ping[key]
    server[`loss_${key}`] = loss[key]
  }
  return server as unknown as Server
}

/** The theme's `Node` for one server, as the components receive it. */
export function liveServerToNode(live: LiveServer): Node {
  return serverToNode(liveServerToServer(live))
}

export function liveServersToNodes(live: readonly LiveServer[]): Node[] {
  return live.map(liveServerToNode)
}
