import { tk } from './i18n'

/**
 * Streaming / AI unlock checks, as the Sa3ura hub fork stores them in
 * `unlock_meta` (its `src/utils/unlock.js`): `{ at, v4: { netflix: { s, r } }, v6 }`,
 * run by `unlock-check.sh` on the node from its own egress IP. Upstream hubs never
 * send the field, and the fork leaves it out for anonymous visitors unless the
 * admin turned on show_unlock, so every reader treats it as optional.
 */

export type UnlockStatus = 'yes' | 'originals' | 'web' | 'soon' | 'no' | 'failed'
export type UnlockTier = 'good' | 'partial' | 'bad' | 'unknown'
export type UnlockStack = 'v4' | 'v6'

export interface UnlockResult {
  s: UnlockStatus
  /** Region code, e.g. "US"; '' when the service gave none. */
  r: string
}

export interface UnlockRow {
  key: string
  label: string
  /** Short label for a card, e.g. "NF". */
  short: string
  v4: UnlockResult | null
  v6: UnlockResult | null
  /** The better of the two stacks, which a single badge shows. */
  best: UnlockResult
}

export interface UnlockInfo {
  /** When the hub stored the results (ms); 0 when unknown. */
  at: number
  rows: UnlockRow[]
  hasV6: boolean
}

export const UNLOCK_SERVICES = [
  { key: 'netflix', label: 'Netflix', short: 'NF' },
  { key: 'disney', label: 'Disney+', short: 'D+' },
  { key: 'youtube', label: 'YouTube Premium', short: 'YT' },
  { key: 'chatgpt', label: 'ChatGPT', short: 'GPT' },
  { key: 'claude', label: 'Claude', short: 'Claude' },
  { key: 'gemini', label: 'Gemini', short: 'Gemini' },
  { key: 'tiktok', label: 'TikTok', short: 'TikTok' },
] as const

const STATUSES: readonly UnlockStatus[] = ['yes', 'originals', 'web', 'soon', 'no', 'failed']
const RANK: Record<UnlockStatus, number> = { yes: 0, originals: 1, web: 1, soon: 2, no: 3, failed: 4 }

export const UNLOCK_STATUS_LABELS: Record<UnlockStatus, string> = {
  yes: tk('解锁'),
  originals: tk('仅自制剧'),
  web: tk('仅网页'),
  soon: tk('即将上线'),
  no: tk('不可用'),
  failed: tk('检测失败'),
}

/** Results older than this are marked stale: an IP can be blocked or freed since. */
export const UNLOCK_STALE_MS = 7 * 86400_000

export function unlockTier(status: UnlockStatus): UnlockTier {
  if (status === 'yes') return 'good'
  if (status === 'originals' || status === 'web' || status === 'soon') return 'partial'
  if (status === 'no') return 'bad'
  return 'unknown'
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function entry(value: unknown): UnlockResult | null {
  if (!isObject(value)) return null
  const s = String(value.s ?? '').trim().toLowerCase() as UnlockStatus
  if (!STATUSES.includes(s)) return null
  const r = String(value.r ?? '').trim().toUpperCase()
  return { s, r: /^[A-Z]{2,3}$/.test(r) ? r : '' }
}

function parse(raw: unknown): UnlockInfo | null {
  let value = raw
  if (typeof value === 'string') {
    if (!value.trim()) return null
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!isObject(value)) return null
  const stack = (k: UnlockStack) => (isObject(value[k]) ? value[k] : {})
  const rows: UnlockRow[] = []
  for (const service of UNLOCK_SERVICES) {
    const v4 = entry(stack('v4')[service.key])
    const v6 = entry(stack('v6')[service.key])
    const best = v4 && v6 ? (RANK[v6.s] < RANK[v4.s] ? v6 : v4) : (v4 ?? v6)
    if (best) rows.push({ ...service, v4, v6, best })
  }
  if (!rows.length) return null
  const at = Number(value.at)
  return { at: Number.isFinite(at) && at > 0 ? Math.floor(at) : 0, rows, hasV6: rows.some((r) => r.v6) }
}

// Nodes are mapped again on every WS flush; handing back the same object for the
// same string keeps an unchanged node equal to its last render (`reuseNodes`).
const cache = new Map<string, UnlockInfo | null>()

/** The unlock results in `unlock_meta`, or null when absent, empty or unreadable. */
export function parseUnlock(raw: unknown): UnlockInfo | null {
  if (typeof raw !== 'string') return parse(raw)
  if (cache.has(raw)) return cache.get(raw)!
  const info = parse(raw)
  if (cache.size > 256) cache.clear()
  cache.set(raw, info)
  return info
}

export function isUnlockStale(info: Pick<UnlockInfo, 'at'>, now = Date.now()): boolean {
  return info.at > 0 && now - info.at > UNLOCK_STALE_MS
}
