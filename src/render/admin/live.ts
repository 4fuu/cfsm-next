import { useEffect, useState } from 'react'

import type { HubFrame, LiveServer } from '../../shared/types.ts'

function isHubFrame(value: unknown): value is HubFrame {
  return value !== null && typeof value === 'object' && 'type' in value
}

export function useLiveServers(enabled: boolean, initial: LiveServer[]): LiveServer[] {
  const [servers, setServers] = useState(initial)

  useEffect(() => setServers(initial), [initial])

  useEffect(() => {
    if (!enabled) return
    let socket: WebSocket | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    let attempt = 0

    // A console left in a background tab must not keep every agent at the fast reporting cadence.
    const sendActivity = () => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'activity', active: document.visibilityState !== 'hidden' }))
      }
    }

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(`${protocol}//${window.location.host}/api/ws`)
      socket.addEventListener('open', () => {
        attempt = 0
        socket?.send(JSON.stringify({ type: 'subscribe', scope: 'all' }))
        sendActivity()
      })
      socket.addEventListener('message', event => {
        let frame: HubFrame
        try {
          const parsed: unknown = JSON.parse(String(event.data))
          if (!isHubFrame(parsed)) return
          frame = parsed
        } catch {
          return
        }
        if (frame.type === 'snapshot') {
          setServers(frame.servers)
        } else if (frame.type === 'tick') {
          setServers(current => {
            const next = new Map(current.map(server => [server.id, server]))
            for (const server of frame.servers) next.set(server.id, server)
            return [...next.values()]
          })
        } else if (frame.type === 'batchUpdate') {
          setServers(current => {
            const next = new Map(current.map(server => [server.id, server]))
            for (const update of frame.updates) {
              const previous = next.get(update.serverId)
              if (!previous) continue
              let merged = previous
              for (const sample of update.samples) {
                merged = {
                  ...merged,
                  ...sample.data as Partial<LiveServer>,
                  last_updated: Number(sample.data.last_updated ?? sample.ts),
                  last_seen_ts: Number(sample.data.last_seen_ts ?? merged.last_seen_ts),
                  is_online: Boolean(sample.data.is_online ?? merged.is_online),
                }
              }
              next.set(update.serverId, merged)
            }
            return [...next.values()]
          })
        } else if (frame.type === 'presence') {
          setServers(current => {
            const next = new Map(current.map(server => [server.id, server]))
            for (const update of frame.servers) {
              const previous = next.get(update.id)
              if (previous) next.set(update.id, { ...previous, is_online: update.online, last_seen_ts: update.lastSeenTs })
            }
            return [...next.values()]
          })
        }
      })
      socket.addEventListener('error', () => socket?.close())
      socket.addEventListener('close', () => {
        if (stopped) return
        const delay = Math.min(30_000, 1000 * 2 ** attempt)
        attempt += 1
        retry = setTimeout(connect, delay)
      })
    }

    document.addEventListener('visibilitychange', sendActivity)
    connect()
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', sendActivity)
      if (retry) clearTimeout(retry)
      socket?.close()
    }
  }, [enabled])

  return servers
}
