import { useEffect, useRef, type ReactNode } from 'react'

import { SaveBar, Tabs, type AdminTab } from './controls.tsx'
import { messageText, t } from './i18n.ts'
import type { AdminNotice, Lang } from './types.ts'

export interface SettingsTab extends AdminTab {
  /** The fields this view holds, so an error or a change can be shown on its tab. */
  fields: readonly string[]
}

/**
 * One settings page: its views as tabs, the view in force, and the one save
 * that covers them all. A failed save opens the tab that holds the field the
 * error belongs to and puts the cursor on it.
 */
export function SettingsFrame({ lang, tabs, active, onTab, errors, notice, dirtyCount, pending, onSave, onDiscard, children }: {
  lang: Lang
  tabs: readonly SettingsTab[]
  active: string
  onTab: (id: string) => void
  errors: Record<string, string>
  notice: AdminNotice | null
  dirtyCount: number
  pending: boolean
  onSave: () => void
  onDiscard: () => void
  children: ReactNode
}) {
  const errorKey = Object.keys(errors).join(',')
  const seen = useRef('')
  const toFocus = useRef<string | null>(null)

  useEffect(() => {
    // A new error opens the tab that holds its field; a tab the reader opens afterwards is left alone.
    if (errorKey !== seen.current) {
      seen.current = errorKey
      const field = errorKey.split(',')[0]
      toFocus.current = field ?? null
      const tab = field ? tabs.find(item => item.fields.includes(field)) : undefined
      if (tab && tab.id !== active) onTab(tab.id)
    }
    const field = toFocus.current
    if (!field) return
    const element = document.querySelector<HTMLElement>(`[name="${field.replace(/["\\]/g, '\\$&')}"]`)
    if (!element) return
    toFocus.current = null
    element.focus({ preventScroll: true })
    element.scrollIntoView?.({ block: 'center' })
  }, [errorKey, active, tabs, onTab])

  // An error always shows; a success only while nothing has changed since, or the count of changes would hide it.
  const showNotice = notice && (notice.kind === 'error' || dirtyCount === 0)
  const status = showNotice
    ? <span role={notice.kind === 'error' ? 'alert' : 'status'} className={notice.kind === 'error' ? 'text-destructive' : 'text-foreground'}>{messageText(lang, notice.message)}{notice.detail ? ` ${notice.detail}` : ''}</span>
    : <span className="text-muted-foreground">{dirtyCount > 0 ? t(lang, 'unsavedCount', { n: dirtyCount }) : t(lang, 'noUnsaved')}</span>

  return (
    <div className="space-y-4">
      <Tabs label={t(lang, 'settingsViews')} dirtyLabel={t(lang, 'tabHasChanges')} tabs={tabs} active={active} onChange={onTab} />
      {children}
      <SaveBar dirty={dirtyCount > 0} pending={pending} status={status} saveLabel={pending ? t(lang, 'saving') : t(lang, 'saveChanges')} discardLabel={t(lang, 'discard')} onSave={onSave} onDiscard={onDiscard} />
    </div>
  )
}
