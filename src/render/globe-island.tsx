import { render } from 'preact'

import { Globe, type Marker } from './glyphscape/components/Globe.tsx'
import { registerLocale, setLang } from './glyphscape/lib/i18n.ts'
import type { HydrationState } from './document.tsx'

export async function mountGlobeIsland(): Promise<void> {
  const root = document.getElementById('globe-root')
  if (!root || !root.dataset.markers || root.dataset.globeMounted === 'true') return
  const initialElement = document.getElementById('cfsm-initial')
  if (initialElement?.textContent) {
    const initial = JSON.parse(initialElement.textContent) as HydrationState
    if (initial.locale) registerLocale(initial.lang, initial.locale)
    setLang(initial.lang)
  }
  const markers = JSON.parse(root.dataset.markers) as Marker[]
  root.classList.add('relative')
  root.removeAttribute('aria-hidden')
  root.dataset.globeMounted = 'true'
  const mount = document.createElement('div')
  mount.style.position = 'absolute'
  mount.style.inset = '0'
  root.append(mount)
  render(<Globe markers={markers} selected={null} onPick={(code) => {
    document.dispatchEvent(new CustomEvent('cfsm:region', { detail: code }))
  }} />, mount)
}
