import { render } from 'preact'

import { Globe, type Marker } from './glyphscape/components/Globe.tsx'
import { registerLocale, setLang } from './glyphscape/lib/i18n.ts'
import type { HydrationState } from './document.tsx'

let drawGlobe: ((markers: Marker[], selected: string | null) => void) | null = null

export function updateGlobeIsland(markers: Marker[], selected: string | null) {
  drawGlobe?.(markers, selected)
}

export async function mountGlobeIsland(nextMarkers?: Marker[], selected: string | null = null): Promise<void> {
  const root = document.getElementById('globe-root')
  if (!root) return
  const markers = nextMarkers ?? JSON.parse(root.dataset.markers || '[]') as Marker[]
  if (root.dataset.globeMounted === 'true' && drawGlobe) {
    updateGlobeIsland(markers, selected)
    return
  }
  const initialElement = document.getElementById('cfsm-initial')
  if (initialElement?.textContent) {
    const initial = JSON.parse(initialElement.textContent) as HydrationState
    if (initial.locale) registerLocale(initial.lang, initial.locale)
    setLang(initial.lang)
  }
  root.classList.add('relative')
  root.removeAttribute('aria-hidden')
  root.dataset.globeMounted = 'true'
  const mount = document.createElement('div')
  mount.style.position = 'absolute'
  mount.style.inset = '0'
  root.append(mount)
  drawGlobe = (next, picked) => render(
    <Globe
      markers={next}
      selected={picked}
      onPick={(code) => document.dispatchEvent(new CustomEvent('cfsm:region', { detail: code }))}
    />,
    mount,
  )
  drawGlobe(markers, selected)
}
