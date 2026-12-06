import { hydrate } from 'react-dom/client'

import App, { type PortInitial } from './glyphscape/App.tsx'
import type { NodeDetail } from './glyphscape/components/NodeDetail.tsx'
import { serverToNode } from './glyphscape/lib/cfsmAdapter.ts'
import { loadLocale, registerLocale, setLang } from './glyphscape/lib/i18n.ts'
import { liveServerToServer } from './glyphscape/lib/live.ts'
import { getInitialInjectedLogo } from './glyphscape/lib/siteLogo.ts'
import type { HydrationState } from './document.tsx'

export async function hydrateStatus(DetailComponent?: typeof NodeDetail): Promise<void> {
  getInitialInjectedLogo()
  const root = document.getElementById('root')
  const initialElement = document.getElementById('cfsm-initial')
  if (!root || !initialElement?.textContent) return
  const state = JSON.parse(initialElement.textContent) as HydrationState
  if (state.locale) registerLocale(state.lang, state.locale)
  await loadLocale(state.lang)
  setLang(state.lang)
  const nodes = state.servers.map((live) => {
    const server = liveServerToServer(live)
    return serverToNode(server, state.config, state.config.site_title, state.now)
  })
  const initial: PortInitial = {
    config: state.config,
    nodes,
    route: state.route,
    history: state.history,
    hours: state.history?.hours,
    error: state.error,
    now: state.now,
    lang: state.lang,
  }
  hydrate(<App initial={initial} DetailComponent={DetailComponent} />, root)
  document.documentElement.dataset.cfsmHydrated = 'true'
}
