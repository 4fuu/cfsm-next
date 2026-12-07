import { useCallback, useEffect, useRef, useState } from 'react'

import { AdminApiError, adminRequest, errorMessage } from './api.ts'
import { DataTransfer } from './DataTransfer.tsx'
import { messageText, t } from './i18n.ts'
import { useLiveServers } from './live.ts'
import { NotificationSettings } from './NotificationSettings.tsx'
import { InstallCommand, ServerList } from './ServerList.tsx'
import type { ServerForm } from './ServerForm.tsx'
import { changedCount, settingsPayload, validateSettings, withoutSecrets } from './settings.ts'
import { SiteSettings } from './SiteSettings.tsx'
import type { UsageSettings } from './UsageSettings.tsx'
import { createServerDraft, serverPayload, type AdminApiResponse, type AdminPageState, type AdminSection, type AdminSettings, type Lang, type ServerDraft } from './types.ts'
import { AdminNavigation, AdminShell, Button, ConfirmDialog, confirmationText, ForbiddenCard, LoginCard, Notice, PageHeader, Panel } from './ui.tsx'

export interface AdminFormComponents {
  ServerForm: typeof ServerForm
  SiteSettings: typeof SiteSettings
  NotificationSettings: typeof NotificationSettings
  DataTransfer: typeof DataTransfer
  UsageSettings: typeof UsageSettings
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validateDraft(draft: ServerDraft): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!draft.name.trim() || draft.name.trim().length > 100) errors.name = 'invalidServerName'
  if (draft.region.trim().length > 16 || !/^[A-Z0-9_-]*$/i.test(draft.region.trim())) errors.region = 'invalidRegion'
  if (![0, 1, 2, 5, 10].includes(draft.collect_interval)) errors.collect_interval = 'invalidCollectInterval'
  if (![30, 60, 120, 180].includes(draft.report_interval)) errors.report_interval = 'invalidReportInterval'
  if (!Number.isInteger(draft.wss_report_interval) || draft.wss_report_interval < 1 || draft.wss_report_interval > 5) errors.wss_report_interval = 'invalidWssReportInterval'
  if (!Number.isInteger(draft.reset_day) || draft.reset_day < 0 || draft.reset_day > 31) errors.reset_day = 'invalidResetDay'
  for (const key of ['rx_correction', 'tx_correction'] as const) {
    const raw = draft[key]
    if (raw !== '' && (!Number.isFinite(Number(raw)) || Number(raw) < 0 || Number(raw) > 1_000_000)) errors[key] = 'invalidTrafficCorrection'
  }
  if (draft.traffic_alert_percent !== '' && (!Number.isFinite(Number(draft.traffic_alert_percent)) || Number(draft.traffic_alert_percent) < 0 || Number(draft.traffic_alert_percent) > 100)) errors.traffic_alert_percent = 'invalidNumber'
  return errors
}

function fieldForError(message: string): string | undefined {
  const aliases: Record<string, string> = {
    invalidServerName: 'name',
    'invalid collect_interval': 'collect_interval',
    'invalid report_interval': 'report_interval',
    'invalid wss_report_interval': 'wss_report_interval',
    'invalid reset_day': 'reset_day',
    invalidTrafficCorrection: 'rx_correction',
    invalidAppPassword: 'app_password',
    currentPasswordRequired: 'current_password',
    currentPasswordWrong: 'current_password',
    turnstileKeysRequired: 'turnstile_site_key',
    passwordRequired: 'password',
    'Server not found': 'name',
  }
  return aliases[message]
}

export function AdminAppCore({ state, forms, loadLocale }: { state: AdminPageState; forms: AdminFormComponents; loadLocale?: (lang: Lang) => Promise<void> }) {
  const [page, setPage] = useState<AdminPageState>(() => ({ ...state, settings: withoutSecrets(state.settings) }))
  const [baseline, setBaseline] = useState<AdminSettings>(() => withoutSecrets(state.settings))
  const [draftBaseline, setDraftBaseline] = useState('')
  const [leave, setLeave] = useState<(() => void) | null>(null)
  const servers = useLiveServers(page.auth === 'authenticated', page.servers)
  const patch = (next: Partial<AdminPageState>) => setPage(current => ({ ...current, ...next }))
  const changeLang = (lang: Lang) => {
    if (loadLocale) void loadLocale(lang).then(() => patch({ lang }))
    else patch({ lang })
  }
  const ServerFormComponent = forms.ServerForm
  const SiteSettingsComponent = forms.SiteSettings
  const NotificationSettingsComponent = forms.NotificationSettings
  const DataTransferComponent = forms.DataTransfer
  const UsageSettingsComponent = forms.UsageSettings

  const dirtyCount = changedCount(page.settings, baseline)
  const draftDirty = page.draft ? JSON.stringify(page.draft) !== draftBaseline : false
  const hasChanges = dirtyCount > 0 || draftDirty
  // Read at the moment of the click, not of the render that attached the handler.
  const changed = useRef(false)
  changed.current = hasChanges

  useEffect(() => {
    document.documentElement.lang = page.lang === 'zh' ? 'zh-CN' : page.lang
    document.title = `${t(page.lang, 'admin')} · ${page.siteTitle}`
  }, [page.lang, page.siteTitle])

  useEffect(() => {
    if (!hasChanges) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [hasChanges])

  const handleError = (error: unknown, action: string) => {
    const message = errorMessage(error)
    if (action === 'login') {
      patch({ loginError: message, pending: null })
      return
    }
    if (error instanceof AdminApiError && error.status === 401) {
      patch({ auth: 'expired', screen: 'console', pending: null, notice: null, confirmation: null })
      return
    }
    if (error instanceof AdminApiError && error.status === 403) {
      patch({ auth: 'forbidden', pending: null, notice: null, confirmation: null })
      return
    }
    const field = fieldForError(message)
    patch({
      pending: null,
      notice: { kind: 'error', message },
      ...(field ? { fieldErrors: { [field]: message } } : {}),
    })
  }

  const run = async (key: string, payload: Record<string, unknown>, success?: (result: AdminApiResponse) => void | Promise<void>) => {
    patch({ pending: key, notice: null, fieldErrors: {} })
    try {
      const result = await adminRequest(payload)
      await success?.(result)
    } catch (error) {
      handleError(error, String(payload.action))
    } finally {
      setPage(current => ({ ...current, pending: null }))
    }
  }

  const login = async (username: string, password: string, turnstileToken: string) => {
    patch({ pending: 'login', loginError: undefined, notice: null })
    let signedIn = false
    try {
      await adminRequest({ action: 'login', username, password }, turnstileToken ? { 'X-Turnstile-Token': turnstileToken } : {})
      signedIn = true
      setPage(current => ({ ...current, auth: 'authenticated', screen: 'console', section: 'servers' }))
      const [list, settings] = await Promise.all([
        adminRequest({ action: 'list' }),
        adminRequest({ action: 'get_settings' }),
      ])
      const fresh = withoutSecrets(settings.settings ?? page.settings)
      setBaseline(fresh)
      setPage(current => ({
        ...current,
        servers: list.servers ?? [],
        settings: fresh,
        apiSecret: settings.api_secret ?? current.apiSecret,
        pending: null,
      }))
    } catch (error) {
      handleError(error, signedIn ? 'get_settings' : 'login')
    }
  }

  /** Leaving with unsaved work asks first; confirming drops the changes and then goes. */
  const guard = (action: () => void) => { if (changed.current) setLeave(() => action); else action() }
  const leaveNow = () => {
    const action = leave
    setLeave(null)
    setPage(current => ({ ...current, settings: baseline, fieldErrors: {}, notice: null }))
    action?.()
  }

  const logout = () => guard(() => run('logout', { action: 'logout' }, () => {
    const anonymous = withoutSecrets(state.settings)
    setBaseline(anonymous)
    setDraftBaseline('')
    setPage(current => ({ ...current, auth: 'anonymous', screen: 'console', section: 'servers', servers: [], settings: anonymous, apiSecret: undefined, draft: null, editingId: null, selectedIds: [], confirmation: null, notice: null }))
  }))

  const navigate = (section: AdminSection) => guard(() => patch({ section, screen: 'console', draft: null, editingId: null, fieldErrors: {}, notice: null, confirmation: null }))
  const openDraft = (draft: ServerDraft, editingId: string | null) => {
    setDraftBaseline(JSON.stringify(draft))
    patch({ section: 'servers', screen: 'server-form', editingId, draft, fieldErrors: {}, notice: null })
  }
  const addServer = () => guard(() => openDraft(createServerDraft(), null))
  const editServer = (id: string) => {
    const server = servers.find(item => item.id === id)
    if (server) guard(() => openDraft(createServerDraft(server), id))
  }
  const cancelServer = () => guard(() => patch({ screen: 'console', draft: null, editingId: null, fieldErrors: {}, notice: null }))

  const changeSettings = (settings: AdminSettings) => setPage(current => {
    const fieldErrors = { ...current.fieldErrors }
    for (const key of Object.keys(settings)) if (JSON.stringify(settings[key]) !== JSON.stringify(current.settings[key])) delete fieldErrors[key]
    return { ...current, settings, fieldErrors }
  })
  const changeDraft = (draft: ServerDraft) => setPage(current => {
    const fieldErrors = { ...current.fieldErrors }
    if (current.draft) for (const key of Object.keys(draft) as (keyof ServerDraft)[]) if (draft[key] !== current.draft[key]) delete fieldErrors[key]
    return { ...current, draft, fieldErrors }
  })

  const saveServer = () => {
    const draft = page.draft
    if (!draft) return
    const errors = validateDraft(draft)
    if (Object.keys(errors).length > 0) {
      patch({ fieldErrors: errors })
      return
    }
    const normalized: ServerDraft = { ...draft, name: draft.name.trim(), region: draft.region.trim().toUpperCase() }
    const editing = Boolean(normalized.id)
    void run(editing ? 'edit' : 'add', { action: editing ? 'edit' : 'add', ...serverPayload(normalized) }, async result => {
      const list = await adminRequest({ action: 'list' })
      const saved = list.servers?.find(server => server.id === (normalized.id ?? result.id))
      const nextDraft = createServerDraft(saved)
      if (!saved && result.id) nextDraft.id = result.id
      setDraftBaseline(JSON.stringify(nextDraft))
      setPage(current => ({
        ...current,
        servers: list.servers ?? [],
        screen: 'server-form',
        editingId: saved?.id ?? result.id ?? normalized.id ?? null,
        draft: nextDraft,
        notice: { kind: 'success', message: editing ? 'serverUpdated' : 'serverAdded' },
      }))
    })
  }

  const requestDelete = (ids: string[]) => {
    if (ids.length === 0) {
      patch({ notice: { kind: 'error', message: 'noServersSelected' } })
      return
    }
    const names = ids.map(id => servers.find(server => server.id === id)?.name ?? id)
    patch({ confirmation: { ids, names } })
  }

  const confirmDelete = () => {
    const confirmation = page.confirmation
    if (!confirmation) return
    const batch = confirmation.ids.length > 1
    void run(batch ? 'batch_delete' : 'delete', { action: batch ? 'batch_delete' : 'delete', ...(batch ? { ids: confirmation.ids } : { id: confirmation.ids[0] }) }, () => {
      setPage(current => ({
        ...current,
        servers: current.servers.filter(server => !confirmation.ids.includes(server.id)),
        selectedIds: (current.selectedIds ?? []).filter(id => !confirmation.ids.includes(id)),
        confirmation: null,
        screen: 'console',
        notice: { kind: 'success', message: batch ? 'batchDeleted' : 'serverDeleted' },
      }))
    })
  }

  const closeConfirmation = useCallback(() => setPage(current => ({ ...current, confirmation: null })), [])

  const toggleServer = (id: string) => setPage(current => {
    const selected = current.selectedIds ?? []
    return { ...current, selectedIds: selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id] }
  })

  const toggleAll = (ids: string[]) => setPage(current => {
    const selected = current.selectedIds ?? []
    const all = ids.every(id => selected.includes(id))
    return { ...current, selectedIds: all ? selected.filter(id => !ids.includes(id)) : [...new Set([...selected, ...ids])] }
  })

  const moveServer = (id: string, direction: -1 | 1) => {
    const next = [...servers]
    const index = next.findIndex(server => server.id === id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= next.length) return
    const [server] = next.splice(index, 1)
    if (!server) return
    next.splice(target, 0, server)
    patch({ servers: next })
  }

  const saveOrder = () => {
    if (servers.length === 0) {
      patch({ notice: { kind: 'error', message: 'missingSortData' } })
      return
    }
    void run('save_order', { action: 'save_order', orders: servers.map(server => server.id) }, () => patch({ notice: { kind: 'success', message: 'sortOrderSaved' } }))
  }

  const saveSettings = () => {
    const errors = validateSettings(page.settings, baseline)
    if (Object.keys(errors).length > 0) {
      patch({ fieldErrors: errors, notice: { kind: 'error', message: 'saveFailed' } })
      return
    }
    // The current password proves the session's owner; it travels beside the settings, never among them.
    const currentPassword = String(page.settings.current_password ?? '')
    void run('save_settings', { action: 'save_settings', settings: settingsPayload(page.settings, baseline), ...(currentPassword ? { current_password: currentPassword } : {}) }, async () => {
      let fresh: AdminSettings | undefined
      let secret: string | undefined
      try {
        const result = await adminRequest({ action: 'get_settings' })
        fresh = result.settings
        secret = result.api_secret
      } catch {
        // The save itself stands; the form keeps what was sent.
      }
      const next = withoutSecrets(fresh ?? page.settings)
      setBaseline(next)
      setPage(current => ({ ...current, settings: next, apiSecret: secret ?? current.apiSecret, notice: { kind: 'success', message: 'settingsSaved' } }))
    })
  }

  const discardSettings = () => patch({ settings: baseline, fieldErrors: {}, notice: null })

  const testNotification = () => {
    const keys = ['tg_bot_token', 'tg_chat_id', 'notification_webhook_enabled', 'notification_webhook_url', 'notification_webhook_method', 'notification_webhook_format', 'notification_webhook_headers', 'notification_webhook_body', 'notification_template', 'notification_timezone', 'notification_language', 'expire_notification_time']
    const payload: Record<string, unknown> = { action: 'send_test_notification' }
    for (const key of keys) if (page.settings[key] !== undefined) payload[key] = page.settings[key]
    void run('send_test_notification', payload, () => patch({ notice: { kind: 'success', message: 'testSent' } }))
  }

  const exportServers = () => {
    void run('export_servers', { action: 'export_servers' }, result => {
      const blob = new Blob([JSON.stringify({ servers: result.servers ?? [], settings: result.settings ?? {} }, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `cfsm-servers-${new Date().toISOString().slice(0, 10)}.json`
      anchor.click()
      URL.revokeObjectURL(url)
      patch({ notice: { kind: 'success', message: 'exported' } })
    })
  }

  const importServers = (json: string) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      patch({ notice: { kind: 'error', message: 'importInvalidJson' } })
      return
    }
    if (!isObject(parsed)) {
      patch({ notice: { kind: 'error', message: 'importInvalidJson' } })
      return
    }
    const importServers = Array.isArray(parsed.servers) ? parsed.servers : []
    const importSettings = isObject(parsed.settings) ? parsed.settings : undefined
    if (importServers.length === 0 && !importSettings) {
      patch({ notice: { kind: 'error', message: 'noServersToImport' } })
      return
    }
    void run('import_servers', { action: 'import_servers', servers: importServers, ...(importSettings ? { settings: importSettings } : {}) }, async result => {
      const [list, settings] = await Promise.all([adminRequest({ action: 'list' }), adminRequest({ action: 'get_settings' })])
      const fresh = withoutSecrets(settings.settings ?? page.settings)
      const imported = result.imported ?? 0
      const skipped = result.skipped ?? 0
      setBaseline(fresh)
      setPage(current => ({
        ...current,
        servers: list.servers ?? [],
        settings: fresh,
        notice: { kind: 'success', message: imported > 0 ? 'serversImported' : 'noServersImported', ...(skipped > 0 ? { detail: t(current.lang, 'skipped', { n: skipped }) } : {}) },
      }))
    })
  }

  const queryUsage = () => {
    const payload: Record<string, unknown> = { action: 'd1_usage' }
    const account = String(page.settings.cloudflare_account_id ?? '').trim()
    const token = String(page.settings.cloudflare_token ?? '').trim()
    if (account) payload.cloudflare_account_id = account
    if (token) payload.cloudflare_token = token
    void run('d1_usage', payload, result => {
      patch({ d1Usage: result.usage ?? null, notice: { kind: 'success', message: 'd1UsageQueried' } })
    })
  }

  const errors = Object.fromEntries(Object.entries(page.fieldErrors ?? {}).map(([key, value]) => [key, messageText(page.lang, value)]))
  const editingServer = page.editingId ? servers.find(server => server.id === page.editingId) : undefined
  const turnstileRequired = page.settings.turnstile_enabled === 'true' || page.settings.turnstile_enabled === true || page.settings.turnstile_login_enabled === 'true' || page.settings.turnstile_login_enabled === true
  const settingsProps = {
    lang: page.lang,
    settings: page.settings,
    baseline,
    errors,
    pending: page.pending === 'save_settings',
    notice: page.notice ?? null,
    dirtyCount,
    onChange: changeSettings,
    onSave: saveSettings,
    onDiscard: discardSettings,
  }

  if (page.auth === 'forbidden') {
    return <AdminShell lang={page.lang} siteTitle={page.siteTitle} logoUrl={page.logoUrl} footer={page.footer} version={page.version} section={page.section} screen={page.screen} authenticated={false} onNavigate={navigate} onLang={changeLang} onLogout={logout}><ForbiddenCard lang={page.lang} /></AdminShell>
  }

  if (page.auth === 'anonymous' || page.auth === 'expired') {
    return (
      <AdminShell lang={page.lang} siteTitle={page.siteTitle} logoUrl={page.logoUrl} footer={page.footer} version={page.version} section={page.section} screen={page.screen} authenticated={false} onNavigate={navigate} onLang={changeLang} onLogout={logout}>
        <LoginCard lang={page.lang} siteTitle={page.siteTitle} error={page.loginError ? messageText(page.lang, page.loginError) : undefined} expired={page.auth === 'expired'} pending={page.pending === 'login'} turnstileSiteKey={turnstileRequired ? String(page.settings.turnstile_site_key ?? '') : undefined} onSubmit={(username, password, token) => { void login(username, password, token) }} />
      </AdminShell>
    )
  }

  let panel
  if (page.screen === 'server-form') {
    const draft = page.draft ?? createServerDraft()
    panel = (
      <div className="space-y-4">
        <PageHeader title={`${t(page.lang, page.editingId ? 'editServer' : 'addServer')}${editingServer ? ` · ${editingServer.name}` : ''}`} description={t(page.lang, page.editingId ? 'editServerHelp' : 'addServerHelp')} />
        <ServerFormComponent lang={page.lang} draft={draft} errors={errors} pending={page.pending === 'edit' || page.pending === 'add'} dirty={draftDirty} notice={page.notice ?? null} host={page.host} apiSecret={page.apiSecret} server={editingServer} settings={page.settings} onChange={changeDraft} onSubmit={saveServer} onCancel={cancelServer} />
      </div>
    )
  } else if (page.section === 'site') {
    panel = <SiteSettingsComponent {...settingsProps} />
  } else if (page.section === 'notifications') {
    panel = <NotificationSettingsComponent {...settingsProps} servers={servers} testPending={page.pending === 'send_test_notification'} onTest={testNotification} />
  } else if (page.section === 'data') {
    panel = <DataTransferComponent lang={page.lang} pending={page.pending ?? null} servers={servers} onExport={exportServers} onImport={importServers} />
  } else if (page.section === 'usage') {
    panel = <UsageSettingsComponent {...settingsProps} usage={page.d1Usage} queryPending={page.pending === 'd1_usage'} onQuery={queryUsage} />
  } else {
    panel = (
      <Panel title={t(page.lang, 'servers')} description={`${t(page.lang, 'online')} ${servers.filter(server => server.is_online).length} / ${servers.length}`} actions={<Button variant="primary" onClick={addServer}>{t(page.lang, 'addServer')}</Button>}>
        <ServerList lang={page.lang} servers={servers} now={page.now} selectedIds={page.selectedIds ?? []} pending={page.pending ?? null} onToggle={toggleServer} onToggleAll={toggleAll} onAdd={addServer} onEdit={editServer} onDelete={requestDelete} onBatchDelete={() => requestDelete(page.selectedIds ?? [])} onMove={moveServer} onSaveOrder={saveOrder} onRefresh={() => { void run('list', { action: 'list' }, result => setPage(current => ({ ...current, servers: result.servers ?? [], selectedIds: (current.selectedIds ?? []).filter(id => (result.servers ?? []).some(server => server.id === id)) }))) }} />
        {servers[0] && <InstallCommand lang={page.lang} host={page.host} secret={page.apiSecret} server={servers[0]} />}
      </Panel>
    )
  }

  return (
    <AdminShell lang={page.lang} siteTitle={page.siteTitle} logoUrl={page.logoUrl} footer={page.footer} version={page.version} section={page.section} screen={page.screen} authenticated onNavigate={navigate} onLang={changeLang} onLogout={logout}>
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3 pt-2">
          <div><p className="text-xs text-muted-foreground">{page.siteTitle}</p><h1 className="mt-1 text-2xl font-semibold">{t(page.lang, 'admin')}</h1></div>
        </div>
        {page.notice && page.screen === 'console' && page.section === 'servers' && <Notice kind={page.notice.kind}>{messageText(page.lang, page.notice.message)}{page.notice.detail ? ` ${page.notice.detail}` : ''}</Notice>}
        <div className="grid min-w-0 gap-4 lg:grid-cols-[12rem_minmax(0,1fr)] lg:items-start">
          <AdminNavigation lang={page.lang} section={page.section} screen={page.screen} onNavigate={navigate} />
          <div className="min-w-0">{panel}</div>
        </div>
      </section>
      {page.confirmation && <ConfirmDialog lang={page.lang} {...confirmationText(page.lang, page.confirmation)} pending={page.pending === 'delete' || page.pending === 'batch_delete'} onCancel={closeConfirmation} onConfirm={confirmDelete} />}
      {leave && <ConfirmDialog lang={page.lang} title={t(page.lang, 'unsavedTitle')} body={t(page.lang, 'unsavedBody')} confirmLabel={t(page.lang, 'discardAndLeave')} pending={false} onCancel={() => setLeave(null)} onConfirm={leaveNow} />}
    </AdminShell>
  )
}
