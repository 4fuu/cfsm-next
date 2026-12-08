import type { HubFrame } from '../../../shared/types.ts'
import type { LatencyWindowPoint, Server, SysConfig, WsMessage, WsSample } from '@/types/cfsm'
import { isProbeHiddenValue } from './cfsmAdapter'
import { getWsUrl, isSameOrigin } from './cfsmConfig'
import { getJwtToken } from './cfsmHttp'
import { liveServerToServer } from './live'

const LIVE_WINDOW_LIMIT = 24

const WINDOW_PROBE_FIELDS: ReadonlyArray<{
  windowKey: keyof Omit<LatencyWindowPoint, 'ts'>
  pingField: keyof Server
  lossField: keyof Server
}> = [
  { windowKey: 'ct', pingField: 'ping_ct', lossField: 'loss_ct' },
  { windowKey: 'cu', pingField: 'ping_cu', lossField: 'loss_cu' },
  { windowKey: 'cm', pingField: 'ping_cm', lossField: 'loss_cm' },
  { windowKey: 'bd', pingField: 'ping_bd', lossField: 'loss_bd' },
  { windowKey: 'node_1', pingField: 'ping_node_1', lossField: 'loss_node_1' },
  { windowKey: 'node_2', pingField: 'ping_node_2', lossField: 'loss_node_2' },
  { windowKey: 'node_3', pingField: 'ping_node_3', lossField: 'loss_node_3' },
  { windowKey: 'node_4', pingField: 'ping_node_4', lossField: 'loss_node_4' },
]

type ProbeValue = number | null | false | undefined

function normalizeTsMs(raw: unknown): number {
  const n = Number(raw || 0)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n < 1e12 ? n * 1000 : n
}

function appendMetricWindowPoint(
  existingServer: Server,
  sampleData: Partial<Server>,
  ts: number,
  windowProp: 'ping' | 'loss',
  fieldProp: 'pingField' | 'lossField',
): LatencyWindowPoint[] | undefined {
  const hasUpdate = WINDOW_PROBE_FIELDS.some((entry) => sampleData[entry[fieldProp]] !== undefined)
  const existingWindow = existingServer[windowProp]
  if (!hasUpdate) return existingWindow

  const tsMs = normalizeTsMs(ts) || Date.now()
  let base = Array.isArray(existingWindow) ? existingWindow : []
  if (base.length === 0) {
    const seedTs = normalizeTsMs(existingServer.last_updated || existingServer.timestamp)
    if (seedTs > 0 && seedTs < tsMs) {
      const hasSeedVal = WINDOW_PROBE_FIELDS.some(
        (entry) => !isProbeHiddenValue(existingServer[entry[fieldProp]] as ProbeValue),
      )
      if (hasSeedVal) {
        const seedPt: LatencyWindowPoint = { ts: seedTs }
        for (const entry of WINDOW_PROBE_FIELDS) {
          const val = existingServer[entry[fieldProp]] as ProbeValue
          if (!isProbeHiddenValue(val)) {
            seedPt[entry.windowKey] = val as number | null
          }
        }
        base = [seedPt]
      }
    }
  }

  const lastTs = base.length ? normalizeTsMs(base[base.length - 1].ts) : 0
  if (tsMs <= lastTs && base.length > 0) {
    const updated = [...base]
    const last = { ...updated[updated.length - 1] }
    for (const entry of WINDOW_PROBE_FIELDS) {
      const val = sampleData[entry[fieldProp]] as ProbeValue
      if (val !== undefined) {
        last[entry.windowKey] = val as number | null | false
      }
    }
    updated[updated.length - 1] = last
    return updated
  }

  const nextPt: LatencyWindowPoint = { ts: tsMs }
  for (const entry of WINDOW_PROBE_FIELDS) {
    const sampleVal = sampleData[entry[fieldProp]] as ProbeValue
    if (sampleVal !== undefined) {
      nextPt[entry.windowKey] = sampleVal as number | null | false
    } else {
      const prevVal = existingServer[entry[fieldProp]] as ProbeValue
      if (!isProbeHiddenValue(prevVal)) {
        nextPt[entry.windowKey] = prevVal as number | null
      }
    }
  }
  return [...base, nextPt].slice(-LIVE_WINDOW_LIMIT)
}

/**
 * Preserves accumulated live latency points across /api/servers snapshot refreshes
 * when the backend disables `show_three_net_details` and returns empty `ping`/`loss` arrays.
 */
export function preserveLiveLatencyWindow(prev: Server | undefined, fresh: Server): Server {
  if (!prev) return fresh
  const needPing = (!fresh.ping || fresh.ping.length === 0) && Boolean(prev.ping?.length)
  const needLoss = (!fresh.loss || fresh.loss.length === 0) && Boolean(prev.loss?.length)
  if (!needPing && !needLoss) return fresh

  const carried: Server = {
    ...fresh,
    ...(needPing ? { ping: prev.ping } : {}),
    ...(needLoss ? { loss: prev.loss } : {}),
  }
  const ts = normalizeTsMs(fresh.last_updated || fresh.timestamp)
  if (ts <= 0) return carried

  const patch: Partial<Server> = { timestamp: ts }
  for (const entry of WINDOW_PROBE_FIELDS) {
    if (needPing && fresh[entry.pingField] !== undefined) {
      ;(patch as Record<string, unknown>)[entry.pingField] = fresh[entry.pingField]
    }
    if (needLoss && fresh[entry.lossField] !== undefined) {
      ;(patch as Record<string, unknown>)[entry.lossField] = fresh[entry.lossField]
    }
  }
  return {
    ...carried,
    ...(needPing ? { ping: appendMetricWindowPoint(carried, patch, ts, 'ping', 'pingField') } : {}),
    ...(needLoss ? { loss: appendMetricWindowPoint(carried, patch, ts, 'loss', 'lossField') } : {}),
  }
}

/**
 * Incremental sample merge per theme-develop.md:
 * High-frequency WS samples only contain CPU/RAM/Swap/Network; report-level fields
 * (disk, gpu_info, ping_*, loss_*, processes, etc.) only arrive on the last sample.
 * Merge known fields over existing server object without clearing missing fields.
 *
 * `receivedAt` (a live WS push) becomes `last_updated`, as the hub's own frontend
 * does: a sample's `last_updated` is the agent's clock, and an agent running five
 * minutes slow would otherwise read offline while it streams. The sample's own
 * time still places its latency point.
 */
export function mergeServerMetrics(existing: Server, sampleData: Partial<Server> | undefined, receivedAt?: number): Server {
  if (!sampleData || typeof sampleData !== 'object') return existing
  const existingSeen = Number(existing.last_seen_ts || 0)
  const sampleSeen = Number(sampleData.last_seen_ts || 0)
  if (existingSeen > 0 && sampleSeen < existingSeen && sampleData.is_online === false) return existing
  const next: Server = { ...existing }
  for (const [key, value] of Object.entries(sampleData)) {
    if ((key.startsWith('route_') || key === 'unlock_meta') && (value === undefined || value === null)) {
      continue
    }
    // `/api/server` sends its own `sysConfig` holding only `long_history_points`:
    // laid over the site's from `/api/servers`, not in place of it, or the
    // show_price / show_expire / show_tf switches are lost.
    if (key === 'sysConfig') {
      if (value && typeof value === 'object') next.sysConfig = { ...existing.sysConfig, ...(value as SysConfig) }
      continue
    }
    if (key === 'latestReportUpdates') continue
    if (value !== undefined) {
      ;(next as unknown as Record<string, unknown>)[key] = value
    }
  }
  // A report-level sample (the last of each report, or `/api/server`) carries
  // `disk_used`, and `disk` only while some disk I/O figure is non-zero: one
  // without it means the I/O has stopped, not that it is unchanged.
  if ('disk_used' in sampleData && !('disk' in sampleData)) delete next.disk
  const ts = normalizeTsMs(sampleData.timestamp || sampleData.last_updated) || Date.now()
  if (receivedAt) {
    next.last_updated = receivedAt
  } else if (next.last_updated) {
    next.last_updated = normalizeTsMs(next.last_updated)
  } else if (sampleData.timestamp) {
    next.last_updated = normalizeTsMs(sampleData.timestamp)
  }
  if (!Array.isArray(sampleData.ping)) {
    next.ping = appendMetricWindowPoint(existing, sampleData, ts, 'ping', 'pingField')
  }
  if (!Array.isArray(sampleData.loss)) {
    next.loss = appendMetricWindowPoint(existing, sampleData, ts, 'loss', 'lossField')
  }
  return next
}

export function extractSamplePayload(sample: WsSample): Partial<Server> | undefined {
  return sample.data || sample.payload || sample.metrics
}

export interface WsConnectionTarget {
  baseUrl: string
  scope: 'all' | 'single'
  ids: string[]
  serverId?: string
  multi?: boolean
}

export interface WsManagerCallbacks {
  onBatchFlush: (baseUrl: string, latestByServerId: Map<string, Partial<Server>>) => void
  onTimeoutReached: () => void
  onVisibilityRestored: () => Promise<void> | void
  onStatusChange?: (connected: boolean) => void
  /** Every heartbeat, with the age of the newest frame, for the data-age watchdog. */
  onHealthTick?: (info: { lastFrameAt: number }) => void
}

const INITIAL_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 30000
const MAX_RECONNECT_ATTEMPTS = 10
const RENDER_THROTTLE_MS = 1000
const HEARTBEAT_MS = 15_000
const STALE_MS = 45_000

export class CfsmWsManager {
  private targets: WsConnectionTarget[] = []
  private sockets = new Map<string, WebSocket>()
  private reconnectTimers = new Map<string, number>()
  private attempts = new Map<string, number>()
  private sampleBuffer = new Map<string, Map<string, Partial<Server>>>()
  private lastSeen = new Map<string, number>()
  private flushFrame: number | null = null
  private flushTimer: number | null = null
  private flushPending = false
  private heartbeatTimer: number | null = null
  private recoveryTimer: number | null = null
  private lastRecoveryAt = 0
  private lastFrameAt = Date.now()
  private sessionTimeoutTimer: number | null = null
  private timeoutMinutes = 0
  private stopped = true
  private timedOutByUserLimit = false
  private suspended = false
  private callbacks: WsManagerCallbacks
  private visibilityListener: (() => void) | null = null
  private recoveryListener: (() => void) | null = null
  private suspendListener: (() => void) | null = null
  private resumeListener: (() => void) | null = null
  private pageshowListener: (() => void) | null = null

  constructor(callbacks: WsManagerCallbacks) {
    this.callbacks = callbacks
  }

  start(targets: WsConnectionTarget[], timeoutMinutes = 0) {
    this.stop()
    this.targets = targets
    this.timeoutMinutes = Math.max(0, Number(timeoutMinutes || 0))
    this.stopped = false
    this.timedOutByUserLimit = false
    this.suspended = false

    this.bindVisibilityListener()
    this.startHeartbeat()
    this.armSessionTimeout()

    for (const target of this.targets) {
      this.connectTarget(target)
    }
  }

  resumeAfterTimeout() {
    if (!this.targets.length) return
    this.timedOutByUserLimit = false
    this.stopped = false
    this.suspended = false
    this.attempts.clear()
    this.armSessionTimeout()
    for (const target of this.targets) {
      this.connectTarget(target)
    }
  }

  stop() {
    this.stopped = true
    this.unbindVisibilityListener()
    this.closeAllSockets()
    this.clearFlush()
    this.clearHeartbeat()
    this.clearSessionTimeout()
    this.clearRecoveryTimer()
    this.sampleBuffer.clear()
    this.attempts.clear()
    this.lastRecoveryAt = 0
  }

  private closeAllSockets() {
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer)
    }
    this.reconnectTimers.clear()
    for (const ws of this.sockets.values()) {
      try {
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
        ws.close()
      } catch {
        // ignore
      }
    }
    this.sockets.clear()
    this.callbacks.onStatusChange?.(false)
  }

  /** Pushes are applied as they arrive, coalesced per animation frame: a background
   *  tab pauses frames and resumes them on return, so no interval can be throttled
   *  or frozen into leaving the buffer unapplied. */
  private scheduleFlush() {
    if (this.flushPending || this.stopped) return
    this.flushPending = true
    const run = () => {
      this.flushPending = false
      if (this.flushFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.flushFrame)
      if (this.flushTimer !== null) clearTimeout(this.flushTimer)
      this.flushFrame = null
      this.flushTimer = null
      this.flush()
    }
    if (typeof requestAnimationFrame === 'function') this.flushFrame = requestAnimationFrame(run)
    // Backstop for environments without frames (and for fake clocks in tests);
    // in a browser the frame above wins and cancels this.
    this.flushTimer = window.setTimeout(run, RENDER_THROTTLE_MS)
  }

  private flush() {
    for (const [baseUrl, serverMap] of this.sampleBuffer.entries()) {
      if (serverMap.size === 0) continue
      const snapshot = new Map(serverMap)
      serverMap.clear()
      this.callbacks.onBatchFlush(baseUrl, snapshot)
    }
  }

  private clearFlush() {
    if (this.flushFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.flushFrame)
    if (this.flushTimer !== null) clearTimeout(this.flushTimer)
    this.flushFrame = null
    this.flushTimer = null
    this.flushPending = false
  }

  /** Re-assert the subscription and connections without rebuilding the manager. */
  refresh() {
    if (this.stopped || this.suspended) return
    this.ensureConnections()
    this.resubscribe()
    this.scheduleFlush()
  }

  private sendActivity(active: boolean) {
    for (const ws of this.sockets.values()) {
      if (ws.readyState !== WebSocket.OPEN) continue
      try { ws.send(JSON.stringify({ type: 'activity', active })) } catch { /* socket closed */ }
    }
  }

  private subscribeTarget(target: WsConnectionTarget, ws: WebSocket) {
    const ids = (target.scope === 'single' ? [target.serverId ?? target.ids[0]] : target.ids).filter((id): id is string => Boolean(id)).slice(0, 500)
    ws.send(JSON.stringify({ type: 'subscribe', scope: 'all', ids }))
    ws.send(JSON.stringify({ type: 'activity', active: typeof document === 'undefined' || document.visibilityState !== 'hidden' }))
  }

  private ensureConnections() {
    for (const target of this.targets) {
      const ws = this.sockets.get(target.baseUrl)
      if (ws && ws.readyState !== WebSocket.CLOSED && ws.readyState !== WebSocket.CLOSING) continue
      const timer = this.reconnectTimers.get(target.baseUrl)
      if (timer !== undefined) clearTimeout(timer)
      this.reconnectTimers.delete(target.baseUrl)
      if (ws) {
        ws.onopen = null
        ws.onmessage = null
        ws.onclose = null
        ws.onerror = null
        try { ws.close() } catch { /* already closed */ }
      }
      this.sockets.delete(target.baseUrl)
      this.connectTarget(target)
    }
  }

  private resubscribe() {
    for (const target of this.targets) {
      const ws = this.sockets.get(target.baseUrl)
      if (ws?.readyState === WebSocket.OPEN) this.subscribeTarget(target, ws)
    }
  }

  private recover() {
    if (this.stopped || this.timedOutByUserLimit || this.suspended) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    this.attempts.clear()
    this.sendActivity(true)
    this.ensureConnections()
    this.resubscribe()
    const now = Date.now()
    const refreshNow = now - this.lastRecoveryAt > 1000
    this.lastRecoveryAt = now
    if (refreshNow) void Promise.resolve(this.callbacks.onVisibilityRestored())
    this.clearRecoveryTimer()
    this.recoveryTimer = window.setTimeout(() => {
      this.recoveryTimer = null
      if (this.stopped || this.timedOutByUserLimit || this.suspended) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      this.ensureConnections()
      this.resubscribe()
      void Promise.resolve(this.callbacks.onVisibilityRestored())
    }, 3000)
  }

  private clearRecoveryTimer() {
    if (this.recoveryTimer !== null) {
      clearTimeout(this.recoveryTimer)
      this.recoveryTimer = null
    }
  }

  private startHeartbeat() {
    this.clearHeartbeat()
    this.lastFrameAt = Date.now()
    this.heartbeatTimer = window.setInterval(() => {
      if (this.suspended) {
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') this.resume()
        return
      }
      if (typeof document !== 'undefined' && document.visibilityState !== 'hidden' && Date.now() - this.lastFrameAt > STALE_MS) {
        this.closeAllSockets()
        this.recover()
        return
      }
      for (const ws of this.sockets.values()) {
        try { ws.send(JSON.stringify({ type: 'ping', ts: Date.now() })) } catch { /* socket closed */ }
      }
      this.callbacks.onHealthTick?.({ lastFrameAt: this.lastFrameAt })
    }, HEARTBEAT_MS)
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private armSessionTimeout() {
    this.clearSessionTimeout()
    if (this.timeoutMinutes <= 0 || typeof window === 'undefined') return
    this.sessionTimeoutTimer = window.setTimeout(() => {
      this.timedOutByUserLimit = true
      this.closeAllSockets()
      this.callbacks.onTimeoutReached()
    }, this.timeoutMinutes * 60 * 1000)
  }

  private clearSessionTimeout() {
    if (this.sessionTimeoutTimer !== null) {
      clearTimeout(this.sessionTimeoutTimer)
      this.sessionTimeoutTimer = null
    }
  }

  private suspend() {
    if (this.stopped || this.suspended) return
    this.suspended = true
    this.clearRecoveryTimer()
    this.sendActivity(false)
    this.closeAllSockets()
  }

  private resume() {
    if (this.stopped || this.timedOutByUserLimit) return
    this.suspended = false
    this.recover()
  }

  private bindVisibilityListener() {
    this.unbindVisibilityListener()
    if (typeof document === 'undefined') return
    this.visibilityListener = () => {
      if (this.stopped || this.timedOutByUserLimit) return
      if (document.visibilityState === 'hidden') this.sendActivity(false)
      else this.resume()
    }
    this.recoveryListener = () => this.resume()
    this.suspendListener = () => this.suspend()
    this.resumeListener = () => this.resume()
    this.pageshowListener = () => this.resume()
    document.addEventListener('visibilitychange', this.visibilityListener)
    window.addEventListener('pagehide', this.suspendListener)
    window.addEventListener('pageshow', this.pageshowListener)
    window.addEventListener('focus', this.recoveryListener)
    window.addEventListener('online', this.recoveryListener)
    const lifecycleDocument = document as unknown as EventTarget
    lifecycleDocument.addEventListener('freeze', this.suspendListener)
    lifecycleDocument.addEventListener('resume', this.resumeListener)
  }

  private unbindVisibilityListener() {
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener)
    }
    if (this.suspendListener && typeof document !== 'undefined') {
      const lifecycleDocument = document as unknown as EventTarget
      lifecycleDocument.removeEventListener('freeze', this.suspendListener)
    }
    if (this.resumeListener && typeof document !== 'undefined') {
      const lifecycleDocument = document as unknown as EventTarget
      lifecycleDocument.removeEventListener('resume', this.resumeListener)
    }
    if (typeof window !== 'undefined') {
      if (this.suspendListener) window.removeEventListener('pagehide', this.suspendListener)
      if (this.pageshowListener) window.removeEventListener('pageshow', this.pageshowListener)
      if (this.recoveryListener) {
        window.removeEventListener('focus', this.recoveryListener)
        window.removeEventListener('online', this.recoveryListener)
      }
    }
    this.visibilityListener = null
    this.recoveryListener = null
    this.suspendListener = null
    this.resumeListener = null
    this.pageshowListener = null
  }

  private connectTarget(target: WsConnectionTarget) {
    if (this.stopped || this.timedOutByUserLimit || this.suspended) return
    if (target.scope === 'all' && target.ids.length === 0) return
    if (typeof WebSocket === 'undefined') return
    const existing = this.sockets.get(target.baseUrl)
    if (existing && existing.readyState !== WebSocket.CLOSED && existing.readyState !== WebSocket.CLOSING) return

    const subscribeParam = target.scope === 'single' ? target.serverId : 'all'
    const token = !isSameOrigin(target.baseUrl) ? getJwtToken() : ''
    const wsUrl = getWsUrl(target.baseUrl, {
      subscribe: subscribeParam,
      token: token || undefined
    })

    const ws = new WebSocket(wsUrl)
    this.sockets.set(target.baseUrl, ws)

    const subscribe = () => this.subscribeTarget(target, ws)

    ws.onopen = () => {
      this.attempts.set(target.baseUrl, 0)
      this.callbacks.onStatusChange?.(true)
      subscribe()
    }

    ws.onmessage = (ev) => {
      this.lastFrameAt = Date.now()
      try {
        const msg = JSON.parse(String(ev.data)) as HubFrame | WsMessage
        if (msg.type === 'hello') {
          subscribe()
          return
        }
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }))
          return
        }
        if (msg.type === 'snapshot' || msg.type === 'tick') {
          let buf = this.sampleBuffer.get(target.baseUrl)
          if (!buf) {
            buf = new Map()
            this.sampleBuffer.set(target.baseUrl, buf)
          }
          for (const live of msg.servers) {
            const key = `${target.baseUrl}\0${live.id}`
            const seen = Number(live.last_seen_ts || 0)
            const previousSeen = this.lastSeen.get(key) || 0
            if (previousSeen > 0 && seen < previousSeen) continue
            if (seen > 0) this.lastSeen.set(key, seen)
            const mapped = liveServerToServer(live)
            mapped._apiBase = target.baseUrl
            mapped._uid = target.multi ? `${target.baseUrl}::${live.id}` : live.id
            buf.set(live.id, mapped)
          }
          this.scheduleFlush()
          return
        }
        if (msg.type === 'batchUpdate' && Array.isArray(msg.updates)) {
          let buf = this.sampleBuffer.get(target.baseUrl)
          if (!buf) {
            buf = new Map()
            this.sampleBuffer.set(target.baseUrl, buf)
          }
          for (const upd of msg.updates) {
            if (!upd.serverId || !Array.isArray(upd.samples)) continue
            for (const s of upd.samples) {
              const payload = extractSamplePayload(s)
              if (!payload) continue
              const withTs = !payload.timestamp && s.ts ? { ...payload, timestamp: s.ts } : payload
              const seen = Number(withTs.last_seen_ts || 0)
              const key = `${target.baseUrl}\0${upd.serverId}`
              const previousSeen = this.lastSeen.get(key) || 0
              if (previousSeen > 0 && seen < previousSeen && (seen > 0 || withTs.is_online === false)) continue
              if (seen > 0) this.lastSeen.set(key, Math.max(previousSeen, seen))
              const prev = buf.get(upd.serverId)
              buf.set(upd.serverId, prev ? { ...prev, ...withTs } : { ...withTs })
            }
          }
        }
        if (msg.type === 'presence' && Array.isArray(msg.servers)) {
          let buf = this.sampleBuffer.get(target.baseUrl)
          if (!buf) {
            buf = new Map()
            this.sampleBuffer.set(target.baseUrl, buf)
          }
          for (const update of msg.servers) {
            const key = `${target.baseUrl}\0${update.id}`
            const previousSeen = this.lastSeen.get(key) || 0
            if (previousSeen > 0 && Number(update.lastSeenTs || 0) < previousSeen) continue
            if (Number(update.lastSeenTs || 0) > 0) this.lastSeen.set(key, Math.max(previousSeen, Number(update.lastSeenTs)))
            const prev = buf.get(update.id)
            if (prev) buf.set(update.id, { ...prev, is_online: update.online, last_seen_ts: update.lastSeenTs })
          }
        }
        this.scheduleFlush()
      } catch {
        // ignore malformed frames
      }
    }

    ws.onclose = (ev) => {
      if (this.sockets.get(target.baseUrl) !== ws) return
      this.sockets.delete(target.baseUrl)
      this.callbacks.onStatusChange?.(this.sockets.size > 0)
      if (this.stopped || this.timedOutByUserLimit || this.suspended) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (ev.code === 1008) return

      const attempt = (this.attempts.get(target.baseUrl) || 0) + 1
      if (attempt > MAX_RECONNECT_ATTEMPTS) return
      this.attempts.set(target.baseUrl, attempt)
      const delay = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * Math.pow(2, attempt - 1))
      const timer = window.setTimeout(() => {
        this.reconnectTimers.delete(target.baseUrl)
        this.connectTarget(target)
      }, Math.floor(delay * (0.5 + Math.random())))
      this.reconnectTimers.set(target.baseUrl, timer)
    }

    ws.onerror = () => {
      // onclose handles reconnect
    }
  }
}
