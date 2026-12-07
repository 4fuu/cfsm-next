import type { AdminUsage, SettingsPageProps, UsageNumbers } from './types.ts'
import { Button, SaveBar, SecretField, Section, TextField } from './controls.tsx'
import { messageText, t, type MessageKey } from './i18n.ts'
import { text } from './settings.ts'
import { PageHeader } from './ui.tsx'

type UsageFigure = { [K in keyof UsageNumbers]: UsageNumbers[K] extends number ? K : never }[keyof UsageNumbers]

const ROWS: ReadonlyArray<readonly [UsageFigure, MessageKey, string]> = [
  ['rowsRead', 'rowsRead', ''],
  ['rowsWritten', 'rowsWritten', ''],
  ['workersRequests', 'workerRequests', ''],
  ['durableObjectsRequests', 'doRequests', ''],
  ['durableObjectsHttpRequests', 'doHttpRequests', ''],
  ['durableObjectsInboundWebSocketMessages', 'doInboundMessages', ''],
  ['durableObjectsOutboundWebSocketMessages', 'doOutboundMessages', ''],
  ['durableObjectsDuration', 'duration', 'GB·s'],
]

function figure(value: number, unit: string): string {
  const number = unit ? value.toLocaleString('en-US', { maximumFractionDigits: 2 }) : Math.round(value).toLocaleString('en-US')
  return unit ? `${number} ${unit}` : number
}

export function UsageSettings({ lang, settings, errors, pending, notice, dirtyCount, usage, queryPending, onChange, onSave, onDiscard, onQuery }: SettingsPageProps & {
  usage: AdminUsage | null | undefined
  queryPending: boolean
  onQuery: () => void
}) {
  const set = (key: string, value: string) => onChange({ ...settings, [key]: value })
  const showNotice = notice && (notice.kind === 'error' || dirtyCount === 0)
  const status = showNotice
    ? <span role={notice.kind === 'error' ? 'alert' : 'status'} className={notice.kind === 'error' ? 'text-destructive' : 'text-foreground'}>{messageText(lang, notice.message)}{notice.detail ? ` ${notice.detail}` : ''}</span>
    : <span className="text-muted-foreground">{dirtyCount > 0 ? t(lang, 'unsavedCount', { n: dirtyCount }) : t(lang, 'noUnsaved')}</span>

  return (
    <div className="space-y-4">
      <PageHeader title={t(lang, 'usageTitle')} description={t(lang, 'usageHelp')} />
      <Section title={t(lang, 'usageCredentials')} description={t(lang, 'usageCredentialsHelp')}>
        <TextField name="cloudflare_account_id" label={t(lang, 'cloudflareAccount')} value={text(settings.cloudflare_account_id)} onChange={value => set('cloudflare_account_id', value)} error={errors.cloudflare_account_id} />
        <SecretField lang={lang} name="cloudflare_token" label={t(lang, 'cloudflareToken')} help={t(lang, 'cloudflareTokenHelp')} value={text(settings.cloudflare_token)} onChange={value => set('cloudflare_token', value)} error={errors.cloudflare_token} />
        <div className="flex justify-end py-3.5">
          <Button variant="primary" onClick={onQuery} disabled={queryPending}>{queryPending ? t(lang, 'querying') : t(lang, 'queryUsage')}</Button>
        </div>
      </Section>
      <Section title={t(lang, 'usageToday')} description={usage?.today.durableObjectsRequestsEstimated ? t(lang, 'usageEstimated') : undefined}>
        {usage ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[28rem] border-collapse text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2.5 font-medium">{t(lang, 'usage')}</th><th className="py-2.5 text-right font-medium">{t(lang, 'today')}</th><th className="py-2.5 text-right font-medium">{t(lang, 'yesterday')}</th></tr></thead>
              <tbody>{ROWS.map(([key, label, unit]) => <tr key={key} className="h-12 border-b last:border-0"><th className="py-2 text-left font-normal">{t(lang, label)}</th><td className="tnum py-2 text-right">{figure(usage.today[key], unit)}</td><td className="tnum py-2 text-right">{figure(usage.yesterday[key], unit)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : <p className="py-6 text-center text-xs text-muted-foreground">{t(lang, 'noUsage')}</p>}
      </Section>
      <SaveBar dirty={dirtyCount > 0} pending={pending} status={status} saveLabel={pending ? t(lang, 'saving') : t(lang, 'saveChanges')} discardLabel={t(lang, 'discard')} onSave={onSave} onDiscard={onDiscard} />
    </div>
  )
}
