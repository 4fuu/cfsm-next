import { AdminAppCore, type AdminFormComponents } from './AdminAppCore.tsx'
import { DataTransfer } from './DataTransfer.tsx'
import { registerMessages } from './i18n.ts'
import { adminMessages } from './locales/index.ts'
import { NotificationSettings } from './NotificationSettings.tsx'
import { ServerForm } from './ServerForm.tsx'
import { SiteSettings } from './SiteSettings.tsx'
import type { AdminPageState } from './types.ts'
import { UsageSettings } from './UsageSettings.tsx'

const forms: AdminFormComponents = { ServerForm, SiteSettings, NotificationSettings, DataTransfer, UsageSettings }

for (const lang of ['zh', 'zh-TW', 'en'] as const) registerMessages(lang, adminMessages[lang])

export function AdminApp({ state }: { state: AdminPageState }) {
  return <AdminAppCore state={state} forms={forms} />
}
