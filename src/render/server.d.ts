import type { HistoryResponse, LiveServer } from '../shared/types.ts'
import type { SiteConfig } from './glyphscape/types/cfsm.ts'

export type RenderLang = 'zh' | 'zh-TW' | 'en'

export interface StatusRenderOptions {
  config: SiteConfig
  servers: LiveServer[]
  now: number
  lang: RenderLang
  route: { id: string | null; tab: 'resources' | 'latency' }
  history?: HistoryResponse
  error?: string
  css: string
}

export function requestedLang(request: Request, siteDefault: unknown): RenderLang
export function renderStatusPage(options: StatusRenderOptions): Promise<string>
