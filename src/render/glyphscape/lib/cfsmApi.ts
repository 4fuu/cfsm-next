import type {
  GlyphscapeThemeOptions,
  HistoryMetricRow,
  Server,
  ServersResponse,
  SiteConfig
} from '@/types/cfsm'
import { getApiBases } from './cfsmConfig'
import { clearTurnstileCache, httpRequest, setTurnstileToken, type RequestOptions } from './cfsmHttp'

export const ALLOWED_HISTORY_HOURS = [0.167, 0.5, 1, 6, 12, 24, 48, 96, 168] as const
export type AllowedHours = (typeof ALLOWED_HISTORY_HOURS)[number]

export function isAllowedHours(val: number): val is AllowedHours {
  return (ALLOWED_HISTORY_HOURS as readonly number[]).includes(val)
}

export interface SiteConfigEntry {
  baseUrl: string
  config: SiteConfig | null
  error?: string
  status: number
}

let cachedSiteConfigsPromise: Promise<SiteConfigEntry[]> | null = null
let cachedSiteConfigsResult: SiteConfigEntry[] | null = null

export function resetSiteConfigCache() {
  cachedSiteConfigsPromise = null
  cachedSiteConfigsResult = null
}

/**
 * Fetches GET /api/config once per lifecycle across all configured apiBases
 * and caches the resolved result in memory.
 */
export async function loadSiteConfigsOnce(options: RequestOptions = {}): Promise<SiteConfigEntry[]> {
  if (cachedSiteConfigsResult) {
    return cachedSiteConfigsResult
  }
  if (cachedSiteConfigsPromise) {
    return cachedSiteConfigsPromise
  }

  cachedSiteConfigsPromise = (async () => {
    const bases = getApiBases()
    const results = await Promise.all(
      bases.map(async (baseUrl): Promise<SiteConfigEntry> => {
        const res = await httpRequest<SiteConfig>('GET', baseUrl, '/api/config', undefined, {
          includeAuth: true,
          includeTurnstile: true,
          timeoutMs: 15000,
          ...options
        })
        if (res.status === 403 || res.timeout) {
          clearTurnstileCache()
          const retry = await httpRequest<SiteConfig>('GET', baseUrl, '/api/config', undefined, {
            includeAuth: true,
            includeTurnstile: false,
            includeTurnstileToken: false,
            includeTurnstileVerified: false,
            timeoutMs: 15000
          })
          return {
            baseUrl,
            config: retry.data ?? null,
            error: retry.error,
            status: retry.status
          }
        }
        return {
          baseUrl,
          config: res.data ?? null,
          error: res.error,
          status: res.status
        }
      })
    )

    if (results.some(r => r.config !== null)) {
      cachedSiteConfigsResult = results
    } else {
      cachedSiteConfigsPromise = null
    }
    return results
  })()

  return cachedSiteConfigsPromise
}

/**
 * Exchanges a solved Turnstile token for turnstile_verified via GET /api/config.
 */
export async function verifyTurnstileToken(token: string, options: RequestOptions = {}): Promise<SiteConfigEntry[]> {
  setTurnstileToken(token)
  const bases = getApiBases()
  const results = await Promise.all(
    bases.map(async (baseUrl): Promise<SiteConfigEntry> => {
      const res = await httpRequest<SiteConfig>('GET', baseUrl, '/api/config', undefined, {
        includeAuth: true,
        includeTurnstile: true,
        includeTurnstileToken: true,
        includeTurnstileVerified: false,
        timeoutMs: 15000,
        ...options
      })
      return {
        baseUrl,
        config: res.data ?? null,
        error: res.error,
        status: res.status
      }
    })
  )
  if (results.some(r => r.config !== null)) {
    cachedSiteConfigsResult = results
    cachedSiteConfigsPromise = Promise.resolve(results)
  }
  return results
}

export interface AggregatedServersResult {
  perBase: Array<{ baseUrl: string; data: ServersResponse | null; error?: string; status: number; corsError?: boolean }>
  servers: Server[]
}

export async function fetchAllServers(
  turnstileEnabled: boolean,
  options: RequestOptions = {}
): Promise<AggregatedServersResult> {
  const bases = getApiBases()
  const multi = bases.length > 1
  const perBase = await Promise.all(
    bases.map(async (baseUrl) => {
      const res = await httpRequest<ServersResponse>('GET', baseUrl, '/api/servers', undefined, {
        includeAuth: true,
        includeTurnstile: turnstileEnabled,
        includeTurnstileToken: turnstileEnabled,
        includeTurnstileVerified: turnstileEnabled,
        timeoutMs: 15000,
        ...options
      })
      return {
        baseUrl,
        data: res.data ?? null,
        error: res.error,
        status: res.status,
        corsError: res.corsError
      }
    })
  )

  const servers: Server[] = []
  for (const item of perBase) {
    if (!item.data?.servers) continue
    const siteSysConfig = item.data.sysConfig
    for (const s of item.data.servers) {
      servers.push({
        ...s,
        _apiBase: item.baseUrl,
        _uid: multi ? `${item.baseUrl}::${s.id}` : s.id,
        sysConfig: s.sysConfig ?? siteSysConfig
      })
    }
  }
  servers.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
  return { perBase, servers }
}

export async function fetchServerDetail(
  id: string,
  baseUrl: string,
  turnstileEnabled: boolean,
  options: RequestOptions = {}
) {
  return httpRequest<Server>('GET', baseUrl, `/api/server?id=${encodeURIComponent(id)}`, undefined, {
    includeAuth: true,
    includeTurnstile: turnstileEnabled,
    includeTurnstileToken: turnstileEnabled,
    includeTurnstileVerified: turnstileEnabled,
    timeoutMs: 15000,
    ...options
  })
}

export async function fetchServerHistory(
  id: string,
  hours: number,
  baseUrl: string,
  turnstileEnabled: boolean,
  options: RequestOptions = {}
) {
  if (!isAllowedHours(hours)) {
    throw new Error(`Invalid history hours: ${hours}`)
  }
  return httpRequest<HistoryMetricRow[]>(
    'GET',
    baseUrl,
    `/api/history/all?id=${encodeURIComponent(id)}&hours=${hours}`,
    undefined,
    {
      includeAuth: true,
      includeTurnstile: turnstileEnabled,
      includeTurnstileToken: turnstileEnabled,
      includeTurnstileVerified: turnstileEnabled,
      timeoutMs: 20000,
      ...options
    }
  )
}

export async function saveThemeOptions(
  themeOptions: GlyphscapeThemeOptions,
  turnstileEnabled: boolean,
  baseUrl?: string,
  options: RequestOptions = {}
) {
  if (!themeOptions || typeof themeOptions !== 'object' || Array.isArray(themeOptions)) {
    throw new Error('invalidThemeOptionsFormat')
  }
  const targetBase = baseUrl || getApiBases()[0]
  return httpRequest<{ success: true; theme_options: GlyphscapeThemeOptions; message: string }>(
    'POST',
    targetBase,
    '/api/theme_options',
    { theme_options: themeOptions },
    {
      includeAuth: true,
      includeTurnstile: turnstileEnabled,
      includeTurnstileToken: turnstileEnabled,
      includeTurnstileVerified: turnstileEnabled,
      timeoutMs: 15000,
      ...options
    }
  )
}
