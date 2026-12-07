import { useEffect, useRef, useState, type ReactNode } from 'react'

import { Card } from '../glyphscape/components/ui/card.tsx'
import { DoorIcon, RippleIcon, ServerIcon } from '../glyphscape/components/icons.tsx'
import { Button, TextField } from './controls.tsx'
import { t, type MessageKey } from './i18n.ts'
import type { AdminConfirmation, AdminSection, Lang } from './types.ts'

export { Button } from './controls.tsx'

const LOGO = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="%23f5f4f1"/><path d="M6.5 16c4-6.5 12-8.2 18-3.8 1.5 1.2 2.7 2.5 3.5 3.8-.8 1.3-2 2.6-3.5 3.8-6 4.4-14 2.7-18-3.8Z" fill="%23c8623f"/><path d="M6.5 16 3 12M6.5 16 3 20" stroke="%23c8623f" stroke-width="2.2" stroke-linecap="round"/><circle cx="24" cy="15" r="1.3" fill="%23262523"/></svg>'
const SECONDARY = 'inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-lg border bg-card px-4 text-sm font-medium whitespace-nowrap text-foreground transition-colors outline-none hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9'

export function Notice({ kind, children }: { kind: 'success' | 'error'; children: ReactNode }) {
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${kind === 'error' ? 'border-destructive/30 bg-destructive/5 text-destructive' : 'border-online/30 bg-online/5 text-foreground'}`}
    >
      {kind === 'error' ? <RippleIcon className="mt-0.5 size-4 shrink-0" /> : <ServerIcon className="mt-0.5 size-4 shrink-0 text-online" />}
      <div className="min-w-0 break-words">{children}</div>
    </div>
  )
}

const SECTIONS: ReadonlyArray<readonly [AdminSection, MessageKey]> = [
  ['servers', 'servers'],
  ['site', 'settings'],
  ['notifications', 'notifications'],
  ['data', 'data'],
  ['usage', 'usage'],
]

export function AdminShell({ lang, siteTitle, logoUrl, footer, version, section, screen, authenticated, onNavigate, onLang, onLogout, children }: {
  lang: Lang
  siteTitle: string
  logoUrl?: string
  footer?: string
  version?: string
  section: AdminSection
  screen: 'console' | 'server-form'
  authenticated: boolean
  onNavigate: (section: AdminSection) => void
  onLang: (lang: Lang) => void
  onLogout: () => void
  children: ReactNode
}) {
  return (
    <div className="flex min-h-svh flex-col">
      <a href="#admin-main" className="sr-only rounded-full border bg-popover px-4 py-2 text-sm shadow-sm outline-none focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {t(lang, 'admin')}
      </a>
      <header className="relative z-20 mx-auto flex w-full max-w-[1320px] items-center gap-1 px-4 py-4 sm:px-6">
        <a href="/" className="mr-auto flex min-h-11 min-w-0 items-center gap-2.5 font-semibold transition-opacity hover:opacity-70 sm:min-h-0">
          <img src={logoUrl || LOGO} alt="" className="size-5 shrink-0 rounded-[4px] object-contain" />
          <span className="truncate text-[15px]">{siteTitle}</span>
        </a>
        <div className="flex shrink-0 items-center gap-1">
          <a href="/" aria-label={t(lang, 'backToStatus')} className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground sm:h-8">
            <DoorIcon className="size-4" />
            <span className="hidden sm:inline">{t(lang, 'backToStatus')}</span>
          </a>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <select
            aria-label={t(lang, 'language')}
            value={lang}
            onChange={event => onLang(event.currentTarget.value as Lang)}
            className="h-11 max-w-24 rounded-full border-0 bg-transparent px-2 text-sm text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-8"
          >
            <option value="zh">简体</option>
            <option value="zh-TW">繁體</option>
            <option value="en">EN</option>
          </select>
          {authenticated && <Button variant="quiet" className="px-3" onClick={onLogout}>{t(lang, 'logout')}</Button>}
        </div>
      </header>
      <main id="admin-main" tabIndex={-1} className="mx-auto w-full max-w-[1320px] flex-1 scroll-mt-4 space-y-5 px-4 pb-10 outline-none sm:px-6">
        {children}
      </main>
      <footer className="mx-auto w-full max-w-[1320px] px-4 pt-4 pb-10 text-center text-xs text-muted-foreground sm:px-6">
        {footer?.trim() && <p className="mb-1 break-words">{footer.trim()}</p>}
        <p>
          <a className="hover:text-foreground" href="https://github.com/4fuu/cfsm-next" target="_blank" rel="noreferrer" title={version ? `Version ${version}` : 'cfsm-next'}>
            Powered by cfsm-next
          </a>
        </p>
      </footer>
    </div>
  )
}

export function AdminNavigation({ lang, section, screen, onNavigate }: { lang: Lang; section: AdminSection; screen: 'console' | 'server-form'; onNavigate: (section: AdminSection) => void }) {
  const active = screen === 'server-form' ? 'servers' : section
  return (
    <Card className="shrink-0 flex-row gap-1 overflow-x-auto p-1.5 lg:w-48 lg:flex-col lg:overflow-visible lg:p-2" data-slot="admin-nav">
      <nav aria-label={t(lang, 'admin')} className="flex min-w-0 gap-1 lg:flex-col">
        {SECTIONS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-current={active === key ? 'page' : undefined}
            onClick={() => onNavigate(key)}
            className={`inline-flex h-11 shrink-0 cursor-pointer items-center rounded-lg px-3 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:h-9 lg:w-full ${active === key ? 'bg-secondary font-medium text-foreground' : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'}`}
          >
            {t(lang, label)}
          </button>
        ))}
      </nav>
    </Card>
  )
}

/** A page's name and what it is for, above the settings themselves. */
export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-medium">{title}</h2>
        {description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  )
}

export function Panel({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Card className="min-w-0 flex-col bg-card p-4 sm:p-6">
      <PageHeader title={title} description={description} actions={actions} />
      <div className="mt-5 border-t pt-5">{children}</div>
    </Card>
  )
}

export function LoginCard({ lang, siteTitle, error, expired, pending, turnstileSiteKey, onSubmit }: {
  lang: Lang
  siteTitle: string
  error?: string
  expired: boolean
  pending: boolean
  turnstileSiteKey?: string
  onSubmit: (username: string, password: string, turnstileToken: string) => void
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const turnstileRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!turnstileSiteKey || !turnstileRef.current) return
    let active = true
    let widgetId: string | undefined
    const load = () => {
      const scope = window as Window & { turnstile?: { render: (container: HTMLElement, options: Record<string, unknown>) => string; remove?: (id: string) => void } }
      if (!active || !scope.turnstile || !turnstileRef.current) return
      widgetId = scope.turnstile.render(turnstileRef.current, {
        sitekey: turnstileSiteKey,
        theme: 'auto',
        callback: (value: string) => setToken(value),
        'error-callback': () => setToken(''),
      })
    }
    const scope = window as Window & { turnstile?: unknown }
    if (scope.turnstile) load()
    else {
      const existing = document.querySelector<HTMLScriptElement>('script[data-admin-turnstile]')
      const script = existing ?? document.createElement('script')
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js'
      script.async = true
      script.defer = true
      script.dataset.adminTurnstile = ''
      script.addEventListener('load', load)
      if (!existing) document.head.appendChild(script)
    }
    return () => {
      active = false
      const scope = window as Window & { turnstile?: { remove?: (id: string) => void } }
      if (widgetId && scope.turnstile?.remove) scope.turnstile.remove(widgetId)
    }
  }, [turnstileSiteKey])

  return (
    <div className="flex min-h-[60vh] items-center justify-center py-6">
      <Card className="w-full max-w-md flex-col gap-4 bg-card p-6">
        <div className="flex size-11 items-center justify-center rounded-full bg-secondary text-foreground">
          <DoorIcon className="size-5" />
        </div>
        <div>
          <p className="text-xs text-muted-foreground">{siteTitle}</p>
          <h1 className="mt-1 text-xl font-semibold">{t(lang, expired ? 'sessionExpired' : 'admin')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t(lang, expired ? 'sessionExpiredBody' : 'login')}</p>
        </div>
        {error && <Notice kind="error">{error}</Notice>}
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); onSubmit(username, password, token) }}>
          <TextField name="username" label={t(lang, 'username')} value={username} onChange={setUsername} autoComplete="username" required wide />
          <TextField name="password" label={t(lang, 'password')} value={password} onChange={setPassword} type="password" autoComplete="current-password" required wide />
          {turnstileSiteKey && <div ref={turnstileRef} className="flex min-h-16 justify-center" />}
          <Button type="submit" variant="primary" className="w-full" disabled={pending}>{pending ? t(lang, 'saving') : t(lang, 'signIn')}</Button>
        </form>
      </Card>
    </div>
  )
}

export function ForbiddenCard({ lang }: { lang: Lang }) {
  return (
    <div className="flex min-h-[60vh] items-center justify-center py-6">
      <Card className="w-full max-w-md flex-col items-center gap-3 bg-card p-6 text-center" role="alert">
        <div className="flex size-11 items-center justify-center rounded-full bg-secondary text-destructive"><RippleIcon className="size-5" /></div>
        <h1 className="text-xl font-semibold">{t(lang, 'forbidden')}</h1>
        <p className="text-sm text-muted-foreground">{t(lang, 'forbiddenBody')}</p>
        <a href="/" className={`${SECONDARY} mt-2`}>{t(lang, 'backToStatus')}</a>
      </Card>
    </div>
  )
}

export function ConfirmDialog({ lang, title, body, confirmLabel, pending, onCancel, onConfirm }: {
  lang: Lang
  title: string
  body: string
  confirmLabel: string
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    cancelRef.current?.focus()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !pending) onCancel() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel, pending])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]">
      <Card role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body" className="w-full max-w-md flex-col gap-4 bg-popover p-6 shadow-xl">
        <h2 id="confirm-title" className="text-base font-medium">{title}</h2>
        <p id="confirm-body" className="text-sm leading-relaxed text-muted-foreground">{body}</p>
        <div className="flex flex-col-reverse gap-2 pt-1 min-[420px]:flex-row min-[420px]:justify-end">
          <Button ref={cancelRef} variant="secondary" onClick={onCancel} disabled={pending}>{t(lang, 'cancel')}</Button>
          <Button variant="danger" onClick={onConfirm} disabled={pending}>{pending ? t(lang, 'saving') : confirmLabel}</Button>
        </div>
      </Card>
    </div>
  )
}

/** The dialog a destructive or discarding action needs, with the wording its caller already has. */
export function confirmationText(lang: Lang, confirmation: AdminConfirmation): { title: string; body: string; confirmLabel: string } {
  const one = confirmation.names.length === 1
  return {
    title: t(lang, 'confirmDeleteTitle'),
    body: one ? t(lang, 'confirmDeleteBody', { name: confirmation.names[0] ?? '' }) : t(lang, 'confirmBatchBody', { n: confirmation.names.length }),
    confirmLabel: t(lang, 'confirmDeleteAction'),
  }
}
