import { renderToStringAsync } from 'preact-render-to-string'

import App, { type PortInitial } from './glyphscape/App.tsx'
import { maxProbeLines, preloadPingVariant } from './glyphscape/components/CardPing.tsx'
import { NodeDetail } from './glyphscape/components/NodeDetail.tsx'
import { serverToNode } from './glyphscape/lib/cfsmAdapter.ts'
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
  error?: string
  css: string
}

export async function renderStatusPage({ config, servers, now, lang, route, history, error, css }: StatusRenderOptions): Promise<string> {
  const nodes = servers.map((live) => {
    const server = liveServerToServer(live)
    return serverToNode(server, config, config.site_title, now)
  })
  const selected = route.id === null ? undefined : nodes.find((node) => node.id === route.id || node.rawId === route.id)
  const themeOptions = config.theme_options
  const emptyPingMode = !themeOptions.empty_ping_mode || themeOptions.empty_ping_mode === 'auto'
    ? (maxProbeLines(nodes, themeOptions.ping_probes ?? '') > 0 ? 'info' : 'compact')
    : themeOptions.empty_ping_mode
  await preloadPingVariant(themeOptions.ping_style ?? 'blocks', emptyPingMode)
  const initialHistory = history && selected && history.id === selected.rawId ? history : undefined
  const initial: PortInitial = {
    config,
    nodes,
    route,
    history: initialHistory,
    hours: initialHistory?.hours,
    error,
    now,
    lang,
  }
  const state: HydrationState = {
    config,
    servers,
    route,
    ...(initialHistory ? { history: initialHistory } : {}),
    ...(error ? { error } : {}),
    now,
    lang,
    ...(lang === 'en' ? { locale: en } : lang === 'zh-TW' ? { locale: zhTW } : {}),
  }
  const html = await renderToStringAsync(<App initial={initial} DetailComponent={NodeDetail} />)
  const title = selected ? `${selected.name} · ${config.site_title || 'CF Server Monitor'}` : config.site_title || 'CF Server Monitor'
  return renderDocument({ html, state, css, title, scriptPath: route.id ? '/assets/detail.js' : '/assets/app.js' })
}

