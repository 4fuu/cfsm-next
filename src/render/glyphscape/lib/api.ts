import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  DiskIoMetrics,
  GpuItem,
  LatencyWindowPoint,
  Server,
  SiteConfig,
  SysConfig
} from '@/types/cfsm'
import type { SiteConfigEntry } from './cfsmApi'
import { fetchAllServers, fetchServerDetail } from './cfsmApi'
import { CfsmWsManager, mergeServerMetrics, preserveLiveLatencyWindow } from './cfsmWs'
import { serverToNode } from './cfsmAdapter'
import { tk } from './i18n'
import type { RouteEntry } from './routeType'
import type { UnlockInfo } from './unlock'

export type Metrics = {
  uptime: number
  cpu: number
  load: [number, number, number]
  mem_total: number
  mem_used: number
  swap_total: number
  swap_used: number
  disk_total: number
  disk_used: number
  net_rx: number
  net_tx: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  tcp: number
  udp: number
  procs: number
}

export type Node = {
  id: string
  rawId: string
  apiBase: string
  siteName?: string
  name: string
  sort: number
  public: boolean
  online: boolean
  /** ISO 3166-1 alpha-2 upper-case, or empty. */
  country: string
  group?: string
  public_remark?: string
  tagsList: string[]
  last_seen: number
  last_seen_ago?: number | null
  metrics: Metrics | null
  os: string
  kernel: string
  arch: string
  virt: string
  cpu_name: string
  cpu_cores: number
  mem_total: number
  swap_total: number
  disk_total: number
  agent_version: string
  price: number
  /** A price was set: free (`price` 0) when the hub stores `-1` or `0`, false when it stores none and shows no price. */
  priced: boolean
  currency: string
  billing_cycle: string
  expires_at: string | null
  expires_in?: number | null
  traffic_limit: number
  traffic_mode: string
  traffic_reset_day: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  month_used?: number
  month_start: string
  day_rx: number
  day_tx: number
  ipv4Ok: boolean
  ipv6Ok: boolean
  diskIo?: DiskIoMetrics
  gpuItems: GpuItem[]
  cfsmServer: Server
  cfsmPing?: LatencyWindowPoint[]
  cfsmLoss?: LatencyWindowPoint[]
  routes: RouteEntry[]
  /** Streaming / AI unlock checks (Sa3ura hub fork); null when the hub sent none. */
  unlock: UnlockInfo | null
  siteConfig?: Partial<SiteConfig> | null
  sysConfig?: SysConfig
  hostname?: string
  ip?: string
  remark?: string
}

/** Every group in use, in the order of the first node carrying it. */
export function groupsOf(nodes: Pick<Node, 'group'>[]): string[] {
  return [...new Set(nodes.map((n) => n.group ?? '').filter(Boolean))]
}

export const SPEED_WINDOW = 10 * 60_000
type Speeds = Map<string, { rx: number; tx: number }>
export const speedHistory: { at: number; speeds: Speeds }[] = []

function trimSpeeds(now: number) {
  while (speedHistory.length && speedHistory[0].at < now - SPEED_WINDOW) speedHistory.shift()
}

export function sample(nodes: Node[], at = Date.now()) {
  const speeds: Speeds = new Map()
  for (const n of nodes) {
    if (n.online && n.metrics) speeds.set(n.id, { rx: n.metrics.net_rx, tx: n.metrics.net_tx })
  }
  speedHistory.push({ at, speeds })
  trimSpeeds(at)
}

/** The throughput line of the nodes `ids`: their sum in each entry kept, with its time. */
export function throughput(ids: Iterable<string>): { at: number; rx: number; tx: number }[] {
  const wanted = [...ids]
  return speedHistory.map(({ at, speeds }) => {
    const total = { at, rx: 0, tx: 0 }
    for (const id of wanted) {
      const speed = speeds.get(id)
      if (speed) {
        total.rx += speed.rx
        total.tx += speed.tx
      }
    }
    return total
  })
}

/**
 * One node's own throughput line: only the entries that sampled it (online with
 * metrics), so an offline stretch reads as a gap rather than a drop to zero.
 */
export function nodeThroughput(id: string): { at: number; rx: number; tx: number }[] {
  const out: { at: number; rx: number; tx: number }[] = []
  for (const { at, speeds } of speedHistory) {
    const speed = speeds.get(id)
    if (speed) out.push({ at, rx: speed.rx, tx: speed.tx })
  }
  return out
}

/** Gap (ms) between two samples past which a throughput line breaks instead of bridging. */
export const SPEED_GAP = 30_000
const GRAIN = 10_000

/**
 * Averages a throughput line into 10 s bins, so a 1 s WS feed and a slow agent
 * draw at the same density. Isolated samples (a gap on both sides) pass through.
 */
export function evenGrain(history: { at: number; rx: number; tx: number }[]) {
  const out: { at: number; rx: number; tx: number }[] = []
  let bin: { key: number; at: number; rx: number; tx: number; n: number } | null = null
  const flush = () => {
    if (bin) out.push({ at: bin.at / bin.n, rx: bin.rx / bin.n, tx: bin.tx / bin.n })
    bin = null
  }
  for (let i = 0; i < history.length; i++) {
    const s = history[i]
    const next = history[i + 1]
    const prev = history[i - 1]
    const coarse = (!prev || s.at - prev.at > SPEED_GAP) && (!next || next.at - s.at > SPEED_GAP)
    if (coarse) {
      flush()
      out.push(s)
      continue
    }
    const key = Math.floor(s.at / GRAIN)
    if (bin && bin.key !== key) flush()
    bin ??= { key, at: 0, rx: 0, tx: 0, n: 0 }
    bin.at += s.at
    bin.rx += s.rx
    bin.tx += s.tx
    bin.n++
  }
  flush()
  return out
}

function same(a: unknown, b: unknown, depth = 2): boolean {
  if (Object.is(a, b)) return true
  if (!depth || typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth - 1))
}

export function reuseNodes(previous: Map<string, Node>, next: Node[]): Node[] {
  return next.map((node) => {
    const old = previous.get(node.id)
    return old && same(old, node) ? old : node
  })
}

export interface UseCfsmNodesParams {
  ready: boolean
  sites: SiteConfigEntry[]
  primaryConfig: SiteConfig | null
  openNodeId: string | null
  wsPausedByTimeout: boolean
  onAuthError: (baseUrl: string) => void
  onTurnstileError: (baseUrl: string) => void
  onWsTimeout: () => void
  /** The UI language: nodes carry carrier names in it (route labels), so a switch re-maps them. */
  lang?: string
  /** Server-rendered state. Hydration starts from these nodes without refetching. */
  initialNodes?: Node[] | null
  initialServers?: Server[] | null
}

/** Back on the homepage after a detail page open this long, the snapshot is fetched again. */
const DETAIL_STAY_RELOAD_MS = 60_000

export function useCfsmNodes({
  ready,
  sites,
  primaryConfig,
  openNodeId,
  wsPausedByTimeout,
  onAuthError,
  onTurnstileError,
  onWsTimeout,
  lang,
  initialNodes = null,
  initialServers = null
}: UseCfsmNodesParams) {
  const [nodes, setNodes] = useState<Node[] | null>(initialNodes)
  /** A message key or the server's own text: render it through `t`. */
  const [error, setError] = useState<string | null>(null)
  const [wsConnected, setWsConnected] = useState(false)
  const [lastUpdateAt, setLastUpdateAt] = useState(() => initialNodes?.reduce((latest, node) => Math.max(latest, node.last_seen * 1000), 0) ?? 0)

  const serversRef = useRef<Server[]>(initialServers ?? initialNodes?.map((node) => node.cfsmServer) ?? [])
  const previousNodesRef = useRef<Map<string, Node>>(new Map((initialNodes ?? []).map((node) => [node.id, node])))
  const wsManagerRef = useRef<CfsmWsManager | null>(null)
  const configByBaseRef = useRef<Map<string, SiteConfig | null>>(new Map())

  useEffect(() => {
    const m = new Map<string, SiteConfig | null>()
    for (const s of sites) m.set(s.baseUrl, s.config)
    configByBaseRef.current = m
  }, [sites])

  const commitServers = useCallback((rawList: Server[]) => {
    serversRef.current = rawList
    const mapped = rawList.map((s) => {
      const cfg = configByBaseRef.current.get(s._apiBase || '') ?? primaryConfig
      return serverToNode(s, cfg, cfg?.site_title)
    })
    const reused = reuseNodes(previousNodesRef.current, mapped)
    previousNodesRef.current = new Map(reused.map((n) => [n.id, n]))
    sample(reused, Date.now())
    setLastUpdateAt(reused.reduce((latest, node) => Math.max(latest, node.last_seen * 1000), 0))
    setNodes(reused)
  }, [primaryConfig])

  // Route labels are translated as servers are mapped (`extractServerRoutes`), and
  // mapping otherwise waits for the next WS push, which may never come with every
  // node down or the socket paused: map the servers already held again.
  const mappedLang = useRef(lang)
  useEffect(() => {
    if (mappedLang.current === lang) return
    mappedLang.current = lang
    if (serversRef.current.length) commitServers(serversRef.current)
  }, [lang, commitServers])

  const loadSnapshot = useCallback(async () => {
    if (!ready) return null
    const turnstileEnabled = Boolean(primaryConfig?.turnstile_enabled)
    const { perBase, servers } = await fetchAllServers(turnstileEnabled, {
      onUnauthorized: onAuthError,
      onForbidden: onTurnstileError
    })
    const firstErr = perBase.find((r) => !r.data && r.error)
    if (servers.length === 0 && firstErr) {
      if (firstErr.status !== 401 && firstErr.status !== 403) {
        setError(firstErr.corsError ? tk('跨域请求被拒绝，请在 Worker 配置 CORS_ALLOWED_ORIGINS') : firstErr.error || tk('加载节点列表失败'))
      }
      return null
    }
    setError(null)
    const prevByKey = new Map(serversRef.current.map((s) => [`${s._apiBase || ''}\0${s.id}`, s]))
    const nextServers = servers.map((s) => {
      const previous = prevByKey.get(`${s._apiBase || ''}\0${s.id}`)
      if (previous) {
        const previousSeen = Number(previous.last_seen_ts || 0)
        const freshSeen = Number(s.last_seen_ts || 0)
        if (previousSeen > 0 && freshSeen < previousSeen) return previous
      }
      return preserveLiveLatencyWindow(previous, s)
    })
    commitServers(nextServers)
    return nextServers
  }, [ready, primaryConfig, onAuthError, onTurnstileError, commitServers])

  // The manager is built once and keeps its callbacks, so they read the latest
  // versions from here rather than the ones in scope when it was built.
  const latest = useRef({ commitServers, loadSnapshot, onWsTimeout })
  latest.current = { commitServers, loadSnapshot, onWsTimeout }

  const startWsForServers = useCallback((list: Server[], singleNodeId: string | null) => {
    if (!ready || wsPausedByTimeout) return
    if (!wsManagerRef.current) {
      wsManagerRef.current = new CfsmWsManager({
        onBatchFlush: (baseUrl, latestByServerId) => {
          // Pushes are live (the hub sends no backlog over the socket), so a flush
          // marks its servers as heard from now, within the 1 s throttle.
          const receivedAt = Date.now()
          let changed = false
          const updated = serversRef.current.map((s) => {
            if ((s._apiBase || '') !== baseUrl) return s
            const patch = latestByServerId.get(s.id)
            if (!patch) return s
            changed = true
            return mergeServerMetrics(s, patch, receivedAt)
          })
          if (changed) latest.current.commitServers(updated)
        },
        onTimeoutReached: () => {
          latest.current.onWsTimeout()
        },
        onVisibilityRestored: () => {
          void latest.current.loadSnapshot()
        },
        onStatusChange: (conn) => setWsConnected(conn)
      })
    }

    const timeoutMinutes = Number(primaryConfig?.frontend_ws_timeout_minutes ?? 0)
    const multi = new Set(list.map((server) => server._apiBase || '')).size > 1
    if (singleNodeId) {
      const targetServer = list.find((s) => (s._uid || s.id) === singleNodeId || s.id === singleNodeId)
      if (targetServer) {
        wsManagerRef.current.start(
          [
            {
              baseUrl: targetServer._apiBase || '',
              scope: 'single',
              ids: [targetServer.id],
              serverId: targetServer.id,
              multi
            }
          ],
          timeoutMinutes
        )
        return
      }
    }

    const grouped = new Map<string, string[]>()
    for (const s of list) {
      const base = s._apiBase || ''
      const arr = grouped.get(base) || []
      arr.push(s.id)
      grouped.set(base, arr)
    }
    const targets = Array.from(grouped.entries()).map(([baseUrl, ids]) => ({
      baseUrl,
      scope: 'all' as const,
      ids,
      multi
    }))
    if (targets.length > 0) {
      wsManagerRef.current.start(targets, timeoutMinutes)
    }
  }, [ready, wsPausedByTimeout, primaryConfig])

  // A route change only moves the WS subscription between the homepage (`all`)
  // and one node: the servers held stay, and the detail page fetches its own
  // `/api/server`. Coming home after a long stay on a detail page, during which
  // the other nodes got no pushes, reloads the snapshot as any other change does.
  const lastRun = useRef<{ load: typeof loadSnapshot; start: typeof startWsForServers; at: number } | null>(null)
  useEffect(() => {
    if (!ready) {
      lastRun.current = null
      wsManagerRef.current?.stop()
      return
    }
    if (initialNodes) {
      startWsForServers(initialServers ?? initialNodes.map((node) => node.cfsmServer), openNodeId)
      return () => wsManagerRef.current?.stop()
    }
    const prev = lastRun.current
    const now = Date.now()
    lastRun.current = { load: loadSnapshot, start: startWsForServers, at: now }
    const routeOnly = prev !== null && prev.load === loadSnapshot && prev.start === startWsForServers
    if (routeOnly && serversRef.current.length > 0 && (openNodeId !== null || now - prev.at < DETAIL_STAY_RELOAD_MS)) {
      startWsForServers(serversRef.current, openNodeId)
      return () => wsManagerRef.current?.stop()
    }
    let cancelled = false
    void (async () => {
      const loaded = await loadSnapshot()
      if (!cancelled && loaded) {
        startWsForServers(loaded, openNodeId)
      }
    })()
    return () => {
      cancelled = true
      wsManagerRef.current?.stop()
    }
  }, [ready, openNodeId, loadSnapshot, startWsForServers])

  // If user opens a direct link #/server/<id> and it needs fresh server detail metadata, fetch /api/server once on route open
  useEffect(() => {
    if (!ready || !openNodeId || initialNodes) return
    const existing = serversRef.current.find((s) => (s._uid || s.id) === openNodeId || s.id === openNodeId)
    if (!existing) return
    let cancelled = false
    const turnstileEnabled = Boolean(primaryConfig?.turnstile_enabled)
    void fetchServerDetail(existing.id, existing._apiBase || '', turnstileEnabled, {
      onUnauthorized: onAuthError,
      onForbidden: onTurnstileError
    }).then((res) => {
      if (cancelled || !res.data) return
      const fresh = res.data
      const updated = serversRef.current.map((s) => {
        if ((s._uid || s.id) !== (existing._uid || existing.id)) return s
        return mergeServerMetrics(s, fresh)
      })
      commitServers(updated)
    })
    return () => {
      cancelled = true
    }
  }, [ready, openNodeId, primaryConfig, onAuthError, onTurnstileError, commitServers])

  const resumeWs = useCallback(() => {
    wsManagerRef.current?.resumeAfterTimeout()
  }, [])

  const reloadNow = useCallback(async () => {
    const loaded = await loadSnapshot()
    if (loaded) startWsForServers(loaded, openNodeId)
  }, [loadSnapshot, startWsForServers, openNodeId])

  return { nodes, error, wsConnected, lastUpdateAt, resumeWs, reloadNow }
}
