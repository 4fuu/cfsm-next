import { hydrate } from 'react-dom/client'

import App, { type PortInitial } from './App.tsx'
import { mapHistoryToGlyphscape, serverToNode } from './lib/cfsmAdapter.ts'
import { loadLocale, setLang } from './lib/i18n.ts'
import { liveServerToServer } from './lib/live.ts'
import { getInitialInjectedLogo } from './lib/siteLogo.ts'
import type { HydrationState } from '../document.tsx'

getInitialInjectedLogo()

const root = document.getElementById('root')
const initialElement = document.getElementById('cfsm-initial')
if (root && initialElement?.textContent) {
  const state = JSON.parse(initialElement.textContent) as HydrationState
  await loadLocale(state.lang)
  setLang(state.lang)
  const nodes = state.servers.map((live) => {
    const server = liveServerToServer(live)
    return serverToNode(server, state.config, state.config.site_title, state.now)
  })
  const selected = state.route.id === null ? undefined : nodes.find((node) => node.id === state.route.id || node.rawId === state.route.id)
  const initial: PortInitial = {
    config: state.config,
    nodes,
    route: state.route,
    history: state.history && selected ? mapHistoryToGlyphscape(state.history.rows, selected, state.config) : undefined,
    hours: state.history?.hours,
    now: state.now,
    lang: state.lang,
  }
  hydrate(<App initial={initial} />, root)
}
