import { AdminAppCore, type AdminFormComponents } from './AdminAppCore.tsx'
import { registerMessages } from './i18n.ts'
import { adminMessages } from './locales/index.ts'
import { ServerForm } from './ServerForm.tsx'
import { DataTransfer, Notifications, SiteSettings, Usage } from './SettingsForms.tsx'
import type { AdminPageState } from './types.ts'

const forms: AdminFormComponents = { ServerForm, SiteSettings, Notifications, DataTransfer, Usage }

for (const lang of ['zh', 'zh-TW', 'en'] as const) registerMessages(lang, adminMessages[lang])

export function AdminApp({ state }: { state: AdminPageState }) {
  return <AdminAppCore state={state} forms={forms} />
}
