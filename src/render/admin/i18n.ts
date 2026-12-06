import type { MessageKey } from './locales/zh.ts'
import type { Lang } from './types.ts'

export type { MessageKey }
export type Messages = Record<MessageKey, string>

const TABLES: Partial<Record<Lang, Messages>> = {}
let keys = new Set<string>()

export function registerMessages(lang: Lang, messages: Messages): void {
  TABLES[lang] = messages
  keys = new Set(Object.keys(messages))
}

export function t(lang: Lang, key: MessageKey, params?: Record<string, string | number>): string {
  let text = TABLES[lang]?.[key] ?? key
  if (text.includes('||')) {
    const [one, many] = text.split('||')
    text = params?.n === 1 ? one! : many!
  }
  return params ? text.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match) : text
}

export function isMessageKey(value: string): value is MessageKey {
  return keys.has(value)
}

export function messageText(lang: Lang, message: string): string {
  const prefix = 'testNotificationFailed:'
  if (message.startsWith(prefix)) return `${t(lang, 'testFailed')} ${message.slice(prefix.length).trim()}`
  return isMessageKey(message) ? t(lang, message) : message
}
