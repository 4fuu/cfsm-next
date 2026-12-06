// The Hub's LiveServer as the theme's data shapes. The theme's components and
// cfsmAdapter.ts expect `Server` (probe values as `ping_*` / `loss_*` fields and
// `ping` / `loss` windows), which is what the API returns, so the conversion is a
// pass-through and every ported area uses it.
import type { LiveServer } from '../../../shared/types.ts'
import type { Server } from '@/types/cfsm'
import type { Node } from '@/lib/api'
import { serverToNode } from '@/lib/cfsmAdapter'

export function liveServerToServer(live: LiveServer): Server {
  return live as unknown as Server
}

/** The theme's `Node` for one server, as the components receive it. */
export function liveServerToNode(live: LiveServer): Node {
  return serverToNode(liveServerToServer(live))
}

export function liveServersToNodes(live: readonly LiveServer[]): Node[] {
  return live.map(liveServerToNode)
}
