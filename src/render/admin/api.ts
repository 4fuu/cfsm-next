import type { AdminApiResponse } from './types.ts'

export class AdminApiError extends Error {
  readonly status: number
  readonly code?: number

  constructor(message: string, status: number, code?: number) {
    super(message)
    this.name = 'AdminApiError'
    this.status = status
    this.code = code
  }
}

export async function adminRequest(payload: Record<string, unknown>, headers: Record<string, string> = {}): Promise<AdminApiResponse> {
  const response = await fetch('/admin/api', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: JSON.stringify(payload),
  })
  let result: AdminApiResponse
  try {
    result = await response.json() as AdminApiResponse
  } catch {
    throw new AdminApiError(`Request failed (${response.status})`, response.status)
  }
  if (!response.ok || result.success === false || result.error) {
    throw new AdminApiError(result.error || `Request failed (${response.status})`, response.status, result.code)
  }
  return result
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Network error'
}
