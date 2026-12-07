import type { Lang } from './glyphscape/lib/i18n.ts'
import type { HistoryResponse, LiveServer } from '../shared/types.ts'

export interface DocumentRoute {
  id: string | null
  tab: 'resources' | 'latency'
}

export interface HydrationState {
  config: import('./glyphscape/types/cfsm.ts').SiteConfig
  servers: LiveServer[]
  route: DocumentRoute
  history?: HistoryResponse
  error?: string
  now: number
  lang: Lang
  locale?: Record<string, string>
}

export interface DocumentOptions {
  html: string
  state: HydrationState
  css: string
  title: string
  scriptPath?: string
}

const ATTRIBUTE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ATTRIBUTE[character] ?? character)
}

export function escapeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function documentLang(lang: Lang): string {
  return lang === 'zh' ? 'zh-CN' : lang
}

interface ShellOptions {
  html: string
  lang: Lang
  theme: string
  title: string
  css: string
  favicon?: string
  scriptPath: string
  initialScript: string
}

function renderShell({ html, lang, theme, title, css, favicon, scriptPath, initialScript }: ShellOptions): string {
  const script = escapeHtml(scriptPath)
  const sansPreload = documentLang(lang).startsWith('zh') ? '' : '<link rel="preload" href="/fonts/geist-sans-subset.woff2" as="font" type="font/woff2" crossorigin>'
  return `<!doctype html><html lang="${documentLang(lang)}" data-theme="${escapeHtml(theme)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="apiBase" content=""><title>${escapeHtml(title)}</title><link rel="preload" href="/fonts/geist-mono-subset.woff2" as="font" type="font/woff2" crossorigin>${sansPreload}<link rel="modulepreload" href="${script}">${favicon ? `<link rel="icon" href="${escapeHtml(favicon)}">` : ''}<script>try{var r=document.documentElement,c=r.dataset.theme||"auto",t=localStorage.getItem("theme"),d=t?t==="dark":c==="dark"||(c!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);r.classList.toggle("dark",d);r.dataset.themeResolved=d?"dark":"light"}catch{}</script><style>${css}</style></head><body><div id="root">${html}</div>${initialScript}<script>requestAnimationFrame(()=>requestAnimationFrame(()=>{var s=document.createElement("script");s.type="module";s.src=${JSON.stringify(script)};document.head.append(s)}))</script></body></html>`
}

export function renderDocument({ html, state, css, title, scriptPath = '/assets/app.js' }: DocumentOptions): string {
  return renderShell({
    html,
    lang: state.lang,
    theme: state.config.theme_options.color_mode ?? 'auto',
    title,
    css,
    favicon: state.config.favicon,
    scriptPath,
    initialScript: `<script type="application/json" id="cfsm-initial">${escapeJson(state)}</script>`,
  })
}

export function renderAdminDocument({ html, state, css, title }: { html: string; state: unknown; css: string; title: string }): string {
  const page = state as { lang: Lang; siteTitle: string; settings: { preferred_theme?: string; favicon?: string; theme_options?: { color_mode?: string } } }
  return renderShell({
    html,
    lang: page.lang,
    theme: page.settings.theme_options?.color_mode ?? page.settings.preferred_theme ?? 'auto',
    title,
    css,
    favicon: page.settings.favicon,
    scriptPath: '/assets/admin.js',
    initialScript: `<script>window.__CFSM_STATE__=${escapeJson(state)}</script>`,
  })
}
