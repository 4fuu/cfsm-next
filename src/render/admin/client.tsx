import { hydrate } from 'react-dom/client'

import { AdminApp } from './AdminApp.tsx'
import type { AdminPageState } from './types.ts'

declare global {
  interface Window {
    __CFSM_STATE__?: AdminPageState
  }
}

const root = document.getElementById('root')
const state = window.__CFSM_STATE__
if (!root || !state) throw new Error('Admin root and window.__CFSM_STATE__ are required')
hydrate(<AdminApp state={state} />, root)
