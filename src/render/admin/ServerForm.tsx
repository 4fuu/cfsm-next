import { useEffect, useRef, type FormEvent } from 'react'

import type { LiveServer } from '../../shared/types.ts'
import { t } from './i18n.ts'
import type { Lang, ServerDraft } from './types.ts'
import { InstallCommand } from './ServerList.tsx'
import { Button, SelectField, TextareaField, TextField } from './ui.tsx'

const YES_NO = [['1', '是'], ['0', '否']] as const

export function ServerForm({ lang, draft, errors, pending, host, apiSecret, server, onChange, onSubmit, onCancel }: {
  lang: Lang
  draft: ServerDraft
  errors: Record<string, string>
  pending: boolean
  host: string
  apiSecret?: string
  server?: LiveServer
  onChange: (draft: ServerDraft) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const yesNo = YES_NO.map(([value, label]) => [value, t(lang, label === '是' ? 'yes' : 'no')] as const)
  const formRef = useRef<HTMLFormElement>(null)
  const errorKey = Object.keys(errors).join(',')

  useEffect(() => {
    if (!errorKey) return
    const first = errorKey.split(',')[0]
    const field = first ? formRef.current?.elements.namedItem(first) : null
    if (field instanceof HTMLElement) {
      field.focus({ preventScroll: true })
      field.scrollIntoView({ block: 'center' })
    }
  }, [errorKey])

  return (
    <div className="space-y-4">
      <form ref={formRef} noValidate className="space-y-8" onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit() }}>
        <fieldset className="space-y-4">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'basic')}</legend>
          <TextField name="name" label={t(lang, 'name')} value={draft.name} onChange={value => onChange({ ...draft, name: value })} error={errors.name} required />
          <TextField name="server_group" label={t(lang, 'group')} value={draft.server_group} onChange={value => onChange({ ...draft, server_group: value })} error={errors.server_group} />
          <TextField name="region" label={t(lang, 'region')} value={draft.region} onChange={value => onChange({ ...draft, region: value })} error={errors.region} help="US / HK / CN" />
          <TextField name="interface" label={t(lang, 'interface')} value={draft.interface} onChange={value => onChange({ ...draft, interface: value })} error={errors.interface} />
          <TextField name="tags" label={t(lang, 'tags')} value={draft.tags} onChange={value => onChange({ ...draft, tags: value })} error={errors.tags} />
          <TextareaField name="note" label={t(lang, 'note')} value={draft.note} onChange={value => onChange({ ...draft, note: value })} error={errors.note} rows={3} />
        </fieldset>

        <fieldset className="space-y-4 border-t pt-6">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'billing')}</legend>
          <TextField name="price" label={t(lang, 'price')} value={draft.price} onChange={value => onChange({ ...draft, price: value })} error={errors.price} />
          <TextField name="currency" label={t(lang, 'currency')} value={draft.currency} onChange={value => onChange({ ...draft, currency: value })} error={errors.currency} />
          <SelectField name="billing_cycle" label={t(lang, 'billingCycle')} value={draft.billing_cycle} onChange={value => onChange({ ...draft, billing_cycle: value })} choices={[['month', t(lang, 'monthly')], ['year', t(lang, 'yearly')], ['once', t(lang, 'oneTime')]]} error={errors.billing_cycle} />
          <SelectField name="auto_renewal" label={t(lang, 'autoRenewal')} value={draft.auto_renewal ? '1' : '0'} onChange={value => onChange({ ...draft, auto_renewal: value === '1' })} choices={yesNo} error={errors.auto_renewal} />
          <TextField name="expire_date" label={t(lang, 'expireDate')} value={draft.expire_date} onChange={value => onChange({ ...draft, expire_date: value })} type="date" error={errors.expire_date} />
          <TextField name="traffic_limit" label={t(lang, 'trafficLimit')} value={draft.traffic_limit} onChange={value => onChange({ ...draft, traffic_limit: value })} error={errors.traffic_limit} />
          <SelectField name="traffic_calc_type" label={t(lang, 'trafficCalculation')} value={draft.traffic_calc_type} onChange={value => onChange({ ...draft, traffic_calc_type: value })} choices={[['total', t(lang, 'total')], ['monthly', t(lang, 'monthlyTraffic')]]} error={errors.traffic_calc_type} />
          <TextField name="traffic_alert_percent" label={t(lang, 'trafficAlertPercent')} value={draft.traffic_alert_percent} onChange={value => onChange({ ...draft, traffic_alert_percent: value })} type="number" min={0} max={100} error={errors.traffic_alert_percent} />
          <TextField name="rx_correction" label={t(lang, 'rxCorrection')} value={draft.rx_correction} onChange={value => onChange({ ...draft, rx_correction: value })} type="number" min={0} max={1000000} error={errors.rx_correction} />
          <TextField name="tx_correction" label={t(lang, 'txCorrection')} value={draft.tx_correction} onChange={value => onChange({ ...draft, tx_correction: value })} type="number" min={0} max={1000000} error={errors.tx_correction} />
        </fieldset>

        <fieldset className="space-y-4 border-t pt-6">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'agent')}</legend>
          <TextField name="reset_day" label={t(lang, 'resetDay')} value={String(draft.reset_day)} onChange={value => onChange({ ...draft, reset_day: Number(value) })} type="number" min={0} max={31} error={errors.reset_day} />
          <SelectField name="collect_interval" label={t(lang, 'collectInterval')} value={String(draft.collect_interval)} onChange={value => onChange({ ...draft, collect_interval: Number(value) })} choices={([[0, t(lang, 'auto')], [1, '1m'], [2, '2m'], [5, '5m'], [10, '10m']] as const).map(([value, label]) => [String(value), label] as const)} error={errors.collect_interval} />
          <SelectField name="report_interval" label={t(lang, 'reportInterval')} value={String(draft.report_interval)} onChange={value => onChange({ ...draft, report_interval: Number(value) })} choices={[30, 60, 120, 180].map(value => [String(value), `${value}${t(lang, 'seconds')}`] as const)} error={errors.report_interval} />
          <SelectField name="wss_report_interval" label={t(lang, 'wsReportInterval')} value={String(draft.wss_report_interval)} onChange={value => onChange({ ...draft, wss_report_interval: Number(value) })} choices={[1, 2, 5].map(value => [String(value), `${value}${t(lang, 'seconds')}`] as const)} error={errors.wss_report_interval} />
          <SelectField name="connection_mode" label={t(lang, 'connectionMode')} value={draft.connection_mode} onChange={value => onChange({ ...draft, connection_mode: value })} choices={[['auto', t(lang, 'auto')], ['http', t(lang, 'http')]]} error={errors.connection_mode} />
          <SelectField name="ping_mode" label={t(lang, 'pingMode')} value={draft.ping_mode} onChange={value => onChange({ ...draft, ping_mode: value })} choices={[['tcp', t(lang, 'tcp')], ['icmp', t(lang, 'icmp')]]} error={errors.ping_mode} />
          <SelectField name="offline_notify_disabled" label={t(lang, 'disableOfflineNotification')} value={draft.offline_notify_disabled ? '1' : '0'} onChange={value => onChange({ ...draft, offline_notify_disabled: value === '1' })} choices={yesNo} error={errors.offline_notify_disabled} />
          <SelectField name="is_hidden" label={t(lang, 'hiddenServer')} value={draft.is_hidden ? '1' : '0'} onChange={value => onChange({ ...draft, is_hidden: value === '1' })} choices={yesNo} error={errors.is_hidden} />
        </fieldset>

        <fieldset className="space-y-4 border-t pt-6">
          <legend className="mb-4 text-sm font-medium">{t(lang, 'probes')}</legend>
          <TextField name="custom_ct" label={t(lang, 'ct')} value={draft.custom_ct} onChange={value => onChange({ ...draft, custom_ct: value })} error={errors.custom_ct} />
          <TextField name="custom_cu" label={t(lang, 'cu')} value={draft.custom_cu} onChange={value => onChange({ ...draft, custom_cu: value })} error={errors.custom_cu} />
          <TextField name="custom_cm" label={t(lang, 'cm')} value={draft.custom_cm} onChange={value => onChange({ ...draft, custom_cm: value })} error={errors.custom_cm} />
          <TextField name="custom_bd" label={t(lang, 'bgp')} value={draft.custom_bd} onChange={value => onChange({ ...draft, custom_bd: value })} error={errors.custom_bd} />
          {[1, 2, 3, 4].map(number => {
            const key = `node_${number}` as keyof ServerDraft
            return <TextField key={key} name={key} label={t(lang, 'nodeN', { n: number })} value={String(draft[key])} onChange={value => onChange({ ...draft, [key]: value })} error={errors[key]} />
          })}
        </fieldset>

        <div className="flex flex-col-reverse gap-2 border-t pt-4 min-[420px]:flex-row min-[420px]:justify-end">
          <Button variant="quiet" onClick={onCancel}>{t(lang, 'cancel')}</Button>
          <Button type="submit" variant="primary" disabled={pending}>{pending ? t(lang, 'saving') : t(lang, 'save')}</Button>
        </div>
      </form>
      {server && apiSecret && <InstallCommand lang={lang} host={host} secret={apiSecret} server={server} />}
    </div>
  )
}
