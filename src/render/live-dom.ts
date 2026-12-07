import type { LiveServer } from '../shared/types.ts'
import type { HydrationState } from './document.tsx'

type LiveFrame =
  | { type: 'hello'; ts?: number }
  | { type: 'subscribed'; scope?: string; count?: number }
  | { type: 'snapshot' | 'tick'; ts?: number; servers: LiveServer[] }
  | { type: 'batchUpdate'; updates?: Array<{ serverId: string; samples: Array<{ ts: number; data?: Record<string, unknown>; payload?: Record<string, unknown>; metrics?: Record<string, unknown> }> }> }
  | { type: 'presence'; servers?: Array<{ id: string; online: boolean; lastSeenTs: number }> }
  | { type: 'ping'; ts?: number }
  | { type: 'pong'; ts?: number }

const MB = 1024 * 1024
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
const number = (value: unknown, fallback = 0) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}
const unitOf = (value: number) => Math.min(Math.floor(Math.log(value) / Math.log(1024)), UNITS.length - 1)
const bytes = (value: number, digits?: number) => {
  if (!value || value < 1) return '0 B'
  const index = unitOf(value)
  const scaled = value / 1024 ** index
  return `${scaled.toFixed(index === 0 ? 0 : digits ?? (scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2))} ${UNITS[index]}`
}
const rate = (value: number) => `${bytes(value, 1)}/s`
const pair = (used: number, total: number) => {
  if (used > 0 && total > 0 && unitOf(used) === unitOf(total)) {
    const index = unitOf(total)
    const format = (part: number) => (part / 1024 ** index).toFixed(index === 0 ? 0 : 2)
    return `${format(used)} / ${format(total)} ${UNITS[index]}`
  }
  return `${bytes(used)} / ${bytes(total)}`
}
const pct = (value: number) => `${value < 10 ? value.toFixed(1) : value.toFixed(0)}\u00a0%`
const trafficLimit = (value: unknown) => {
  const match = String(value ?? '').trim().match(/^([\d.]+)\s*(TB|GB|MB|KB|T|G|M|K)?$/i)
  if (!match) return 0
  const unit = (match[2] || 'GB').toUpperCase()
  const scale = unit.startsWith('T') ? 1024 ** 4 : unit.startsWith('G') ? 1024 ** 3 : unit.startsWith('M') ? 1024 ** 2 : 1024
  return number(match[1]) * scale
}
const ping = (value: unknown, timeout: string) => value === false || value === undefined || value === '' ? '—' : value === null ? timeout : `${Math.round(number(value))} ms`
const deployed = (server: LiveServer) => number(server.cpu_cores) > 0 || number(server.ram_total) > 0 || number(server.disk_total) > 0
const threshold = (server: LiveServer) => Math.max(6 * 60_000, 3 * number(server.report_interval, 60) * 1000)

const setText = (root: ParentNode, key: string, value: string) => {
  for (const element of root.querySelectorAll<HTMLElement>(`[data-live="${key}"]`)) {
    if (element.textContent !== value) element.textContent = value
  }
}
const setBar = (root: ParentNode, key: string, value: number | null) => {
  const filled = value === null ? 0 : Math.min(100, Math.max(0, value))
  for (const element of root.querySelectorAll<HTMLElement>(`[data-live-bar="${key}"]`)) {
    element.style.transform = `translateX(${filled - 100}%)`
  }
}

export interface LiveController {
  servers: () => LiveServer[]
  close: () => void
}

export function startLiveUpdates(initial: HydrationState): LiveController {
  const byId = new Map(initial.servers.map((server) => [server.id, server]))
  const text = (key: string) => initial.lang === 'zh' ? key : initial.locale?.[key] ?? key
  const root = document.getElementById('root') ?? document
  let socket: WebSocket | null = null
  let stopped = false
  let suspended = false
  let reconnectAttempt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined
  let lastFrameAt = Date.now()
  let patchFrame = 0
  let lastPatchAt = 0

  const online = (server: LiveServer) => {
    const seen = number(server.last_seen_ts)
    return seen > 0 && Date.now() - seen <= threshold(server)
  }
  const patchServer = (server: LiveServer) => {
    const card = root.querySelector<HTMLElement>(`[data-node="${CSS.escape(server.id)}"]`)
    const isOnline = online(server)
    if (card) {
      card.dataset.online = String(isOnline)
      card.dataset.stale = String(!isOnline && deployed(server))
      setText(card, 'status-word', isOnline ? text('在线') : deployed(server) ? text('离线') : text('未接入'))
      const cpu = Math.min(100, Math.max(0, number(server.cpu)))
      setText(card, 'cpu', pct(cpu))
      setText(card, 'load', server.load_avg ? `${text('负载')} ${server.load_avg}` : '—')
      const memPct = number(server.ram_total) > 0 ? number(server.ram_used) / number(server.ram_total) * 100 : 0
      const diskPct = number(server.disk_total) > 0 ? number(server.disk_used) / number(server.disk_total) * 100 : 0
      const monthUsed = number(server.net_rx_monthly) + number(server.net_tx_monthly)
      setText(card, 'mem', pct(memPct))
      setText(card, 'mem-pair', pair(number(server.ram_used) * MB, number(server.ram_total) * MB))
      setText(card, 'disk', pct(diskPct))
      setText(card, 'disk-pair', pair(number(server.disk_used) * MB, number(server.disk_total) * MB))
      setText(card, 'net-rx', rate(number(server.net_in_speed)))
      setText(card, 'net-tx', rate(number(server.net_out_speed)))
      setText(card, 'total-rx', bytes(number(server.net_rx)))
      setText(card, 'total-tx', bytes(number(server.net_tx)))
      setBar(card, 'cpu', cpu)
      setBar(card, 'mem', memPct)
      setBar(card, 'disk', diskPct)
      for (const key of ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4']) {
        setText(card, `ping-${key}`, ping(server[`ping_${key}` as keyof LiveServer], text('超时')))
      }
      if (card.querySelector('[data-live="traffic"]')) {
        const limit = trafficLimit(server.traffic_limit)
        const trafficPct = limit > 0 ? monthUsed / limit * 100 : 0
        setText(card, 'traffic', limit > 0 ? pct(trafficPct) : text('不限'))
        setText(card, 'traffic-foot', limit > 0 ? pair(monthUsed, limit) : `${bytes(monthUsed)} · ${text('不限')}`)
        setBar(card, 'traffic', limit > 0 ? trafficPct : null)
      }
      if (card.querySelector('[data-live="connections"]')) {
        setText(card, 'connections', `${number(server.tcp_conn)} / ${number(server.udp_conn)}`)
        setText(card, 'connections-foot', `${text('进程')} ${number(server.processes)}`)
      }
    }
  }
  const patchHero = () => {
    const servers = [...byId.values()]
    const visible = servers.filter((server) => server.is_hidden !== '1')
    const onlineServers = visible.filter(online)
    setText(root, 'hero-online', String(onlineServers.length))
    const rx = rate(onlineServers.reduce((sum, server) => sum + number(server.net_in_speed), 0))
    const tx = rate(onlineServers.reduce((sum, server) => sum + number(server.net_out_speed), 0))
    setText(root, 'hero-rx', rx.slice(0, rx.lastIndexOf(' ')))
    setText(root, 'hero-tx', tx.slice(0, tx.lastIndexOf(' ')))
  }
  const schedulePatch = (immediate = false) => {
    if (stopped) return
    if (patchFrame) cancelAnimationFrame(patchFrame)
    const run = () => {
      patchFrame = 0
      lastPatchAt = Date.now()
      for (const server of byId.values()) patchServer(server)
      patchHero()
    }
    if (immediate || Date.now() - lastPatchAt > 250) run()
    else patchFrame = requestAnimationFrame(run)
  }
  const mergeSample = (server: LiveServer, sample: { ts: number; data?: Record<string, unknown>; payload?: Record<string, unknown>; metrics?: Record<string, unknown> }) => {
    const patch = sample.data ?? sample.payload ?? sample.metrics
    if (!patch) return server
    const previousSeen = number(server.last_seen_ts)
    const seen = number(patch.last_seen_ts)
    if (previousSeen > 0 && seen < previousSeen && (seen > 0 || patch.is_online === false)) return server
    return { ...server, ...patch, last_updated: number(patch.last_updated, sample.ts), last_seen_ts: number(patch.last_seen_ts, previousSeen) } as LiveServer
  }
  const sendActivity = (active: boolean) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'activity', active }))
  }
  const subscribe = () => {
    if (socket?.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify({ type: 'subscribe', scope: 'all', ids: initial.servers.map((server) => server.id) }))
    sendActivity(typeof document === 'undefined' || document.visibilityState !== 'hidden')
  }
  const connect = () => {
    if (stopped || suspended || typeof WebSocket === 'undefined') return
    if (socket && socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) return
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onclose = null
      socket.onerror = null
      try { socket.close() } catch { /* already closed */ }
    }
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(`${protocol}//${location.host}/api/ws`)
    socket = ws
    ws.onopen = () => {
      if (socket !== ws) return
      reconnectAttempt = 0
      lastFrameAt = Date.now()
      subscribe()
    }
    ws.onmessage = (event) => {
      if (socket !== ws) return
      lastFrameAt = Date.now()
      let frame: LiveFrame
      try { frame = JSON.parse(String(event.data)) as LiveFrame } catch { return }
      if (frame.type === 'hello') {
        subscribe()
        return
      }
      if (frame.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }))
        return
      }
      if (frame.type === 'snapshot' || frame.type === 'tick') {
        for (const server of frame.servers ?? []) {
          const previous = byId.get(server.id)
          const previousSeen = Number(previous?.last_seen_ts || 0)
          const seen = Number(server.last_seen_ts || 0)
          if (previousSeen > 0 && seen < previousSeen) continue
          byId.set(server.id, server)
        }
        schedulePatch(true)
        return
      }
      if (frame.type === 'batchUpdate') {
        for (const update of frame.updates ?? []) {
          let server = byId.get(update.serverId)
          if (!server) continue
          for (const sample of update.samples ?? []) server = mergeSample(server, sample)
          byId.set(update.serverId, server)
        }
        schedulePatch()
        return
      }
      if (frame.type === 'presence') {
        for (const update of frame.servers ?? []) {
          const server = byId.get(update.id)
          if (!server) continue
          const previousSeen = number(server.last_seen_ts)
          const seen = number(update.lastSeenTs)
          if (previousSeen > 0 && seen < previousSeen) continue
          byId.set(update.id, { ...server, is_online: update.online, last_seen_ts: update.lastSeenTs })
        }
        schedulePatch(true)
      }
    }
    ws.onclose = () => {
      if (socket !== ws) return
      socket = null
      if (stopped || suspended) return
      reconnectAttempt += 1
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(reconnectAttempt - 1, 5))
      reconnectTimer = setTimeout(connect, Math.floor(delay * (0.5 + Math.random())))
    }
    ws.onerror = () => {
      if (socket === ws) ws.close()
    }
  }

  const recover = () => {
    if (stopped || suspended || document.visibilityState === 'hidden') return
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    sendActivity(true)
    connect()
    subscribe()
  }
  const suspend = () => {
    if (stopped || suspended) return
    suspended = true
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    sendActivity(false)
    socket?.close()
    socket = null
  }
  const resume = () => {
    if (stopped) return
    suspended = false
    recover()
  }
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') sendActivity(false)
    else resume()
  }
  const onRecovery = () => resume()
  const onPageshow = () => resume()
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', suspend)
  window.addEventListener('pageshow', onPageshow)
  window.addEventListener('focus', onRecovery)
  window.addEventListener('online', onRecovery)
  const lifecycleDocument = document as unknown as EventTarget
  lifecycleDocument.addEventListener('freeze', suspend)
  lifecycleDocument.addEventListener('resume', resume)
  heartbeatTimer = setInterval(() => {
    if (suspended) {
      if (document.visibilityState !== 'hidden') resume()
      return
    }
    if (document.visibilityState !== 'hidden' && Date.now() - lastFrameAt > 12_000) {
      socket?.close()
      connect()
      return
    }
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping', ts: Date.now() }))
  }, 5000)

  for (const server of byId.values()) patchServer(server)
  patchHero()
  connect()

  return {
    servers: () => [...byId.values()],
    close: () => {
      stopped = true
      socket?.close()
      if (reconnectTimer) clearTimeout(reconnectTimer)
      if (heartbeatTimer) clearInterval(heartbeatTimer)
      if (patchFrame) cancelAnimationFrame(patchFrame)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', onPageshow)
      window.removeEventListener('focus', onRecovery)
      window.removeEventListener('online', onRecovery)
      const lifecycleDocument = document as unknown as EventTarget
      lifecycleDocument.removeEventListener('freeze', suspend)
      lifecycleDocument.removeEventListener('resume', resume)
    },
  }
}
