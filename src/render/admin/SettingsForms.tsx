import { useState, type FormEvent } from 'react'

import { t, type MessageKey } from './i18n.ts'
import type { AdminSettings, AdminUsage, Lang } from './types.ts'
import { Button, SelectField, TextareaField, TextField } from './ui.tsx'

function text(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

function jsonText(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === '1' || value === 1
}

function yesNo(lang: Lang) {
  return [['true', t(lang, 'yes')], ['false', t(lang, 'no')]] as const
}

function Actions({ lang, pending, label, onCancel }: { lang: Lang; pending: boolean; label: string; onCancel?: () => void }) {
  return (
    <div className="flex flex-col-reverse gap-2 border-t pt-4 min-[420px]:flex-row min-[420px]:justify-end">
      {onCancel && <Button variant="quiet" onClick={onCancel}>{t(lang, 'cancel')}</Button>}
      <Button type="submit" variant="primary" disabled={pending}>{pending ? t(lang, 'saving') : label}</Button>
    </div>
  )
}

export function SiteSettings({ lang, settings, errors, pending, onChange, onSave, onSaveTheme }: {
  lang: Lang
  settings: AdminSettings
  errors: Record<string, string>
  pending: string | null
  onChange: (settings: AdminSettings) => void
  onSave: () => void
  onSaveTheme: () => void
}) {
  const set = (key: string, value: unknown) => onChange({ ...settings, [key]: value })
  const theme = settings.theme_options ?? {}
  const setTheme = (key: string, value: unknown) => set('theme_options', { ...theme, [key]: value })
  const themeError = (key: string) => errors[`theme_options.${key}`]

  return (
    <div className="space-y-8">
      <form className="space-y-4" onSubmit={(event: FormEvent) => { event.preventDefault(); onSave() }}>
        <fieldset className="space-y-4">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'general')}</legend>
          <TextField name="site_title" label={t(lang, 'siteTitle')} value={text(settings.site_title)} onChange={value => set('site_title', value)} error={errors.site_title} />
          <SelectField name="is_public" label={t(lang, 'publicSite')} value={text(settings.is_public)} onChange={value => set('is_public', value)} choices={yesNo(lang)} error={errors.is_public} />
          <SelectField name="display_mode" label={t(lang, 'displayMode')} value={text(settings.display_mode)} onChange={value => set('display_mode', value)} choices={[['bar', t(lang, 'bar')], ['ring', t(lang, 'ring')], ['table', t(lang, 'table')]]} error={errors.display_mode} />
          <SelectField name="preferred_theme" label={t(lang, 'theme')} value={text(settings.preferred_theme)} onChange={value => set('preferred_theme', value)} choices={[['auto', t(lang, 'followSystem')], ['light', t(lang, 'light')], ['dark', t(lang, 'dark')]]} error={errors.preferred_theme} />
          <SelectField name="default_language" label={t(lang, 'language')} value={text(settings.default_language)} onChange={value => set('default_language', value)} choices={[['auto', t(lang, 'followSystem')], ['zh', t(lang, 'simplifiedChinese')], ['en', t(lang, 'english')]]} error={errors.default_language} />
          <TextField name="long_history_points" label={t(lang, 'historyPoints')} value={text(settings.long_history_points)} onChange={value => set('long_history_points', value)} type="number" min={60} max={240} error={errors.long_history_points} />
          <TextField name="history_retention_days" label={t(lang, 'historyRetentionDays')} value={text(settings.history_retention_days ?? 30)} onChange={value => set('history_retention_days', value)} type="number" min={1} max={3650} help={t(lang, 'historyRetentionHelp')} error={errors.history_retention_days} />
          <TextField name="history_max_mb" label={t(lang, 'historyMaxMb')} value={text(settings.history_max_mb ?? 500)} onChange={value => set('history_max_mb', value)} type="number" min={1} max={10240} help={t(lang, 'historyMaxMbHelp')} error={errors.history_max_mb} />
          <TextField name="frontend_ws_timeout_minutes" label={t(lang, 'frontendWsTimeout')} value={text(settings.frontend_ws_timeout_minutes)} onChange={value => set('frontend_ws_timeout_minutes', value)} type="number" min={0} max={1440} error={errors.frontend_ws_timeout_minutes} />
          <SelectField name="auto_discovery" label={t(lang, 'autoDiscovery')} value={text(settings.auto_discovery ?? 'false')} onChange={value => set('auto_discovery', value)} choices={yesNo(lang)} error={errors.auto_discovery} />
          <SelectField name="show_expire" label={t(lang, 'showExpire')} value={text(settings.show_expire ?? 'true')} onChange={value => set('show_expire', value)} choices={yesNo(lang)} error={errors.show_expire} />
          <SelectField name="show_three_net_details" label={t(lang, 'showThreeNetDetails')} value={text(settings.show_three_net_details ?? 'true')} onChange={value => set('show_three_net_details', value)} choices={yesNo(lang)} error={errors.show_three_net_details} />
        </fieldset>

        <fieldset className="space-y-4 border-t pt-6">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'security')}</legend>
          <TextField name="username" label={t(lang, 'username')} value={text(settings.username)} onChange={value => set('username', value)} autoComplete="username" error={errors.username} />
          <TextField name="password" label={t(lang, 'password')} value={text(settings.password)} onChange={value => set('password', value)} type="password" autoComplete="new-password" help={t(lang, 'passwordHelp')} error={errors.password} />
          <TextField name="app_password" label={t(lang, 'appPassword')} value={text(settings.app_password)} onChange={value => set('app_password', value)} type="password" autoComplete="new-password" help={t(lang, 'appPasswordHelp')} error={errors.app_password} />
          <SelectField name="turnstile_enabled" label={t(lang, 'turnstileEnabled')} value={text(settings.turnstile_enabled)} onChange={value => set('turnstile_enabled', value)} choices={yesNo(lang)} error={errors.turnstile_enabled} />
          <SelectField name="turnstile_login_enabled" label={t(lang, 'turnstileLoginEnabled')} value={text(settings.turnstile_login_enabled)} onChange={value => set('turnstile_login_enabled', value)} choices={yesNo(lang)} error={errors.turnstile_login_enabled} />
          <TextField name="turnstile_site_key" label={t(lang, 'turnstileSiteKey')} value={text(settings.turnstile_site_key)} onChange={value => set('turnstile_site_key', value)} error={errors.turnstile_site_key} />
          <TextField name="turnstile_secret_key" label={t(lang, 'turnstileSecretKey')} value={text(settings.turnstile_secret_key)} onChange={value => set('turnstile_secret_key', value)} type="password" autoComplete="new-password" error={errors.turnstile_secret_key} />
        </fieldset>

        <fieldset className="space-y-4 border-t pt-6">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'carrierNames')}</legend>
          <TextField name="custom_ct_name" label={t(lang, 'ct')} value={text(settings.custom_ct_name)} onChange={value => set('custom_ct_name', value)} error={errors.custom_ct_name} />
          <TextField name="custom_cu_name" label={t(lang, 'cu')} value={text(settings.custom_cu_name)} onChange={value => set('custom_cu_name', value)} error={errors.custom_cu_name} />
          <TextField name="custom_cm_name" label={t(lang, 'cm')} value={text(settings.custom_cm_name)} onChange={value => set('custom_cm_name', value)} error={errors.custom_cm_name} />
          <TextField name="custom_bd_name" label={t(lang, 'bgp')} value={text(settings.custom_bd_name)} onChange={value => set('custom_bd_name', value)} error={errors.custom_bd_name} />
          {[1, 2, 3, 4].map(number => <TextField key={number} name={`node_${number}_name`} label={t(lang, 'nodeN', { n: number })} value={text(settings[`node_${number}_name`])} onChange={value => set(`node_${number}_name`, value)} error={errors[`node_${number}_name`]} />)}
        </fieldset>
        <Actions lang={lang} pending={pending === 'save_settings'} label={t(lang, 'saveSettings')} />
      </form>

      <form className="space-y-4 border-t pt-6" onSubmit={(event: FormEvent) => { event.preventDefault(); onSaveTheme() }}>
        <fieldset className="space-y-4">
          <legend className="mb-1 text-sm font-medium">{t(lang, 'themeOptions')}</legend>
          <p className="text-xs leading-relaxed text-muted-foreground">{t(lang, 'themeOptionsHelp')}</p>
          <TextareaField name="theme_notice" label={t(lang, 'notice')} value={text(theme.notice)} onChange={value => setTheme('notice', value)} error={themeError('notice')} rows={3} />
          <TextareaField name="theme_footer" label={t(lang, 'footer')} value={text(theme.footer)} onChange={value => setTheme('footer', value)} error={themeError('footer')} rows={2} />
          <SelectField name="theme_color_mode" label={t(lang, 'theme')} value={text(theme.color_mode ?? 'auto')} onChange={value => setTheme('color_mode', value)} choices={[['auto', t(lang, 'followSystem')], ['light', t(lang, 'light')], ['dark', t(lang, 'dark')]]} error={themeError('color_mode')} />
          <SelectField name="theme_primary_currency" label={t(lang, 'primaryCurrency')} value={text(theme.primary_currency ?? 'CNY')} onChange={value => setTheme('primary_currency', value)} choices={[['CNY', 'CNY'], ['USD', 'USD']]} error={themeError('primary_currency')} />
          {([
            ['show_summary', 'showSummary'],
            ['show_globe', 'showGlobe'],
            ['show_toolbar', 'showToolbar'],
            ['show_groups', 'showGroups'],
            ['show_price', 'showPrice'],
            ['show_cost', 'showCost'],
            ['show_ping', 'showPing'],
          ] as const).map(([key, label]) => (
            <SelectField key={key} name={`theme_${key}`} label={t(lang, label)} value={theme[key] === undefined ? 'true' : String(bool(theme[key]))} onChange={value => setTheme(key, value === 'true')} choices={yesNo(lang)} error={themeError(key)} />
          ))}
        </fieldset>
        <Actions lang={lang} pending={pending === 'save_theme_options'} label={t(lang, 'saveThemeOptions')} />
      </form>
    </div>
  )
}

export function Notifications({ lang, settings, errors, pending, onChange, onSave, onTest }: {
  lang: Lang
  settings: AdminSettings
  errors: Record<string, string>
  pending: string | null
  onChange: (settings: AdminSettings) => void
  onSave: () => void
  onTest: () => void
}) {
  const set = (key: string, value: unknown) => onChange({ ...settings, [key]: value })
  return (
    <div className="space-y-6">
      <form className="space-y-4" onSubmit={(event: FormEvent) => { event.preventDefault(); onSave() }}>
        <fieldset className="space-y-4">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'webhook')}</legend>
          <SelectField name="notification_webhook_enabled" label={t(lang, 'webhookEnabled')} value={text(settings.notification_webhook_enabled)} onChange={value => set('notification_webhook_enabled', value)} choices={yesNo(lang)} error={errors.notification_webhook_enabled} />
          <TextField name="notification_webhook_url" label={t(lang, 'webhookUrl')} value={text(settings.notification_webhook_url)} onChange={value => set('notification_webhook_url', value)} type="url" error={errors.notification_webhook_url} />
          <SelectField name="notification_webhook_method" label={t(lang, 'method')} value={text(settings.notification_webhook_method)} onChange={value => set('notification_webhook_method', value)} choices={[['POST', 'POST'], ['GET', 'GET']]} error={errors.notification_webhook_method} />
          <SelectField name="notification_webhook_format" label={t(lang, 'format')} value={text(settings.notification_webhook_format)} onChange={value => set('notification_webhook_format', value)} choices={[['json', t(lang, 'json')], ['form', 'Form'], ['text', 'Text']]} error={errors.notification_webhook_format} />
          <TextareaField name="notification_webhook_headers" label={t(lang, 'headers')} value={text(settings.notification_webhook_headers)} onChange={value => set('notification_webhook_headers', value)} error={errors.notification_webhook_headers} rows={3} />
          <TextareaField name="notification_webhook_body" label={t(lang, 'body')} value={text(settings.notification_webhook_body)} onChange={value => set('notification_webhook_body', value)} error={errors.notification_webhook_body} rows={6} />
          <TextareaField name="notification_template" label={t(lang, 'template')} value={text(settings.notification_template)} onChange={value => set('notification_template', value)} error={errors.notification_template} rows={5} />
          <TextField name="notification_language" label={t(lang, 'notificationLanguage')} value={text(settings.notification_language)} onChange={value => set('notification_language', value)} error={errors.notification_language} />
          <TextField name="notification_timezone" label={t(lang, 'timezone')} value={text(settings.notification_timezone)} onChange={value => set('notification_timezone', value)} error={errors.notification_timezone} />
        </fieldset>

        <fieldset className="space-y-4 border-t pt-6">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'telegram')}</legend>
          <TextField name="tg_notify" label={t(lang, 'telegramNotify')} value={text(settings.tg_notify)} onChange={value => set('tg_notify', value)} type="number" min={0} max={30} error={errors.tg_notify} />
          <TextField name="tg_bot_token" label={t(lang, 'botToken')} value={text(settings.tg_bot_token)} onChange={value => set('tg_bot_token', value)} type="password" autoComplete="new-password" error={errors.tg_bot_token} />
          <TextField name="tg_chat_id" label={t(lang, 'chatId')} value={text(settings.tg_chat_id)} onChange={value => set('tg_chat_id', value)} error={errors.tg_chat_id} />
        </fieldset>

        <fieldset className="space-y-4 border-t pt-6">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'notifications')}</legend>
          <TextField name="expire_reminder" label={t(lang, 'expiryReminder')} value={text(settings.expire_reminder)} onChange={value => set('expire_reminder', value)} type="number" min={0} max={365} error={errors.expire_reminder} />
          <TextField name="expire_notification_time" label={t(lang, 'notificationHour')} value={text(settings.expire_notification_time)} onChange={value => set('expire_notification_time', value)} type="number" min={0} max={23} error={errors.expire_notification_time} />
          <TextareaField name="resource_alert_rules" label={t(lang, 'resourceRules')} value={jsonText(settings.resource_alert_rules)} onChange={value => set('resource_alert_rules', value)} help={t(lang, 'resourceRulesHelp')} error={errors.resource_alert_rules} rows={6} />
          <TextField name="traffic_alert_threshold" label={t(lang, 'trafficThreshold')} value={text(settings.traffic_alert_threshold)} onChange={value => set('traffic_alert_threshold', value)} type="number" min={0} max={100} error={errors.traffic_alert_threshold} />
        </fieldset>
        <Actions lang={lang} pending={pending === 'save_settings'} label={t(lang, 'saveSettings')} />
      </form>
      <div className="border-t pt-4">
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">{t(lang, 'notificationTestHelp')}</p>
        <Button variant="secondary" onClick={onTest} disabled={pending === 'send_test_notification'}>{pending === 'send_test_notification' ? t(lang, 'saving') : t(lang, 'sendTest')}</Button>
      </div>
    </div>
  )
}

export function DataTransfer({ lang, pending, onExport, onImport }: { lang: Lang; pending: string | null; onExport: () => void; onImport: (json: string) => void }) {
  const [json, setJson] = useState('')
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t(lang, 'export')}</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">{t(lang, 'exportHelp')}</p>
        <Button variant="secondary" onClick={onExport} disabled={pending === 'export_servers'}>{pending === 'export_servers' ? t(lang, 'saving') : t(lang, 'export')}</Button>
      </section>
      <section className="space-y-3 border-t pt-6">
        <h3 className="text-sm font-medium">{t(lang, 'import')}</h3>
        <p className="text-xs leading-relaxed text-muted-foreground">{t(lang, 'importHelp')}</p>
        <TextareaField name="import_json" label={t(lang, 'json')} value={json} onChange={setJson} placeholder={t(lang, 'importPlaceholder')} rows={10} error={undefined} />
        <Button variant="primary" onClick={() => onImport(json)} disabled={pending === 'import_servers' || !json.trim()}>{pending === 'import_servers' ? t(lang, 'saving') : t(lang, 'importSubmit')}</Button>
      </section>
    </div>
  )
}

const USAGE_ROWS: ReadonlyArray<readonly [keyof AdminUsage['today'], MessageKey]> = [
  ['rowsRead', 'rowsRead'],
  ['rowsWritten', 'rowsWritten'],
  ['workersRequests', 'workerRequests'],
  ['durableObjectsRequests', 'doRequests'],
  ['durableObjectsDuration', 'duration'],
]

export function Usage({ lang, settings, usage, pending, onChange, onQuery }: {
  lang: Lang
  settings: AdminSettings
  usage: AdminUsage | null | undefined
  pending: string | null
  onChange: (settings: AdminSettings) => void
  onQuery: () => void
}) {
  return (
    <div className="space-y-5">
      <p className="text-xs leading-relaxed text-muted-foreground">{t(lang, 'usageHelp')}</p>
      <form className="space-y-4" onSubmit={(event: FormEvent) => { event.preventDefault(); onQuery() }}>
        <TextField name="cloudflare_account_id" label={t(lang, 'cloudflareAccount')} value={text(settings.cloudflare_account_id)} onChange={value => onChange({ ...settings, cloudflare_account_id: value })} error={undefined} />
        <TextField name="cloudflare_token" label={t(lang, 'cloudflareToken')} value={text(settings.cloudflare_token)} onChange={value => onChange({ ...settings, cloudflare_token: value })} type="password" autoComplete="new-password" error={undefined} />
        <Button type="submit" variant="primary" disabled={pending === 'd1_usage'}>{pending === 'd1_usage' ? t(lang, 'saving') : t(lang, 'queryUsage')}</Button>
      </form>
      {usage ? (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[28rem] border-collapse text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="px-3 py-2.5 font-medium">{t(lang, 'usage')}</th><th className="px-3 py-2.5 text-right font-medium">{t(lang, 'today')}</th><th className="px-3 py-2.5 text-right font-medium">{t(lang, 'yesterday')}</th></tr></thead>
            <tbody>{USAGE_ROWS.map(([key, label]) => <tr key={key} className="h-12 border-b last:border-0"><th className="px-3 py-2 text-left font-normal">{t(lang, label)}</th><td className="tnum px-3 py-2 text-right">{usage.today[key].toLocaleString('en-US')}</td><td className="tnum px-3 py-2 text-right">{usage.yesterday[key].toLocaleString('en-US')}</td></tr>)}</tbody>
          </table>
        </div>
      ) : <p className="rounded-xl border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">{t(lang, 'noUsage')}</p>}
    </div>
  )
}
