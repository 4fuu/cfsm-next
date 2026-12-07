import { useEffect, useState } from 'react'

import { Button, ChipSelect, Field, NumberField, SegmentedField, SelectField, TextField } from './controls.tsx'
import { t } from './i18n.ts'
import { MAX_RULES, newRule, readRules, RULE_METRICS } from './settings.ts'
import type { LiveServer } from '../../shared/types.ts'
import type { AdminResourceRule, AdminSettings, Lang } from './types.ts'

/**
 * The resource alert rules as a list of forms rather than one JSON box. The
 * rules are edited in a draft of their own, so loading them changes nothing
 * until the reader changes something.
 */
export function ResourceRules({ lang, settings, errors, servers, onChange }: {
  lang: Lang
  settings: AdminSettings
  errors: Record<string, string>
  servers: LiveServer[]
  onChange: (rules: AdminResourceRule[]) => void
}) {
  const stored = JSON.stringify(settings.resource_alert_rules ?? null)
  const [draft, setDraft] = useState<AdminResourceRule[] | null>(null)

  useEffect(() => { setDraft(null) }, [stored])

  const rules = draft ?? readRules(settings.resource_alert_rules)
  const update = (next: AdminResourceRule[]) => {
    setDraft(next)
    onChange(next)
  }
  const patch = (id: string, fields: Partial<AdminResourceRule>) => update(rules.map(rule => rule.id === id ? { ...rule, ...fields } : rule))

  if (rules.length === 0) {
    return (
      <div className="py-6 text-center">
        <p className="text-sm font-medium">{t(lang, 'noRules')}</p>
        <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">{t(lang, 'noRulesHelp')}</p>
        <Button variant="secondary" className="mt-3" onClick={() => update([newRule(rules)])}>{t(lang, 'addRule')}</Button>
      </div>
    )
  }

  return (
    <div className="space-y-3 py-3.5">
      {rules.map((rule, index) => {
        const metric = RULE_METRICS.find(item => item.value === rule.metric) ?? RULE_METRICS[0]
        const scoped = (rule.servers?.length ?? 0) > 0
        const continuous = rule.mode === 'continuous'
        const error = errors[`resource_alert_rules.${rule.id}`]
        return (
          <div key={rule.id} className="rounded-xl border px-3.5">
            <div className="flex items-center justify-between gap-2 border-b py-2">
              <h4 className="text-sm font-medium">{t(lang, 'ruleN', { n: index + 1 })}</h4>
              <Button variant="quiet" className="h-9 px-2 text-xs" onClick={() => update(rules.filter(item => item.id !== rule.id))}>{t(lang, 'removeRule')}</Button>
            </div>
            <div className="divide-y">
              <TextField name={`rule.${rule.id}.name`} label={t(lang, 'ruleName')} help={t(lang, 'ruleNameHelp')} value={rule.name ?? ''} onChange={value => patch(rule.id, { name: value })} />
              <SelectField name={`rule.${rule.id}.metric`} label={t(lang, 'ruleMetric')} value={rule.metric} onChange={value => patch(rule.id, { metric: value })} choices={RULE_METRICS.map(item => [item.value, t(lang, item.label)] as const)} />
              <NumberField name={`rule.${rule.id}.threshold`} label={t(lang, 'ruleThreshold')} help={t(lang, 'ruleThresholdHelp', { unit: metric.unit || t(lang, 'unitCount') })} unit={metric.unit || undefined} min={0} step="any" value={String(rule.threshold)} onChange={value => patch(rule.id, { threshold: Number(value) })} />
              <SegmentedField name={`rule.${rule.id}.scope`} label={t(lang, 'ruleScope')} value={scoped ? 'selected' : 'all'} onChange={value => patch(rule.id, { servers: value === 'selected' ? rule.servers ?? [] : [] })} choices={[['all', t(lang, 'scopeAllServers')], ['selected', t(lang, 'scopeSelectedServers')]]} />
              {scoped && (
                <Field id={`field-rule.${rule.id}.servers`} label={t(lang, 'ruleServers')} help={servers.length === 0 ? t(lang, 'ruleNoServers') : t(lang, 'ruleServersHelp')} group>
                  <ChipSelect label={t(lang, 'ruleServers')} options={servers.map(server => [server.id, server.name] as const)} selected={rule.servers ?? []} onChange={next => patch(rule.id, { servers: next })} disabled={servers.length === 0} />
                </Field>
              )}
              <SegmentedField name={`rule.${rule.id}.mode`} label={t(lang, 'ruleRepeat')} help={t(lang, 'ruleRepeatHelp')} value={continuous ? 'continuous' : 'once'} onChange={value => patch(rule.id, { mode: value })} choices={[['once', t(lang, 'repeatOnce')], ['continuous', t(lang, 'repeatContinuous')]]} />
              {continuous && <NumberField name={`rule.${rule.id}.interval`} label={t(lang, 'ruleInterval')} unit={t(lang, 'unitMinutes')} min={5} max={1440} value={String(rule.intervalMinutes ?? 5)} onChange={value => patch(rule.id, { intervalMinutes: Number(value) })} />}
              {error && <p role="alert" className="py-3 text-xs text-destructive">{error}</p>}
            </div>
          </div>
        )
      })}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => update([...rules, newRule(rules)])} disabled={rules.length >= MAX_RULES}>{t(lang, 'addRule')}</Button>
        {rules.length >= MAX_RULES && <p className="text-xs text-muted-foreground">{t(lang, 'ruleLimit', { n: MAX_RULES })}</p>}
      </div>
    </div>
  )
}
