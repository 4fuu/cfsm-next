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

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(`${protocol}//${window.location.host}/api/ws`)
      socket.addEventListener('open', () => {
        attempt = 0
        socket?.send(JSON.stringify({ type: 'subscribe', scope: 'all' }))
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

    connect()
    return () => {
      stopped = true
      if (retry) clearTimeout(retry)
      socket?.close()
    }
  }, [enabled])

  return servers
}
