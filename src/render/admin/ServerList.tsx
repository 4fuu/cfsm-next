import { useEffect, useMemo, useState } from 'react'

import { Card } from '../glyphscape/components/ui/card.tsx'
import { ServerIcon } from '../glyphscape/components/icons.tsx'
import type { LiveServer } from '../../shared/types.ts'
import { t } from './i18n.ts'
import type { Lang } from './types.ts'
import { adminRequest } from './api.ts'
import { Button } from './ui.tsx'

const RATE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

function rate(value: number): string {
  if (!value || value < 1) return '0 B/s'
  const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), RATE_UNITS.length - 1)
  const scaled = value / 1024 ** unit
  return `${scaled.toFixed(unit === 0 ? 0 : 1)} ${RATE_UNITS[unit]}/s`
}

function percent(used: number, total: number): number {
  return total > 0 ? (used / total) * 100 : 0
}

function age(ts: number, now?: number): string {
  if (!now || !ts) return '—'
  const seconds = Math.max(0, Math.floor((now - ts) / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86400)}d`
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function installCommand(host: string, secret: string, id: string): string {
  return `curl -fsSL https://raw.githubusercontent.com/4fuu/cfsm-next/main/agent/install.sh | sh -s -- install -id=${quote(id)} -secret=${quote(secret)} -url=${quote(`https://${host}/update`)}`
}

const MASKED_SECRET = '••••••••'

export function InstallCommand({ lang, host, secret, server }: { lang: Lang; host: string; secret?: string; server: LiveServer }) {
  const [copied, setCopied] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const [resolvedSecret, setResolvedSecret] = useState(secret ?? '')
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { if (secret) setResolvedSecret(secret) }, [secret])
  const command = installCommand(host, revealed ? resolvedSecret : MASKED_SECRET, server.id)
  const toggleSecret = async () => {
    if (revealed) { setRevealed(false); return }
    setFailed(false)
    if (!resolvedSecret) {
      setLoading(true)
      try {
        const settings = await adminRequest({ action: 'get_settings' })
        setResolvedSecret(settings.api_secret ?? '')
      } catch {
        setFailed(true)
        setLoading(false)
        return
      }
      setLoading(false)
    }
    setRevealed(true)
  }
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Card className="mt-4 flex-col gap-3 bg-card p-4">
      <div>
        <h3 className="text-sm font-medium">{t(lang, 'installTitle')} · {server.name}</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t(lang, 'installHelp')}</p>
      </div>
      <pre className="min-w-0 overflow-x-auto rounded-lg border bg-secondary/40 p-3 font-mono text-xs break-words whitespace-pre-wrap"><code>{command}</code></pre>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="quiet" disabled={loading} onClick={() => { void toggleSecret() }}>{t(lang, loading ? 'loading' : revealed ? 'hideSecret' : 'revealSecret')}</Button>
        <Button variant="secondary" onClick={() => { void navigator.clipboard?.writeText(command); setCopied(true) }}>{t(lang, copied ? 'copied' : 'copy')}</Button>
      </div>
      {failed && <p role="alert" className="text-xs text-hot">{t(lang, 'revealFailed')}</p>}
    </Card>
  )
}

export function ServerList({ lang, servers, now, selectedIds, pending, onToggle, onToggleAll, onAdd, onEdit, onDelete, onBatchDelete, onMove, onSaveOrder, onRefresh }: {
  lang: Lang
  servers: LiveServer[]
  now?: number
  selectedIds: string[]
  pending: string | null
  onToggle: (id: string) => void
  onToggleAll: (ids: string[]) => void
  onAdd: () => void
  onEdit: (id: string) => void
  onDelete: (ids: string[]) => void
  onBatchDelete: () => void
  onMove: (id: string, direction: -1 | 1) => void
  onSaveOrder: () => void
  onRefresh: () => void
}) {
  const [query, setQuery] = useState('')
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return servers
    return servers.filter(server => [server.name, server.server_group, server.region, server.tags, server.note].some(value => String(value ?? '').toLowerCase().includes(needle)))
  }, [query, servers])
  const allSelected = shown.length > 0 && shown.every(server => selectedIds.includes(server.id))
  const online = servers.filter(server => server.is_online).length

  if (servers.length === 0) {
    return (
      <Card className="flex-col items-center gap-2 border-dashed bg-card/60 px-6 py-10 text-center">
        <span className="mb-1 inline-flex size-10 items-center justify-center rounded-full bg-secondary text-muted-foreground"><ServerIcon className="size-[18px]" /></span>
        <h3 className="text-sm font-medium">{t(lang, 'noServers')}</h3>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{t(lang, 'noServersBody')}</p>
        <Button variant="primary" className="mt-3" onClick={onAdd}>{t(lang, 'addFirstServer')}</Button>
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 flex-1 sm:max-w-72">
          <span className="sr-only">{t(lang, 'searchServers')}</span>
          <input value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder={t(lang, 'searchServers')} className="h-11 w-full rounded-lg border bg-card px-3 text-base outline-none transition-colors hover:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9 sm:text-sm" />
        </label>
        <Button variant="quiet" onClick={onRefresh} disabled={pending === 'list'}>{t(lang, 'refresh')}</Button>
        <Button variant="secondary" onClick={onSaveOrder} disabled={pending === 'save_order'}>{t(lang, 'saveOrder')}</Button>
        <Button variant="danger" onClick={onBatchDelete} disabled={selectedIds.length === 0 || pending === 'batch_delete'}>{t(lang, 'deleteSelected')}</Button>
      </div>
      <p className="text-xs text-muted-foreground">{t(lang, 'selectedCount', { n: selectedIds.length })} · {t(lang, 'online')} {online} / {servers.length}</p>

      <Card className="hidden overflow-x-auto bg-card lg:block">
        <table className="w-full min-w-[48rem] border-collapse text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="w-12 px-3 py-2.5"><input type="checkbox" aria-label={t(lang, 'selectAll')} checked={allSelected} onChange={() => onToggleAll(shown.map(server => server.id))} className="size-4 rounded border accent-[var(--primary)]" /></th>
              <th className="px-3 py-2.5 font-medium">{t(lang, 'name')}</th>
              <th className="px-3 py-2.5 font-medium">{t(lang, 'status')}</th>
              <th className="px-3 py-2.5 text-right font-medium">CPU</th>
              <th className="px-3 py-2.5 text-right font-medium">{t(lang, 'memory')}</th>
              <th className="px-3 py-2.5 text-right font-medium">{t(lang, 'network')}</th>
              <th className="px-3 py-2.5 text-right font-medium">{t(lang, 'lastSeen')}</th>
              <th className="px-3 py-2.5 text-right font-medium">{t(lang, 'actions')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((server, index) => (
              <tr key={server.id} className="h-12 border-b last:border-0 hover:bg-secondary/40">
                <td className="px-3"><input type="checkbox" aria-label={`${t(lang, 'select')} ${server.name}`} checked={selectedIds.includes(server.id)} onChange={() => onToggle(server.id)} className="size-4 rounded border accent-[var(--primary)]" /></td>
                <td className="max-w-56 px-3 py-2"><div className="truncate font-medium">{server.name}</div><div className="truncate text-[11px] text-muted-foreground">{[server.region, server.server_group, server.is_hidden === '1' ? t(lang, 'hidden') : ''].filter(Boolean).join(' · ')}</div></td>
                <td className="px-3 py-2"><span className="inline-flex items-center gap-1.5 text-xs"><span className={`size-1.5 rounded-full ${server.is_online ? 'bg-online' : 'bg-offline'}`} />{t(lang, server.is_online ? 'online' : server.last_seen_ts ? 'offline' : 'notConnected')}</span></td>
                <td className="tnum px-3 py-2 text-right text-xs">{server.cpu.toFixed(1)}%</td>
                <td className="tnum px-3 py-2 text-right text-xs">{percent(server.ram_used, server.ram_total).toFixed(0)}%</td>
                <td className="tnum px-3 py-2 text-right text-xs"><div className="text-rx">↓ {rate(server.net_in_speed)}</div><div className="text-tx">↑ {rate(server.net_out_speed)}</div></td>
                <td className="tnum px-3 py-2 text-right text-xs">{age(server.last_seen_ts, now)}</td>
                <td className="px-3 py-2">
                  <div className="flex items-center justify-end gap-1">
                    <Button variant="quiet" className="h-9 px-2 text-xs" aria-label={`${t(lang, 'moveUp')} ${server.name}`} disabled={index === 0 || pending === 'save_order'} onClick={() => onMove(server.id, -1)}>↑</Button>
                    <Button variant="quiet" className="h-9 px-2 text-xs" aria-label={`${t(lang, 'moveDown')} ${server.name}`} disabled={index === shown.length - 1 || pending === 'save_order'} onClick={() => onMove(server.id, 1)}>↓</Button>
                    <Button variant="quiet" className="h-9 px-2 text-xs" onClick={() => onEdit(server.id)}>{t(lang, 'editServer')}</Button>
                    <Button variant="quiet" className="h-9 px-2 text-xs text-destructive" onClick={() => onDelete([server.id])}>{t(lang, 'deleteServer')}</Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="grid gap-3 lg:hidden">
        {shown.map((server, index) => (
          <Card key={server.id} className="flex-col gap-3 bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><div className="truncate font-medium">{server.name}</div><div className="truncate text-xs text-muted-foreground">{[server.region, server.server_group].filter(Boolean).join(' · ')}</div></div>
              <span className="inline-flex shrink-0 items-center gap-1.5 text-xs"><span className={`size-1.5 rounded-full ${server.is_online ? 'bg-online' : 'bg-offline'}`} />{t(lang, server.is_online ? 'online' : server.last_seen_ts ? 'offline' : 'notConnected')}</span>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
              <div className="flex items-center justify-between gap-2"><dt className="text-muted-foreground">CPU</dt><dd className="tnum">{server.cpu.toFixed(1)}%</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-muted-foreground">{t(lang, 'memory')}</dt><dd className="tnum">{percent(server.ram_used, server.ram_total).toFixed(0)}%</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-muted-foreground">{t(lang, 'download')}</dt><dd className="tnum text-rx">{rate(server.net_in_speed)}</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-muted-foreground">{t(lang, 'upload')}</dt><dd className="tnum text-tx">{rate(server.net_out_speed)}</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-muted-foreground">{t(lang, 'lastSeen')}</dt><dd className="tnum">{age(server.last_seen_ts, now)}</dd></div>
              <div className="flex items-center justify-between gap-2"><dt className="text-muted-foreground">{t(lang, 'system')}</dt><dd className="max-w-32 truncate">{server.os || '—'}</dd></div>
            </dl>
            <div className="flex flex-wrap items-center gap-1 border-t pt-2">
              <label className="mr-auto flex min-h-11 items-center gap-2 text-xs"><input type="checkbox" checked={selectedIds.includes(server.id)} onChange={() => onToggle(server.id)} className="size-4 rounded border accent-[var(--primary)]" />{t(lang, 'select')}</label>
              <Button variant="quiet" className="px-2 text-xs" aria-label={`${t(lang, 'moveUp')} ${server.name}`} disabled={index === 0 || pending === 'save_order'} onClick={() => onMove(server.id, -1)}>↑</Button>
              <Button variant="quiet" className="px-2 text-xs" aria-label={`${t(lang, 'moveDown')} ${server.name}`} disabled={index === shown.length - 1 || pending === 'save_order'} onClick={() => onMove(server.id, 1)}>↓</Button>
              <Button variant="quiet" className="px-2 text-xs" onClick={() => onEdit(server.id)}>{t(lang, 'editServer')}</Button>
              <Button variant="quiet" className="px-2 text-xs text-destructive" onClick={() => onDelete([server.id])}>{t(lang, 'deleteServer')}</Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  )
}
