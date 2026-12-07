import { useState } from 'react'

import { Button, ChipSelect, Field, NumberField, SecretField, Section, SegmentedField, SelectField, SwitchField, TabPanel, TextareaField, TextField } from './controls.tsx'
import { t, type MessageKey } from './i18n.ts'
import { SettingsFrame, type SettingsTab } from './SettingsFrame.tsx'
import { bool, fieldChanged, probeHostKey, probeName, probeSelection, PROBE_KEYS, readTheme, text, writeTheme, type ProbeKey, type ThemeValues } from './settings.ts'
import type { SettingsPageProps } from './types.ts'
import { PageHeader } from './ui.tsx'

interface TabSpec extends Omit<SettingsTab, 'label'> {
  label: MessageKey
}

const TABS: readonly TabSpec[] = [
  { id: 'general', label: 'tabGeneral', fields: ['site_title', 'favicon', 'default_language', 'is_public'] },
  { id: 'appearance', label: 'tabAppearance', fields: ['theme_options.color_mode', 'theme_options.notice', 'theme_options.footer', 'theme_options.hero_peak', 'theme_options.primary_currency', 'theme_options.live_rates', 'theme_options.pond', 'theme_options.scene', 'theme_options.pond_fish', 'theme_options.pond_feed'] },
  { id: 'content', label: 'tabContent', fields: ['theme_options.show_summary', 'theme_options.show_globe', 'theme_options.show_toolbar', 'theme_options.show_groups', 'theme_options.show_price', 'show_price', 'theme_options.show_cost', 'show_expire', 'show_tf', 'theme_options.show_ping'] },
  { id: 'latency', label: 'tabLatency', fields: ['show_three_net_details', 'theme_options.ping_style', 'theme_options.ping_layout', 'theme_options.empty_ping_mode', 'theme_options.ping_probes'] },
  { id: 'security', label: 'tabSecurity', fields: ['username', 'current_password', 'password', 'password_confirm', 'app_password', 'turnstile_enabled', 'turnstile_login_enabled', 'turnstile_site_key', 'turnstile_secret_key'] },
  { id: 'data', label: 'tabData', fields: ['history_retention_days', 'history_max_mb', 'frontend_ws_timeout_minutes', 'wss_report_enabled'] },
  { id: 'probes', label: 'tabProbeNames', fields: PROBE_KEYS.flatMap(key => [`${probeHostKey(key)}_name`, probeHostKey(key)]) },
  { id: 'legacy', label: 'tabLegacy', fields: ['display_mode', 'preferred_theme', 'long_history_points', 'auto_discovery'] },
]

function flag(value: boolean): string {
  return value ? 'true' : 'false'
}

export function SiteSettings({ lang, settings, baseline, errors, pending, notice, dirtyCount, onChange, onSave, onDiscard }: SettingsPageProps) {
  const [active, setActive] = useState(TABS[0]!.id)
  const [confirm, setConfirm] = useState('')
  const [mismatch, setMismatch] = useState(false)
  const theme = readTheme(settings)
  const set = (key: string, value: unknown) => onChange({ ...settings, [key]: value })
  const setTheme = (patch: Partial<ThemeValues>) => onChange(writeTheme(settings, patch))
  const shown = mismatch ? { ...errors, password_confirm: t(lang, 'passwordMismatch') } : errors
  const error = (field: string) => shown[field]
  const tabs = TABS.map(tab => ({ ...tab, label: t(lang, tab.label), dirty: tab.fields.some(field => fieldChanged(settings, baseline, field)) }))
  const names: Record<string, string> = Object.fromEntries(PROBE_KEYS.map(key => [key, probeName(lang, key, settings)]))
  const priceShown = theme.show_price && bool(settings.show_price, true)
  const turnstileScope = bool(settings.turnstile_enabled) ? 'all' : bool(settings.turnstile_login_enabled) ? 'login' : 'off'
  const passwordSet = settings.password_configured === true
  const appPasswordSet = settings.app_password_configured === true
  const appPasswordRemoving = appPasswordSet && settings.app_password === ''

  const setPassword = (value: string) => {
    setMismatch(false)
    set('password', value || undefined)
    if (!value) setConfirm('')
  }
  const save = () => {
    if (text(settings.password) && text(settings.password) !== confirm) {
      setMismatch(true)
      return
    }
    onSave()
  }
  const setTurnstile = (scope: string) => {
    if (scope === 'all') onChange({ ...settings, turnstile_enabled: 'true' })
    else onChange({ ...settings, turnstile_enabled: 'false', turnstile_login_enabled: flag(scope === 'login') })
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t(lang, 'settings')} description={t(lang, 'settingsHelp')} />
      <SettingsFrame lang={lang} tabs={tabs} active={active} onTab={setActive} errors={shown} notice={notice} dirtyCount={dirtyCount} pending={pending} onSave={save} onDiscard={onDiscard}>
      {active === 'general' && (
        <TabPanel id="general">
          <Section title={t(lang, 'sectionSite')} description={t(lang, 'sectionSiteHelp')}>
            <TextField name="site_title" label={t(lang, 'siteTitle')} value={text(settings.site_title)} onChange={value => set('site_title', value)} error={error('site_title')} />
            <TextField name="favicon" label={t(lang, 'siteIcon')} help={t(lang, 'siteIconHelp')} value={text(settings.favicon)} onChange={value => set('favicon', value)} type="url" placeholder="https://" error={error('favicon')} />
            <SegmentedField name="default_language" label={t(lang, 'language')} help={t(lang, 'defaultLanguageHelp')} value={text(settings.default_language) || 'auto'} onChange={value => set('default_language', value)} choices={[['auto', t(lang, 'followSystem')], ['zh', t(lang, 'simplifiedChinese')], ['zh-TW', t(lang, 'traditionalChinese')], ['en', t(lang, 'english')]]} error={error('default_language')} />
            <SwitchField name="is_public" label={t(lang, 'publicSite')} help={t(lang, 'publicSiteHelp')} checked={bool(settings.is_public, true)} onChange={value => set('is_public', flag(value))} error={error('is_public')} />
          </Section>
        </TabPanel>
      )}

      {active === 'appearance' && (
        <TabPanel id="appearance">
          <Section title={t(lang, 'sectionTheme')} description={t(lang, 'sectionThemeHelp')}>
            <SegmentedField name="theme_options.color_mode" label={t(lang, 'themeColorMode')} help={t(lang, 'themeColorModeHelp')} value={theme.color_mode} onChange={value => setTheme({ color_mode: value })} choices={[['auto', t(lang, 'followSystem')], ['light', t(lang, 'light')], ['dark', t(lang, 'dark')]]} error={error('theme_options.color_mode')} />
            <TextareaField name="theme_options.notice" label={t(lang, 'notice')} help={t(lang, 'noticeHelp')} value={theme.notice} onChange={value => setTheme({ notice: value })} rows={3} error={error('theme_options.notice')} />
            <TextareaField name="theme_options.footer" label={t(lang, 'footer')} help={t(lang, 'footerHelp')} value={theme.footer} onChange={value => setTheme({ footer: value })} rows={2} error={error('theme_options.footer')} />
          </Section>
          <Section title={t(lang, 'sectionOverview')} description={t(lang, 'sectionOverviewHelp')}>
            <SegmentedField name="theme_options.hero_peak" label={t(lang, 'heroPeak')} help={t(lang, 'heroPeakHelp')} value={theme.hero_peak} onChange={value => setTheme({ hero_peak: value })} choices={[['cpu', 'CPU'], ['mem', t(lang, 'memory')], ['net', t(lang, 'bandwidth')]]} error={error('theme_options.hero_peak')} />
            <SegmentedField name="theme_options.primary_currency" label={t(lang, 'primaryCurrency')} help={t(lang, 'primaryCurrencyHelp')} value={theme.primary_currency} onChange={value => setTheme({ primary_currency: value })} choices={[['CNY', 'CNY'], ['USD', 'USD']]} error={error('theme_options.primary_currency')} />
            <SwitchField name="theme_options.live_rates" label={t(lang, 'liveRates')} help={t(lang, 'liveRatesHelp')} checked={theme.live_rates} onChange={value => setTheme({ live_rates: value })} error={error('theme_options.live_rates')} />
          </Section>
          <Section title={t(lang, 'sectionScene')} description={t(lang, 'sectionSceneHelp')}>
            <SwitchField name="theme_options.pond" label={t(lang, 'sceneEnabled')} help={t(lang, 'sceneEnabledHelp')} checked={theme.pond} onChange={value => setTheme({ pond: value })} error={error('theme_options.pond')} />
            <SegmentedField name="theme_options.scene" label={t(lang, 'sceneType')} value={theme.scene} onChange={value => setTheme({ scene: value })} choices={[['pond', t(lang, 'scenePond')], ['wraith', t(lang, 'sceneWraith')]]} disabled={!theme.pond} error={error('theme_options.scene')} />
            <SegmentedField name="theme_options.pond_fish" label={t(lang, 'pondFish')} help={t(lang, 'pondFishHelp')} value={theme.pond_fish} onChange={value => setTheme({ pond_fish: value })} choices={[['auto', t(lang, 'fishAuto')], ['few', t(lang, 'fishFew')], ['many', t(lang, 'fishMany')]]} disabled={!theme.pond} error={error('theme_options.pond_fish')} />
            <SwitchField name="theme_options.pond_feed" label={t(lang, 'pondFeed')} help={t(lang, 'pondFeedHelp')} checked={theme.pond_feed} onChange={value => setTheme({ pond_feed: value })} disabled={!theme.pond} error={error('theme_options.pond_feed')} />
          </Section>
        </TabPanel>
      )}

      {active === 'content' && (
        <TabPanel id="content">
          <Section title={t(lang, 'sectionPage')} description={t(lang, 'sectionPageHelp')}>
            <SwitchField name="theme_options.show_summary" label={t(lang, 'showSummary')} help={t(lang, 'showSummaryHelp')} checked={theme.show_summary} onChange={value => setTheme({ show_summary: value })} error={error('theme_options.show_summary')} />
            <SwitchField name="theme_options.show_globe" label={t(lang, 'showGlobe')} help={t(lang, 'showGlobeHelp')} checked={theme.show_globe} onChange={value => setTheme({ show_globe: value })} error={error('theme_options.show_globe')} />
            <SwitchField name="theme_options.show_toolbar" label={t(lang, 'showToolbar')} help={t(lang, 'showToolbarHelp')} checked={theme.show_toolbar} onChange={value => setTheme({ show_toolbar: value })} error={error('theme_options.show_toolbar')} />
            <SwitchField name="theme_options.show_groups" label={t(lang, 'showGroups')} help={t(lang, 'showGroupsHelp')} checked={theme.show_groups} onChange={value => setTheme({ show_groups: value })} error={error('theme_options.show_groups')} />
            <SwitchField name="theme_options.show_price" label={t(lang, 'showPrice')} help={t(lang, 'showPriceHelp')} checked={priceShown} onChange={value => onChange(writeTheme({ ...settings, show_price: flag(value) }, { show_price: value }))} error={error('theme_options.show_price') ?? error('show_price')} />
            <SwitchField name="theme_options.show_cost" label={t(lang, 'showCost')} help={priceShown ? t(lang, 'showCostHelp') : t(lang, 'showCostNeedsPrice')} checked={theme.show_cost} onChange={value => setTheme({ show_cost: value })} disabled={!priceShown} error={error('theme_options.show_cost')} />
            <SwitchField name="show_expire" label={t(lang, 'showExpire')} help={t(lang, 'showExpireHelp')} checked={bool(settings.show_expire, true)} onChange={value => set('show_expire', flag(value))} error={error('show_expire')} />
            <SwitchField name="show_tf" label={t(lang, 'showTf')} help={t(lang, 'showTfHelp')} checked={bool(settings.show_tf, true)} onChange={value => set('show_tf', flag(value))} error={error('show_tf')} />
            <SwitchField name="theme_options.show_ping" label={t(lang, 'showPing')} help={t(lang, 'showPingHelp')} checked={theme.show_ping} onChange={value => setTheme({ show_ping: value })} error={error('theme_options.show_ping')} />
          </Section>
        </TabPanel>
      )}

      {active === 'latency' && (
        <TabPanel id="latency">
          <Section title={t(lang, 'sectionLatency')} description={theme.show_ping ? t(lang, 'sectionLatencyHelp') : t(lang, 'latencyOffHelp')}>
            <SwitchField name="show_three_net_details" label={t(lang, 'showThreeNetDetails')} help={t(lang, 'showThreeNetDetailsHelp')} checked={bool(settings.show_three_net_details, true)} onChange={value => set('show_three_net_details', flag(value))} disabled={!theme.show_ping} error={error('show_three_net_details')} />
            <SegmentedField name="theme_options.ping_style" label={t(lang, 'pingStyle')} value={theme.ping_style} onChange={value => setTheme({ ping_style: value })} choices={[['blocks', t(lang, 'styleBlocks')], ['chart', t(lang, 'styleChart')], ['compact', t(lang, 'styleCompact')]]} disabled={!theme.show_ping} error={error('theme_options.ping_style')} />
            <SegmentedField name="theme_options.ping_layout" label={t(lang, 'pingLayout')} value={theme.ping_layout} onChange={value => setTheme({ ping_layout: value })} choices={[['rows', t(lang, 'layoutRows')], ['grid', t(lang, 'layoutGrid')]]} disabled={!theme.show_ping} error={error('theme_options.ping_layout')} />
            <SegmentedField name="theme_options.empty_ping_mode" label={t(lang, 'emptyPingMode')} help={t(lang, 'emptyPingModeHelp')} value={theme.empty_ping_mode} onChange={value => setTheme({ empty_ping_mode: value })} choices={[['auto', t(lang, 'emptyAuto')], ['compact', t(lang, 'emptyCompact')], ['info', t(lang, 'emptyInfo')], ['placeholder', t(lang, 'emptyPlaceholder')]]} disabled={!theme.show_ping} error={error('theme_options.empty_ping_mode')} />
            <Field id="field-theme_options.ping_probes" label={t(lang, 'pingProbes')} help={t(lang, 'pingProbesHelp')} group>
              <ChipSelect label={t(lang, 'pingProbes')} options={PROBE_KEYS.map(key => [key, names[key] ?? key] as const)} selected={probeSelection(theme.ping_probes, names)} onChange={next => setTheme({ ping_probes: next.join(',') })} disabled={!theme.show_ping} />
            </Field>
          </Section>
        </TabPanel>
      )}

      {active === 'security' && (
        <TabPanel id="security">
          <Section title={t(lang, 'sectionAccount')} description={passwordSet ? t(lang, 'sectionAccountHelp') : t(lang, 'passwordMissing')}>
            <TextField name="username" label={t(lang, 'username')} value={text(settings.username)} onChange={value => set('username', value)} autoComplete="username" error={error('username')} />
            <SecretField lang={lang} name="password" label={t(lang, 'passwordNew')} help={t(lang, 'passwordNewHelp')} placeholder={passwordSet ? t(lang, 'passwordKeep') : t(lang, 'passwordUnset')} value={text(settings.password)} onChange={setPassword} error={error('password')} />
            {text(settings.password) && (
              <>
                <SecretField lang={lang} name="current_password" label={t(lang, 'currentPassword')} help={passwordSet ? t(lang, 'currentPasswordHelp') : t(lang, 'currentPasswordApiSecret')} value={text(settings.current_password)} onChange={value => set('current_password', value)} autoComplete="current-password" error={error('current_password')} />
                <SecretField lang={lang} name="password_confirm" label={t(lang, 'passwordConfirm')} help={t(lang, 'passwordConfirmHelp')} value={confirm} onChange={value => { setConfirm(value); setMismatch(false) }} error={error('password_confirm')} />
              </>
            )}
          </Section>
          <Section
            title={t(lang, 'sectionAppPassword')}
            description={appPasswordRemoving ? t(lang, 'appPasswordRemoving') : appPasswordSet ? t(lang, 'appPasswordOn') : t(lang, 'appPasswordOff')}
            actions={appPasswordSet && !appPasswordRemoving && <Button variant="quiet" onClick={() => set('app_password', '')}>{t(lang, 'removeAppPassword')}</Button>}
          >
            <SecretField lang={lang} name="app_password" label={t(lang, 'appPasswordNew')} help={t(lang, 'appPasswordHelp')} value={text(settings.app_password)} onChange={value => set('app_password', value || undefined)} error={error('app_password')} />
            {appPasswordRemoving && <div className="py-3.5"><Button variant="quiet" onClick={() => set('app_password', undefined)}>{t(lang, 'keepAppPassword')}</Button></div>}
          </Section>
          <Section title={t(lang, 'sectionTurnstile')} description={t(lang, 'sectionTurnstileHelp')}>
            <SegmentedField name="turnstile_scope" label={t(lang, 'turnstileScope')} value={turnstileScope} onChange={setTurnstile} choices={[['off', t(lang, 'scopeOff')], ['login', t(lang, 'scopeLogin')], ['all', t(lang, 'scopeAll')]]} error={error('turnstile_enabled') ?? error('turnstile_login_enabled')} />
            {turnstileScope !== 'off' && (
              <>
                <TextField name="turnstile_site_key" label={t(lang, 'turnstileSiteKey')} help={t(lang, 'turnstileKeysHelp')} value={text(settings.turnstile_site_key)} onChange={value => set('turnstile_site_key', value)} error={error('turnstile_site_key')} />
                <SecretField lang={lang} name="turnstile_secret_key" label={t(lang, 'turnstileSecretKey')} value={text(settings.turnstile_secret_key)} onChange={value => set('turnstile_secret_key', value)} error={error('turnstile_secret_key')} />
              </>
            )}
          </Section>
        </TabPanel>
      )}

      {active === 'data' && (
        <TabPanel id="data">
          <Section title={t(lang, 'sectionData')} description={t(lang, 'sectionDataHelp')}>
            <NumberField name="history_retention_days" label={t(lang, 'historyRetentionDays')} help={t(lang, 'historyRetentionHelp')} unit={t(lang, 'unitDays')} min={1} max={3650} value={text(settings.history_retention_days ?? 30)} onChange={value => set('history_retention_days', value)} error={error('history_retention_days')} />
            <NumberField name="history_max_mb" label={t(lang, 'historyMaxMb')} help={t(lang, 'historyMaxMbHelp')} unit="MB" min={1} max={10240} value={text(settings.history_max_mb ?? 500)} onChange={value => set('history_max_mb', value)} error={error('history_max_mb')} />
            <NumberField name="frontend_ws_timeout_minutes" label={t(lang, 'frontendWsTimeout')} help={t(lang, 'frontendWsTimeoutHelp')} unit={t(lang, 'unitMinutes')} min={0} max={1440} value={text(settings.frontend_ws_timeout_minutes ?? 0)} onChange={value => set('frontend_ws_timeout_minutes', value)} error={error('frontend_ws_timeout_minutes')} />
            <SwitchField name="wss_report_enabled" label={t(lang, 'wssReport')} help={t(lang, 'wssReportHelp')} checked={bool(settings.wss_report_enabled, true)} onChange={value => set('wss_report_enabled', flag(value))} error={error('wss_report_enabled')} />
          </Section>
        </TabPanel>
      )}

      {active === 'probes' && (
        <TabPanel id="probes">
          <Section title={t(lang, 'sectionProbeNames')} description={t(lang, 'sectionProbeNamesHelp')} grid>
            {PROBE_KEYS.map((key: ProbeKey) => (
              <TextField key={key} name={`${probeHostKey(key)}_name`} label={probeName(lang, key, {})} value={text(settings[`${probeHostKey(key)}_name`])} onChange={value => set(`${probeHostKey(key)}_name`, value)} placeholder={probeName(lang, key, {})} error={error(`${probeHostKey(key)}_name`)} wide />
            ))}
          </Section>
          <Section title={t(lang, 'sectionProbeHosts')} description={t(lang, 'sectionProbeHostsHelp')} grid>
            {PROBE_KEYS.map((key: ProbeKey) => (
              <TextField key={key} name={probeHostKey(key)} label={probeName(lang, key, settings)} value={text(settings[probeHostKey(key)])} onChange={value => set(probeHostKey(key), value)} placeholder={t(lang, 'probeHostPlaceholder')} error={error(probeHostKey(key))} wide />
            ))}
          </Section>
        </TabPanel>
      )}

      {active === 'legacy' && (
        <TabPanel id="legacy">
          <Section title={t(lang, 'sectionLegacy')} description={t(lang, 'sectionLegacyHelp')}>
            <SelectField name="display_mode" label={t(lang, 'displayMode')} value={text(settings.display_mode) || 'bar'} onChange={value => set('display_mode', value)} choices={[['bar', t(lang, 'bar')], ['ring', t(lang, 'ring')], ['table', t(lang, 'table')]]} error={error('display_mode')} />
            <SelectField name="preferred_theme" label={t(lang, 'theme')} value={text(settings.preferred_theme) || 'auto'} onChange={value => set('preferred_theme', value)} choices={[['auto', t(lang, 'followSystem')], ['light', t(lang, 'light')], ['dark', t(lang, 'dark')]]} error={error('preferred_theme')} />
            <SelectField name="long_history_points" label={t(lang, 'historyPoints')} value={text(settings.long_history_points) || '120'} onChange={value => set('long_history_points', value)} choices={[['60', '60'], ['120', '120'], ['180', '180'], ['240', '240']]} error={error('long_history_points')} />
            <SwitchField name="auto_discovery" label={t(lang, 'autoDiscovery')} checked={bool(settings.auto_discovery)} onChange={value => set('auto_discovery', flag(value))} error={error('auto_discovery')} />
          </Section>
        </TabPanel>
      )}
      </SettingsFrame>
    </div>
  )
}
