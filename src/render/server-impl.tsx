import { renderToStringAsync } from 'preact-render-to-string'

import App, { type PortInitial } from './glyphscape/App.tsx'
import { historyResponseToRows } from './glyphscape/lib/cfsmApi.ts'
import { mapHistoryToGlyphscape, serverToNode } from './glyphscape/lib/cfsmAdapter.ts'
import { registerLocale, resolveLang, type Lang } from './glyphscape/lib/i18n.ts'
import { liveServerToServer } from './glyphscape/lib/live.ts'
import en from './glyphscape/locales/en.ts'
import zhTW from './glyphscape/locales/zh-TW.ts'
import type { HistoryMetricRow, SiteConfig } from './glyphscape/types/cfsm.ts'
import { renderDocument, type DocumentRoute, type HydrationState } from './document.tsx'
import type { HistoryResponse, LiveServer } from '../shared/types.ts'

registerLocale('en', en)
registerLocale('zh-TW', zhTW)

function acceptedLanguages(request: Request): string[] {
  return (request.headers.get('accept-language') ?? '').split(',').map((item) => item.split(';')[0]?.trim() ?? '').filter(Boolean)
}

export function requestedLang(request: Request, siteDefault: unknown): Lang {
  const url = new URL(request.url)
  const explicit = url.searchParams.get('lang') ?? url.searchParams.get('language')
  return resolveLang(explicit, siteDefault, acceptedLanguages(request))
}

export interface StatusRenderOptions {
  config: SiteConfig
  servers: LiveServer[]
  now: number
  lang: Lang
  route: DocumentRoute
  history?: HistoryResponse
  css: string
}

export async function renderStatusPage({ config, servers, now, lang, route, history, css }: StatusRenderOptions): Promise<string> {
  const nodes = servers.map((live) => {
    const server = liveServerToServer(live)
    return serverToNode(server, config, config.site_title, now)
  })
  const selected = route.id === null ? undefined : nodes.find((node) => node.id === route.id || node.rawId === route.id)
  let rows: HistoryMetricRow[] | undefined
  let mappedHistory: PortInitial['history']
  if (history && selected) {
    rows = historyResponseToRows(history)
    mappedHistory = mapHistoryToGlyphscape(rows, selected, config)
  }
  const initial: PortInitial = {
    config,
    nodes,
    route,
    history: mappedHistory,
    hours: history?.hours,
    now,
    lang,
  }
  const state: HydrationState = {
    config,
    servers,
    route,
    ...(history && rows ? { history: { hours: history.hours, rows } } : {}),
    now,
    lang,
  }
  const html = await renderToStringAsync(<App initial={initial} />)
  const title = selected ? `${selected.name} · ${config.site_title || 'CF Server Monitor'}` : config.site_title || 'CF Server Monitor'
  return renderDocument({ html, state, css, title })
}

