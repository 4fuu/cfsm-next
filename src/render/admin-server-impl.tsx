import { renderToStringAsync } from 'preact-render-to-string'

import { AdminApp } from './admin/AdminApp.tsx'
import type { AdminPageState } from './admin/types.ts'
import { renderAdminDocument } from './document.tsx'

export async function renderAdminPage(state: Record<string, unknown>, css: string): Promise<string> {
  const page = state as unknown as AdminPageState
  const html = await renderToStringAsync(<AdminApp state={page} />)
  const clientState = { ...page, apiSecret: undefined }
  return renderAdminDocument({ html, state: clientState, css, title: `${page.siteTitle} · Admin` })
}
