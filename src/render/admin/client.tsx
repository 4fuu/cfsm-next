import { useEffect, useState, type ComponentType } from 'react'
import { hydrateRoot } from 'preact/compat/client'

import { AdminAppCore, type AdminFormComponents } from './AdminAppCore.tsx'
import { registerMessages, t, type Messages } from './i18n.ts'
import type { DataTransfer } from './DataTransfer.tsx'
import type { NotificationSettings } from './NotificationSettings.tsx'
import type { ServerForm } from './ServerForm.tsx'
import type { SiteSettings } from './SiteSettings.tsx'
import type { UsageSettings } from './UsageSettings.tsx'
import type { AdminPageState, Lang } from './types.ts'

declare global {
  interface Window {
    __CFSM_STATE__?: AdminPageState
  }
}

type ServerFormProps = Parameters<typeof ServerForm>[0]
type SiteSettingsProps = Parameters<typeof SiteSettings>[0]
type NotificationSettingsProps = Parameters<typeof NotificationSettings>[0]
type DataTransferProps = Parameters<typeof DataTransfer>[0]
type UsageSettingsProps = Parameters<typeof UsageSettings>[0]

const localeLoaders: Record<Lang, () => Promise<{ default: Messages }>> = {
  zh: () => import('./locales/zh.ts'),
  en: () => import('./locales/en.ts'),
  'zh-TW': () => import('./locales/zh-TW.ts'),
}

async function loadLocale(lang: Lang): Promise<void> {
  const { default: messages } = await localeLoaders[lang]()
  registerMessages(lang, messages)
}

function FormPending({ lang }: { lang: Lang }) {
  return <div role="status" className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">{t(lang, 'loading')}</div>
}

function lazyComponent<P extends { lang: Lang }>(load: () => Promise<ComponentType<P>>) {
  return function LazyComponent(props: P) {
    const [Component, setComponent] = useState<ComponentType<P> | null>(null)
    useEffect(() => {
      let active = true
      void load().then(component => { if (active) setComponent(() => component) })
      return () => { active = false }
    }, [])
    return Component ? <Component {...props} /> : <FormPending lang={props.lang} />
  }
}

const LazyServerForm = lazyComponent<ServerFormProps>(async () => (await import('./ServerForm.tsx')).ServerForm)
const LazySiteSettings = lazyComponent<SiteSettingsProps>(async () => (await import('./SiteSettings.tsx')).SiteSettings)
const LazyNotificationSettings = lazyComponent<NotificationSettingsProps>(async () => (await import('./NotificationSettings.tsx')).NotificationSettings)
const LazyDataTransfer = lazyComponent<DataTransferProps>(async () => (await import('./DataTransfer.tsx')).DataTransfer)
const LazyUsageSettings = lazyComponent<UsageSettingsProps>(async () => (await import('./UsageSettings.tsx')).UsageSettings)

const root = document.getElementById('root')
const state = window.__CFSM_STATE__
if (!root || !state) throw new Error('Admin root and window.__CFSM_STATE__ are required')

await loadLocale(state.lang)
const forms: AdminFormComponents = {
  ServerForm: LazyServerForm,
  SiteSettings: LazySiteSettings,
  NotificationSettings: LazyNotificationSettings,
  DataTransfer: LazyDataTransfer,
  UsageSettings: LazyUsageSettings,
}

// The page as rendered on the server is hydrated with the real component, so its markup matches; the others load when first opened.
if (state.auth === 'authenticated' && state.screen === 'server-form') {
  forms.ServerForm = (await import('./ServerForm.tsx')).ServerForm
}
if (state.auth === 'authenticated' && state.screen === 'console') {
  if (state.section === 'site') forms.SiteSettings = (await import('./SiteSettings.tsx')).SiteSettings
  else if (state.section === 'notifications') forms.NotificationSettings = (await import('./NotificationSettings.tsx')).NotificationSettings
  else if (state.section === 'data') forms.DataTransfer = (await import('./DataTransfer.tsx')).DataTransfer
  else if (state.section === 'usage') forms.UsageSettings = (await import('./UsageSettings.tsx')).UsageSettings
}

hydrateRoot(root, <AdminAppCore state={state} forms={forms} loadLocale={loadLocale} />)
