import type { Lang } from '../types.ts'
import type { MessageKey } from './zh.ts'
import zh from './zh.ts'
import en from './en.ts'
import zhTW from './zh-TW.ts'

export const adminMessages: Record<Lang, Record<MessageKey, string>> = { zh, en, 'zh-TW': zhTW }
