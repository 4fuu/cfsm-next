import { useMemo, useRef, useState, type ChangeEvent } from 'react'

import type { LiveServer } from '../../shared/types.ts'
import { Button, Section, TextareaField } from './controls.tsx'
import { t } from './i18n.ts'
import type { Lang } from './types.ts'
import { PageHeader } from './ui.tsx'

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ImportPreview =
  | { ok: false; message: 'importEmpty' | 'importInvalidJson' | 'noServersToImport' }
  | { ok: true; total: number; fresh: number; settings: boolean }

/** What a pasted or chosen file would do, before anything is written. */
export function previewImport(json: string, servers: readonly LiveServer[]): ImportPreview {
  if (!json.trim()) return { ok: false, message: 'importEmpty' }
  let parsed: unknown
  try { parsed = JSON.parse(json) } catch { return { ok: false, message: 'importInvalidJson' } }
  if (!isObject(parsed)) return { ok: false, message: 'importInvalidJson' }
  const list = Array.isArray(parsed.servers) ? parsed.servers : []
  const settings = isObject(parsed.settings)
  if (list.length === 0 && !settings) return { ok: false, message: 'noServersToImport' }
  const existing = new Set(servers.map(server => server.id))
  const fresh = list.filter(item => isObject(item) && typeof item.id === 'string' && UUID.test(item.id) && !existing.has(item.id)).length
  return { ok: true, total: list.length, fresh, settings }
}

export function DataTransfer({ lang, pending, servers, onExport, onImport }: {
  lang: Lang
  pending: string | null
  servers: LiveServer[]
  onExport: () => void
  onImport: (json: string) => void
}) {
  const [json, setJson] = useState('')
  const [fileName, setFileName] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const preview = useMemo(() => previewImport(json, servers), [json, servers])

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.currentTarget.files?.[0]
    if (!chosen) return
    setFileName(chosen.name)
    setJson(await chosen.text())
    event.currentTarget.value = ''
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t(lang, 'data')} description={t(lang, 'dataHelp')} />
      <Section title={t(lang, 'export')} description={t(lang, 'exportHelp')}>
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <p className="text-sm text-muted-foreground">{t(lang, 'exportCount', { n: servers.length })}</p>
          <Button variant="secondary" onClick={onExport} disabled={pending === 'export_servers'}>{pending === 'export_servers' ? t(lang, 'saving') : t(lang, 'export')}</Button>
        </div>
      </Section>
      <Section title={t(lang, 'import')} description={t(lang, 'importHelp')}>
        <div className="flex flex-wrap items-center gap-3 py-3.5">
          <input ref={file} type="file" accept="application/json,.json" onChange={event => { void choose(event) }} className="sr-only" />
          <Button variant="secondary" onClick={() => file.current?.click()}>{t(lang, 'chooseFile')}</Button>
          {fileName && <span className="min-w-0 truncate text-sm text-muted-foreground">{fileName}</span>}
        </div>
        <TextareaField name="import_json" label={t(lang, 'importPaste')} help={t(lang, 'importPasteHelp')} value={json} onChange={setJson} placeholder={t(lang, 'importPlaceholder')} rows={8} mono />
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <p role="status" className={`min-w-0 text-sm ${preview.ok ? 'text-foreground' : 'text-muted-foreground'}`}>
            {preview.ok
              ? `${t(lang, 'importPreview', { n: preview.fresh })}${preview.total > preview.fresh ? ` ${t(lang, 'importSkipped', { n: preview.total - preview.fresh })}` : ''}${preview.settings ? ` ${t(lang, 'importWithSettings')}` : ''}`
              : t(lang, preview.message)}
          </p>
          <Button variant="primary" onClick={() => onImport(json)} disabled={!preview.ok || pending === 'import_servers'}>{pending === 'import_servers' ? t(lang, 'saving') : t(lang, 'importSubmit')}</Button>
        </div>
      </Section>
    </div>
  )
}
