import { useEffect, useRef, useState, type FormEvent } from 'react'

import type { LiveServer } from '../../shared/types.ts'
import { NumberField, SaveBar, Section, SegmentedField, SelectField, SwitchField, TabPanel, Tabs, TagField, TextareaField, TextField } from './controls.tsx'
import { messageText, t, type MessageKey } from './i18n.ts'
import { InstallCommand } from './ServerList.tsx'
import { CURRENCIES, formatTrafficLimit, parseTrafficLimit, probeHostKey, probeName, PROBE_KEYS, text, TRAFFIC_UNITS, type ProbeKey } from './settings.ts'
import type { AdminNotice, AdminSettings, Lang, ServerDraft } from './types.ts'

interface TabSpec {
  id: string
  label: MessageKey
  fields: readonly string[]
}

const TABS: readonly TabSpec[] = [
  { id: 'basic', label: 'tabBasic', fields: ['name', 'server_group', 'region', 'tags', 'note'] },
  { id: 'billing', label: 'tabBilling', fields: ['price', 'currency', 'billing_cycle', 'auto_renewal', 'expire_date', 'traffic_limit', 'traffic_calc_type', 'traffic_alert_percent', 'reset_day', 'rx_correction', 'tx_correction'] },
  { id: 'agent', label: 'tabAgent', fields: ['collect_interval', 'report_interval', 'wss_report_interval', 'connection_mode', 'ping_mode', 'interface', 'offline_notify_disabled', 'is_hidden'] },
  { id: 'probes', label: 'tabProbes', fields: PROBE_KEYS.map(probeHostKey) },
]

const seconds = (_lang: Lang, values: readonly number[]) => values.map(value => [String(value), `${value}s`] as const)

export function ServerForm({ lang, draft, errors, pending, dirty, notice, host, apiSecret, server, settings, onChange, onSubmit, onCancel }: {
  lang: Lang
  draft: ServerDraft
  errors: Record<string, string>
  pending: boolean
  dirty: boolean
  notice: AdminNotice | null
  host: string
  apiSecret?: string
  server?: LiveServer
  settings: AdminSettings
  onChange: (draft: ServerDraft) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const [active, setActive] = useState(TABS[0]!.id)
  const errorKey = Object.keys(errors).join(',')
  const limit = parseTrafficLimit(draft.traffic_limit)
  const set = <K extends keyof ServerDraft>(key: K, value: ServerDraft[K]) => onChange({ ...draft, [key]: value })
  const error = (field: string) => errors[field]

  const seen = useRef('')
  const toFocus = useRef<string | null>(null)

  useEffect(() => {
    // A new error opens the tab that holds its field; a tab the reader opens afterwards is left alone.
    if (errorKey !== seen.current) {
      seen.current = errorKey
      const field = errorKey.split(',')[0]
      toFocus.current = field ?? null
      const tab = field ? TABS.find(item => item.fields.includes(field)) : undefined
      if (tab && tab.id !== active) setActive(tab.id)
    }
    const field = toFocus.current
    if (!field) return
    const element = document.querySelector<HTMLElement>(`[name="${field.replace(/["\\]/g, '\\$&')}"]`)
    if (!element) return
    toFocus.current = null
    element.focus({ preventScroll: true })
    element.scrollIntoView?.({ block: 'center' })
  }, [errorKey, active])

  const showNotice = notice && (notice.kind === 'error' || !dirty)
  const status = showNotice
    ? <span role={notice.kind === 'error' ? 'alert' : 'status'} className={notice.kind === 'error' ? 'text-destructive' : 'text-foreground'}>{messageText(lang, notice.message)}{notice.detail ? ` ${notice.detail}` : ''}</span>
    : <span className="text-muted-foreground">{dirty ? t(lang, 'serverUnsaved') : draft.id ? t(lang, 'noUnsaved') : t(lang, 'serverNewHint')}</span>

  return (
    <div className="space-y-4">
      <form noValidate onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit() }}>
        <Tabs label={t(lang, 'serverViews')} dirtyLabel={t(lang, 'tabHasChanges')} tabs={TABS.map(tab => ({ id: tab.id, label: t(lang, tab.label) }))} active={active} onChange={setActive} />
        <div className="mt-4">
          {active === 'basic' && (
            <TabPanel id="basic">
              <Section title={t(lang, 'basic')} description={t(lang, 'basicHelp')}>
                <TextField name="name" label={t(lang, 'name')} value={draft.name} onChange={value => set('name', value)} error={error('name')} required />
                <TextField name="server_group" label={t(lang, 'group')} help={t(lang, 'groupHelp')} value={draft.server_group} onChange={value => set('server_group', value)} error={error('server_group')} />
                <TextField name="region" label={t(lang, 'region')} help={t(lang, 'regionHelp')} placeholder="HK" value={draft.region} onChange={value => set('region', value)} error={error('region')} />
                <TagField lang={lang} name="tags" label={t(lang, 'tags')} help={t(lang, 'tagsHelp')} value={draft.tags} onChange={value => set('tags', value)} error={error('tags')} />
                <TextareaField name="note" label={t(lang, 'note')} value={draft.note} onChange={value => set('note', value)} rows={3} error={error('note')} />
              </Section>
            </TabPanel>
          )}

          {active === 'billing' && (
            <TabPanel id="billing">
              <Section title={t(lang, 'billing')} description={t(lang, 'billingHelp')}>
                <TextField name="price" label={t(lang, 'price')} help={t(lang, 'priceHelp')} inputMode="decimal" value={draft.price} onChange={value => set('price', value)} error={error('price')} />
                <SelectField name="currency" label={t(lang, 'currency')} value={draft.currency} onChange={value => set('currency', value)} choices={CURRENCIES.map(([symbol, code]) => [symbol, `${symbol} · ${code}`] as const)} error={error('currency')} />
                <SelectField name="billing_cycle" label={t(lang, 'billingCycle')} value={draft.billing_cycle} onChange={value => set('billing_cycle', value)} choices={[['month', t(lang, 'monthly')], ['quarter', t(lang, 'quarterly')], ['half_year', t(lang, 'semiannual')], ['year', t(lang, 'yearly')], ['two_years', t(lang, 'biennial')], ['three_years', t(lang, 'triennial')], ['once', t(lang, 'oneTime')]]} error={error('billing_cycle')} />
                <SwitchField name="auto_renewal" label={t(lang, 'autoRenewal')} help={t(lang, 'autoRenewalHelp')} checked={draft.auto_renewal} onChange={value => set('auto_renewal', value)} error={error('auto_renewal')} />
                <TextField name="expire_date" label={t(lang, 'expireDate')} help={t(lang, 'expireDateHelp')} type="date" value={draft.expire_date} onChange={value => set('expire_date', value)} error={error('expire_date')} />
              </Section>
              <Section title={t(lang, 'traffic')} description={t(lang, 'trafficHelp')}>
                <NumberField name="traffic_limit_amount" label={t(lang, 'trafficLimit')} help={t(lang, 'trafficLimitHelp')} min={0} step="any" value={limit.amount} onChange={value => set('traffic_limit', formatTrafficLimit(value, limit.unit))} error={error('traffic_limit')} />
                <SelectField name="traffic_limit_unit" label={t(lang, 'trafficUnit')} value={limit.unit} onChange={value => set('traffic_limit', formatTrafficLimit(limit.amount, value))} choices={TRAFFIC_UNITS.map(unit => [unit, unit] as const)} />
                <SegmentedField name="traffic_calc_type" label={t(lang, 'trafficCalculation')} help={t(lang, 'trafficCalculationHelp')} value={draft.traffic_calc_type} onChange={value => set('traffic_calc_type', value)} choices={[['total', t(lang, 'total')], ['monthly', t(lang, 'monthlyTraffic')]]} error={error('traffic_calc_type')} />
                <NumberField name="traffic_alert_percent" label={t(lang, 'trafficAlertPercent')} help={t(lang, 'trafficAlertPercentHelp')} unit="%" min={0} max={100} value={draft.traffic_alert_percent} onChange={value => set('traffic_alert_percent', value)} error={error('traffic_alert_percent')} />
                <NumberField name="reset_day" label={t(lang, 'resetDay')} help={t(lang, 'resetDayHelp')} min={0} max={31} value={String(draft.reset_day)} onChange={value => set('reset_day', Number(value))} error={error('reset_day')} />
              </Section>
              <Section title={t(lang, 'trafficCorrection')} description={t(lang, 'trafficCorrectionHelp')}>
                <NumberField name="rx_correction" label={t(lang, 'rxCorrection')} unit="GB" min={0} max={1000000} step="any" value={draft.rx_correction} onChange={value => set('rx_correction', value)} error={error('rx_correction')} />
                <NumberField name="tx_correction" label={t(lang, 'txCorrection')} unit="GB" min={0} max={1000000} step="any" value={draft.tx_correction} onChange={value => set('tx_correction', value)} error={error('tx_correction')} />
              </Section>
            </TabPanel>
          )}

          {active === 'agent' && (
            <TabPanel id="agent">
              <Section title={t(lang, 'agent')} description={t(lang, 'agentHelp')}>
                <SegmentedField name="collect_interval" label={t(lang, 'collectInterval')} help={t(lang, 'collectIntervalHelp')} value={String(draft.collect_interval)} onChange={value => set('collect_interval', Number(value))} choices={[['0', t(lang, 'auto')], ['1', '1s'], ['2', '2s'], ['5', '5s'], ['10', '10s']]} error={error('collect_interval')} />
                <SegmentedField name="report_interval" label={t(lang, 'reportInterval')} help={t(lang, 'reportIntervalHelp')} value={String(draft.report_interval)} onChange={value => set('report_interval', Number(value))} choices={seconds(lang, [30, 60, 120, 180])} error={error('report_interval')} />
                <SegmentedField name="wss_report_interval" label={t(lang, 'wsReportInterval')} help={t(lang, 'wsReportIntervalHelp')} value={String(draft.wss_report_interval)} onChange={value => set('wss_report_interval', Number(value))} choices={seconds(lang, [1, 2, 3, 4, 5])} error={error('wss_report_interval')} />
                <SegmentedField name="connection_mode" label={t(lang, 'connectionMode')} help={t(lang, 'connectionModeHelp')} value={draft.connection_mode} onChange={value => set('connection_mode', value)} choices={[['auto', t(lang, 'auto')], ['http', t(lang, 'http')]]} error={error('connection_mode')} />
                <SegmentedField name="ping_mode" label={t(lang, 'pingMode')} help={t(lang, 'pingModeHelp')} value={draft.ping_mode} onChange={value => set('ping_mode', value)} choices={[['tcp', t(lang, 'tcp')], ['icmp', t(lang, 'icmp')]]} error={error('ping_mode')} />
                <TextField name="interface" label={t(lang, 'interface')} help={t(lang, 'interfaceHelp')} placeholder="eth0" value={draft.interface} onChange={value => set('interface', value)} error={error('interface')} />
                <SwitchField name="offline_notify" label={t(lang, 'offlineNotifyOn')} help={t(lang, 'offlineNotifyOnHelp')} checked={!draft.offline_notify_disabled} onChange={value => set('offline_notify_disabled', !value)} error={error('offline_notify_disabled')} />
                <SwitchField name="visible" label={t(lang, 'visibleOnStatus')} help={t(lang, 'visibleOnStatusHelp')} checked={!draft.is_hidden} onChange={value => set('is_hidden', !value)} error={error('is_hidden')} />
              </Section>
            </TabPanel>
          )}

          {active === 'probes' && (
            <TabPanel id="probes">
              <Section title={t(lang, 'probes')} description={t(lang, 'probesHelp')} grid>
                {PROBE_KEYS.map((key: ProbeKey) => {
                  const host_ = probeHostKey(key)
                  const fallback = text(settings[host_])
                  return (
                    <TextField key={key} name={host_} label={probeName(lang, key, settings)} help={fallback ? t(lang, 'probeUsesSiteDefault', { host: fallback }) : t(lang, 'probeOffByDefault')} value={draft[host_ as keyof ServerDraft] as string} onChange={value => set(host_ as keyof ServerDraft, value as never)} placeholder={fallback || t(lang, 'probeHostPlaceholder')} error={error(host_)} wide />
                  )
                })}
              </Section>
            </TabPanel>
          )}
        </div>
        <SaveBar dirty={dirty} pending={pending} status={status} saveLabel={pending ? t(lang, 'saving') : t(lang, 'save')} discardLabel={t(lang, 'cancel')} onSave={onSubmit} onDiscard={onCancel} canDiscard canSave={!draft.id || dirty} />
      </form>
      {server && <InstallCommand lang={lang} host={host} secret={apiSecret} server={server} />}
    </div>
  )
}
