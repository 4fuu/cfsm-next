import { useRef, useState } from 'react'

import { DEFAULT_NOTIFICATION_TEMPLATE, DEFAULT_NOTIFICATION_WEBHOOK_BODY } from '../../shared/notify.ts'
import { Button, Field, NumberField, SecretField, Section, SegmentedField, SelectField, SwitchField, TabPanel, TextareaField, TextField } from './controls.tsx'
import { t, type MessageKey } from './i18n.ts'
import { ResourceRules } from './ResourceRules.tsx'
import { SettingsFrame, type SettingsTab } from './SettingsFrame.tsx'
import { bool, fieldChanged, text, TIMEZONES } from './settings.ts'
import type { Lang, SettingsPageProps } from './types.ts'
import { PageHeader } from './ui.tsx'
import type { LiveServer } from '../../shared/types.ts'

interface TabSpec extends Omit<SettingsTab, 'label'> {
  label: MessageKey
}

const TABS: readonly TabSpec[] = [
  { id: 'channels', label: 'tabChannels', fields: ['notification_webhook_enabled', 'notification_webhook_url', 'notification_webhook_method', 'notification_webhook_format', 'notification_webhook_headers', 'notification_webhook_body', 'tg_bot_token', 'tg_chat_id'] },
  { id: 'rules', label: 'tabRules', fields: ['tg_notify', 'expire_reminder', 'expire_notification_time', 'traffic_alert_threshold', 'resource_alert_rules'] },
  { id: 'template', label: 'tabTemplate', fields: ['notification_template', 'notification_timezone'] },
]

const VARIABLES = ['emoji', 'event', 'client', 'count', 'message', 'time', 'notification', 'title'] as const
const HOURS = Array.from({ length: 24 }, (_, hour) => [String(hour), `${String(hour).padStart(2, '0')}:00`] as const)

/** A text area with the placeholders the notifier fills in, each one a button that inserts it at the cursor. */
function TemplateField({ lang, name, label, help, value, onChange, rows, error, onReset }: {
  lang: Lang
  name: string
  label: string
  help: string
  value: string
  onChange: (value: string) => void
  rows: number
  error?: string
  onReset?: () => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const insert = (variable: string) => {
    const field = ref.current
    const token = `{{${variable}}}`
    const start = field?.selectionStart ?? value.length
    const end = field?.selectionEnd ?? value.length
    onChange(value.slice(0, start) + token + value.slice(end))
    const caret = start + token.length
    requestAnimationFrame(() => {
      field?.focus()
      field?.setSelectionRange(caret, caret)
    })
  }
  return (
    <>
      <TextareaField name={name} label={label} help={help} value={value} onChange={onChange} rows={rows} mono inputRef={ref} error={error} />
      <Field id={`field-${name}-variables`} label={t(lang, 'variables')} help={t(lang, 'variablesHelp')} group>
        <div className="flex flex-wrap items-center gap-1.5">
          {VARIABLES.map(variable => (
            <button key={variable} type="button" onClick={() => insert(variable)} className="inline-flex min-h-11 cursor-pointer items-center rounded-md border px-2 font-mono text-xs text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8">
              {`{{${variable}}}`}
            </button>
          ))}
          {onReset && <Button variant="quiet" className="h-9 px-2 text-xs" onClick={onReset}>{t(lang, 'resetDefault')}</Button>}
        </div>
      </Field>
    </>
  )
}

export function NotificationSettings({ lang, settings, baseline, errors, pending, notice, dirtyCount, servers, testPending, onChange, onSave, onDiscard, onTest }: SettingsPageProps & {
  servers: LiveServer[]
  testPending: boolean
  onTest: () => void
}) {
  const [active, setActive] = useState(TABS[0]!.id)
  const [offlineMinutes, setOfflineMinutes] = useState('5')
  const [expiryDays, setExpiryDays] = useState('7')
  const [trafficPercent, setTrafficPercent] = useState('80')
  const set = (key: string, value: unknown) => onChange({ ...settings, [key]: value })
  const error = (field: string) => errors[field]
  const tabs = TABS.map(tab => ({ ...tab, label: t(lang, tab.label), dirty: tab.fields.some(field => fieldChanged(settings, baseline, field)) }))
  const webhookOn = bool(settings.notification_webhook_enabled)
  const telegramReady = Boolean(text(settings.tg_bot_token).trim() && text(settings.tg_chat_id).trim())
  const channel = webhookOn ? t(lang, 'channelWebhook') : telegramReady ? t(lang, 'channelTelegram') : t(lang, 'channelNone')
  const offlineOn = Number(settings.tg_notify ?? 0) > 0
  const expiryOn = Number(settings.expire_reminder ?? 0) > 0
  const trafficOn = Number(settings.traffic_alert_threshold ?? 0) > 0

  return (
    <div className="space-y-4">
      <PageHeader
        title={t(lang, 'notifications')}
        description={t(lang, 'notificationsHelp')}
        actions={<Button variant="secondary" onClick={onTest} disabled={testPending}>{testPending ? t(lang, 'sending') : t(lang, 'sendTest')}</Button>}
      />
      <SettingsFrame lang={lang} tabs={tabs} active={active} onTab={setActive} errors={errors} notice={notice} dirtyCount={dirtyCount} pending={pending} onSave={onSave} onDiscard={onDiscard}>
        {active === 'channels' && (
          <TabPanel id="channels">
            <Section title={t(lang, 'sectionTelegram')} description={webhookOn ? t(lang, 'telegramBypassed') : t(lang, 'sectionTelegramHelp')}>
              <SecretField lang={lang} name="tg_bot_token" label={t(lang, 'botToken')} help={t(lang, 'botTokenHelp')} value={text(settings.tg_bot_token)} onChange={value => set('tg_bot_token', value)} error={error('tg_bot_token')} />
              <TextField name="tg_chat_id" label={t(lang, 'chatId')} help={t(lang, 'chatIdHelp')} value={text(settings.tg_chat_id)} onChange={value => set('tg_chat_id', value)} error={error('tg_chat_id')} />
            </Section>
            <Section title={t(lang, 'sectionWebhook')} description={t(lang, 'sectionWebhookHelp')}>
              <SwitchField name="notification_webhook_enabled" label={t(lang, 'webhookEnabled')} help={t(lang, 'channelActive', { channel })} checked={webhookOn} onChange={value => set('notification_webhook_enabled', value ? 'true' : 'false')} error={error('notification_webhook_enabled')} />
              {webhookOn && (
                <>
                  <TextField name="notification_webhook_url" label={t(lang, 'webhookUrl')} help={t(lang, 'webhookUrlHelp')} value={text(settings.notification_webhook_url)} onChange={value => set('notification_webhook_url', value)} type="url" placeholder="https://" error={error('notification_webhook_url')} />
                  <SegmentedField name="notification_webhook_method" label={t(lang, 'method')} value={text(settings.notification_webhook_method) || 'POST'} onChange={value => set('notification_webhook_method', value)} choices={[['POST', 'POST'], ['GET', 'GET']]} error={error('notification_webhook_method')} />
                  <SegmentedField name="notification_webhook_format" label={t(lang, 'format')} help={t(lang, 'formatHelp')} value={text(settings.notification_webhook_format) || 'json'} onChange={value => set('notification_webhook_format', value)} choices={[['json', t(lang, 'formatJson')], ['form', t(lang, 'formatForm')], ['text', t(lang, 'formatText')]]} error={error('notification_webhook_format')} />
                  <TextareaField name="notification_webhook_headers" label={t(lang, 'headers')} help={t(lang, 'headersHelp')} value={text(settings.notification_webhook_headers)} onChange={value => set('notification_webhook_headers', value)} rows={3} mono error={error('notification_webhook_headers')} />
                  <TemplateField lang={lang} name="notification_webhook_body" label={t(lang, 'body')} help={t(lang, 'bodyHelp')} value={text(settings.notification_webhook_body)} onChange={value => set('notification_webhook_body', value)} rows={6} error={error('notification_webhook_body')} onReset={() => set('notification_webhook_body', DEFAULT_NOTIFICATION_WEBHOOK_BODY)} />
                </>
              )}
            </Section>
          </TabPanel>
        )}

        {active === 'rules' && (
          <TabPanel id="rules">
            <Section title={t(lang, 'sectionTriggers')} description={t(lang, 'sectionTriggersHelp')}>
              <SwitchField name="offline_notify" label={t(lang, 'offlineNotify')} help={t(lang, 'offlineNotifyHelp')} checked={offlineOn} onChange={value => set('tg_notify', value ? offlineMinutes : '0')} />
              {offlineOn && <NumberField name="tg_notify" label={t(lang, 'offlineDelay')} help={t(lang, 'offlineDelayHelp')} unit={t(lang, 'unitMinutes')} min={1} max={30} value={text(settings.tg_notify)} onChange={value => { set('tg_notify', value); if (Number(value) > 0) setOfflineMinutes(value) }} error={error('tg_notify')} />}
              <SwitchField name="expiry_notify" label={t(lang, 'expiryNotify')} help={t(lang, 'expiryNotifyHelp')} checked={expiryOn} onChange={value => set('expire_reminder', value ? expiryDays : '0')} />
              {expiryOn && (
                <>
                  <NumberField name="expire_reminder" label={t(lang, 'expiryReminder')} unit={t(lang, 'unitDays')} min={1} max={365} value={text(settings.expire_reminder)} onChange={value => { set('expire_reminder', value); if (Number(value) > 0) setExpiryDays(value) }} error={error('expire_reminder')} />
                  <SelectField name="expire_notification_time" label={t(lang, 'notificationHour')} help={t(lang, 'notificationHourHelp')} value={text(settings.expire_notification_time ?? 12)} onChange={value => set('expire_notification_time', value)} choices={HOURS} error={error('expire_notification_time')} />
                </>
              )}
              <SwitchField name="traffic_notify" label={t(lang, 'trafficNotify')} help={t(lang, 'trafficNotifyHelp')} checked={trafficOn} onChange={value => set('traffic_alert_threshold', value ? trafficPercent : '0')} />
              {trafficOn && <NumberField name="traffic_alert_threshold" label={t(lang, 'trafficThreshold')} unit="%" min={1} max={100} value={text(settings.traffic_alert_threshold)} onChange={value => { set('traffic_alert_threshold', value); if (Number(value) > 0) setTrafficPercent(value) }} error={error('traffic_alert_threshold')} />}
            </Section>
            <Section title={t(lang, 'resourceRules')} description={t(lang, 'resourceRulesHelp')}>
              <ResourceRules lang={lang} settings={settings} errors={errors} servers={servers} onChange={rules => onChange({ ...settings, resource_alert_rules: rules })} />
            </Section>
          </TabPanel>
        )}

        {active === 'template' && (
          <TabPanel id="template">
            <Section title={t(lang, 'sectionMessage')} description={t(lang, 'sectionMessageHelp')}>
              <TemplateField lang={lang} name="notification_template" label={t(lang, 'template')} help={t(lang, 'templateHelp')} value={text(settings.notification_template)} onChange={value => set('notification_template', value)} rows={6} error={error('notification_template')} onReset={() => set('notification_template', DEFAULT_NOTIFICATION_TEMPLATE)} />
              <SelectField name="notification_timezone" label={t(lang, 'timezone')} help={t(lang, 'timezoneHelp')} value={text(settings.notification_timezone) || 'UTC'} onChange={value => set('notification_timezone', value)} choices={TIMEZONES.map(zone => [zone, zone] as const)} error={error('notification_timezone')} />
            </Section>
          </TabPanel>
        )}
      </SettingsFrame>
    </div>
  )
}
