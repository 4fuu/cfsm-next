import type { HydrationState } from './document.tsx'
import { startLiveUpdates, type LiveController } from './live-dom.ts'

declare global {
  interface Window {
    __CFSM_LIVE__?: LiveController
  }
}

let live: LiveController | null = null
let fullLoad: Promise<void> | null = null
let fullReady = false

async function loadFullApp(detail: boolean): Promise<void> {
  if (fullReady) return
  if (fullLoad) return fullLoad
  fullLoad = (async () => {
    const initial = document.getElementById('cfsm-initial')
    if (initial && live) initial.textContent = JSON.stringify({ ...JSON.parse(initial.textContent || '{}'), servers: live.servers(), now: Date.now() } satisfies HydrationState)
    const DetailComponent = detail ? (await import('./glyphscape/components/NodeDetail.tsx')).NodeDetail : undefined
    const { hydrateStatus } = await import('./hydrate.tsx')
    await hydrateStatus(DetailComponent)
    fullReady = true
    document.documentElement.dataset.cfsmFullHydrated = 'true'
    live?.close()
    live = null
  })().catch((error) => {
    fullLoad = null
    throw error
  })
  return fullLoad
}

export async function bootstrapStatus(detail = false): Promise<void> {
  const initialElement = document.getElementById('cfsm-initial')
  if (!initialElement?.textContent) return
  const state = JSON.parse(initialElement.textContent) as HydrationState
  live = startLiveUpdates(state)
  window.__CFSM_LIVE__ = live
  document.documentElement.dataset.cfsmHydrated = 'true'

  const mountGlobe = () => {
    if (detail) return
    void import('./globe-island.tsx').then(({ mountGlobeIsland }) => mountGlobeIsland()).catch(() => {})
  }
  requestAnimationFrame(() => setTimeout(mountGlobe, 250))

  const scheduleFullLoad = () => setTimeout(() => void loadFullApp(detail).catch(() => {}), 6000)
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(scheduleFullLoad, { timeout: 8000 })
  else scheduleFullLoad()

  let replay: { x: number; y: number } | null = null
  document.addEventListener('pointerdown', (event) => {
    if (fullReady) return
    replay = { x: event.clientX, y: event.clientY }
    void loadFullApp(detail).catch(() => {}).finally(() => {
      const point = replay
      replay = null
      if (!point) return
      const target = document.elementFromPoint(point.x, point.y)
      if (target instanceof HTMLElement) target.click()
    })
  }, { capture: true, once: true })
  document.addEventListener('keydown', () => {
    if (!fullReady) void loadFullApp(detail).catch(() => {})
  }, { capture: true, once: true })
}
