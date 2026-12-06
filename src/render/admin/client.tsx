import { useEffect, useState, type ComponentType } from 'react'
import { hydrateRoot } from 'preact/compat/client'

import { AdminAppCore, type AdminFormComponents } from './AdminAppCore.tsx'
import { registerMessages, t, type Messages } from './i18n.ts'
import type { ServerForm } from './ServerForm.tsx'
import type { DataTransfer, Notifications, SiteSettings, Usage } from './SettingsForms.tsx'
import type { AdminPageState, Lang } from './types.ts'

declare global {
  interface Window {
    __CFSM_STATE__?: AdminPageState
  }
}

type ServerFormProps = Parameters<typeof ServerForm>[0]
type SiteSettingsProps = Parameters<typeof SiteSettings>[0]
type NotificationsProps = Parameters<typeof Notifications>[0]
type DataTransferProps = Parameters<typeof DataTransfer>[0]
type UsageProps = Parameters<typeof Usage>[0]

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
const LazySiteSettings = lazyComponent<SiteSettingsProps>(async () => (await import('./SettingsForms.tsx')).SiteSettings)
const LazyNotifications = lazyComponent<NotificationsProps>(async () => (await import('./SettingsForms.tsx')).Notifications)
const LazyDataTransfer = lazyComponent<DataTransferProps>(async () => (await import('./SettingsForms.tsx')).DataTransfer)
const LazyUsage = lazyComponent<UsageProps>(async () => (await import('./SettingsForms.tsx')).Usage)

const root = document.getElementById('root')
const state = window.__CFSM_STATE__
if (!root || !state) throw new Error('Admin root and window.__CFSM_STATE__ are required')

await loadLocale(state.lang)
const forms: AdminFormComponents = {
  ServerForm: LazyServerForm,
  SiteSettings: LazySiteSettings,
  Notifications: LazyNotifications,
  DataTransfer: LazyDataTransfer,
  Usage: LazyUsage,
}

if (state.auth === 'authenticated' && state.screen === 'server-form') {
  forms.ServerForm = (await import('./ServerForm.tsx')).ServerForm
}
if (state.auth === 'authenticated' && state.screen === 'console' && state.section !== 'servers') {
  const settings = await import('./SettingsForms.tsx')
  forms.SiteSettings = settings.SiteSettings
  forms.Notifications = settings.Notifications
  forms.DataTransfer = settings.DataTransfer
  forms.Usage = settings.Usage
}

hydrateRoot(root, <AdminAppCore state={state} forms={forms} loadLocale={loadLocale} />)
