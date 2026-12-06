const stripTrailingSlash = (s: string) => String(s || '').replace(/\/+$/, '')

let cachedBases: string[] | null = null

export function getApiBases(): string[] {
  if (cachedBases) return cachedBases
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="apiBase"]')?.getAttribute('content')
    if (meta) {
      const parsed = meta.split(',').map(stripTrailingSlash).filter(Boolean)
      if (parsed.length > 0) {
        cachedBases = parsed
        return cachedBases
      }
    }
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    cachedBases = [stripTrailingSlash(window.location.origin)]
    return cachedBases
  }
  return ['']
}

export function resetApiBasesCache() {
  cachedBases = null
}

export function isSameOrigin(baseUrl: string): boolean {
  if (typeof window === 'undefined') return true
  if (!baseUrl) return true
  try {
    return new URL(baseUrl, window.location.origin).host === window.location.host
  } catch {
    return false
  }
}

export function getWsUrl(baseUrl: string, query: Record<string, string | undefined>): string {
  const origin = baseUrl || (typeof window !== 'undefined' ? window.location.origin : 'https://localhost')
  const u = new URL('/api/ws', origin)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') {
      u.searchParams.set(k, v)
    }
  }
  return u.toString()
}

export function getPublicAssetUrl(assetPath: string, baseUrl?: string): string {
  const clean = String(assetPath || '').replace(/^\/+/, '')
  const base = stripTrailingSlash(baseUrl || getApiBases()[0] || '')
  if (!clean) return base || './'
  return base ? `${base}/${clean}` : `/${clean}`
}

export function getAdminEntryUrl(baseUrl?: string): string {
  const target = stripTrailingSlash(baseUrl || getApiBases()[0] || '')
  if (!target || isSameOrigin(target)) {
    return '/admin#/admin'
  }
  return `${target}/admin#/admin`
}
