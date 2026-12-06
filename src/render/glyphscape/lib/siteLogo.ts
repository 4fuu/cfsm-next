import type { SiteConfig } from '@/types/cfsm'

export const FALLBACK_ICON_ATTR = 'data-glyphscape-icon'

const ICO_GENERIC_DATA_URL_RE = /^data:(?:application\/octet-stream)?;base64,(AAAB[\s\S]*)$/i

let cachedInitialLogo: string | null | undefined

/**
 * Normalizes favicon/logo URLs; rewrites generic binary `.ico` data URLs
 * emitted by Windows browsers (`application/octet-stream` / empty MIME) to
 * `data:image/x-icon` so both `<link>` and `<img>` decode them reliably.
 */
export function normalizeLogoHref(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  const icoMatch = ICO_GENERIC_DATA_URL_RE.exec(trimmed)
  if (icoMatch) return `data:image/x-icon;base64,${icoMatch[1]}`
  return trimmed
}

function normalizeRel(link: HTMLLinkElement): string {
  return (link.getAttribute('rel') || '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function findPrimaryIconLink(): HTMLLinkElement | null {
  if (typeof document === 'undefined') return null
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel]')) {
    const rel = normalizeRel(link)
    if (rel === 'icon' || rel === 'shortcut icon') return link
  }
  return null
}

function readDomInjectedLogo(): string | null {
  if (typeof document === 'undefined') return null
  let touchIcon: string | null = null
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel]')) {
    if (link.getAttribute(FALLBACK_ICON_ATTR) === '1') continue
    const rel = normalizeRel(link)
    const href = normalizeLogoHref(link.getAttribute('href') || '')
    if (!href) continue
    if (rel === 'icon' || rel === 'shortcut icon') return href
    if (!touchIcon && (rel === 'apple-touch-icon' || rel === 'apple-touch-icon-precomposed')) {
      touchIcon = href
    }
  }
  return touchIcon
}

/**
 * Captures any server-injected favicon/logo from `<head>` once before React
 * renders or updates `<link rel="icon">` with scene fallback icons.
 */
export function getInitialInjectedLogo(): string | null {
  if (cachedInitialLogo !== undefined) return cachedInitialLogo
  const found = readDomInjectedLogo()
  if (found || typeof document === 'undefined' || document.readyState !== 'loading') {
    cachedInitialLogo = found
  }
  return found
}

export function resetInitialInjectedLogoCache() {
  cachedInitialLogo = undefined
}

export function resolveCustomSiteLogo(siteConfig: Partial<SiteConfig> | null | undefined): string | null {
  const explicit = typeof siteConfig?.favicon === 'string' ? normalizeLogoHref(siteConfig.favicon) : ''
  if (explicit) return explicit
  return getInitialInjectedLogo()
}

export function resolveSiteLogo(
  siteConfig: Partial<SiteConfig> | null | undefined,
  fallbackIcon: string,
  failed: boolean,
): { src: string; isCustom: boolean } {
  if (!failed) {
    const custom = resolveCustomSiteLogo(siteConfig)
    if (custom) return { src: custom, isCustom: true }
  }
  return { src: fallbackIcon, isCustom: false }
}

export function syncDocumentFavicon(href: string, isCustom: boolean) {
  if (typeof document === 'undefined') return
  let link = findPrimaryIconLink()
  if (!link) {
    link = document.createElement('link')
    link.rel = 'icon'
    document.head.appendChild(link)
  }
  if (isCustom) {
    const current = link.getAttribute('href')?.trim() || ''
    if (link.getAttribute(FALLBACK_ICON_ATTR) !== '1' && current === href) {
      return
    }
    link.removeAttribute(FALLBACK_ICON_ATTR)
    if (link.getAttribute('href') !== href) link.href = href
    return
  }
  link.setAttribute(FALLBACK_ICON_ATTR, '1')
  if (link.getAttribute('href') !== href) link.href = href
}
