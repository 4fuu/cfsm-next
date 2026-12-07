import { constantTimeEqual, verifyPassword } from './crypto.ts';
import type { SettingsValues } from './ingest.ts';
import { HUB_VIEWER_HEADER } from './shared/types.ts';

export const AUTH_COOKIE_NAME = 'cfsm_auth';
export const AUTH_MAX_AGE = 604_800;
const HMAC_ALGORITHM = { name: 'HMAC', hash: 'SHA-256' };

export interface AuthEnv {
  API_SECRET: string;
}

interface TokenPayload {
  sub: string;
  iat: number;
  exp: number;
  purpose?: string;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), HMAC_ALGORITHM, false, ['sign', 'verify']);
}

export async function generateToken(secret: string, purpose = 'admin'): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenPayload = { sub: 'admin', iat: now, exp: now + AUTH_MAX_AGE, purpose };
  const encodedPayload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const data = `cfsm.${encodedPayload}`;
  const signature = await crypto.subtle.sign(HMAC_ALGORITHM, await hmacKey(secret), new TextEncoder().encode(data));
  return `${data}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifyToken(token: string, secret: string, purpose = 'admin'): Promise<boolean> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'cfsm') return false;
  const [, payloadPart, signaturePart] = parts;
  if (!payloadPart || !signaturePart) return false;
  try {
    const valid = await crypto.subtle.verify(HMAC_ALGORITHM, await hmacKey(secret), base64UrlDecode(signaturePart), new TextEncoder().encode(`cfsm.${payloadPart}`));
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadPart))) as TokenPayload;
    const validSubject = purpose === 'turnstile' ? payload.sub === 'turnstile' : payload.sub === 'admin';
    return validSubject && payload.exp * 1000 > Date.now() && payload.purpose === purpose;
  } catch {
    return false;
  }
}

function sessionSecret(env: AuthEnv, settings: SettingsValues): string {
  const configured = String(settings.jwt_secret ?? '');
  return configured.length >= 32 ? configured : env.API_SECRET;
}

function cookieValue(request: Request, name: string): string {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const item = part.trim();
    if (!item.startsWith(`${name}=`)) continue;
    try { return decodeURIComponent(item.slice(name.length + 1)); } catch { return item.slice(name.length + 1); }
  }
  return '';
}

export function bearerToken(request: Request): string {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '');
  return match?.[1] ?? '';
}

export async function checkAuth(request: Request, env: AuthEnv, settings: SettingsValues): Promise<boolean> {
  const secret = sessionSecret(env, settings);
  for (const token of [bearerToken(request), cookieValue(request, AUTH_COOKIE_NAME)]) {
    if (token && await verifyToken(token, secret)) return true;
  }
  const url = new URL(request.url);
  for (const key of ['token', 'auth_token', 'ws_token']) {
    const token = url.searchParams.get(key);
    if (token && await verifyToken(token, secret)) return true;
  }
  return false;
}

export function hasAppPassword(request: Request, settings: SettingsValues): boolean {
  const expected = String(settings.app_password ?? '');
  if (!expected) return false;
  return constantTimeEqual(request.headers.get('X-App-Password')?.trim() ?? '', expected);
}

export function authCookie(request: Request, token: string): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; Max-Age=${AUTH_MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function clearAuthCookie(request: Request): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${AUTH_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export async function validateCredentials(username: string, password: string, env: AuthEnv, settings: SettingsValues): Promise<{ valid: boolean; needsRehash: boolean }> {
  const expectedUsername = String(settings.username || 'admin');
  if (!constantTimeEqual(username, expectedUsername)) return { valid: false, needsRehash: false };
  const stored = String(settings.password ?? '');
  if (stored) return verifyPassword(password, stored);
  return { valid: constantTimeEqual(password, env.API_SECRET), needsRehash: false };
}

export async function verifyTurnstileToken(token: string | null, secret: string): Promise<boolean> {
  if (!token || !secret) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    const result = await response.json<{ success?: boolean }>();
    return result.success === true;
  } catch {
    return false;
  }
}

export async function issueTurnstileVerified(secret: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenPayload = { sub: 'turnstile', iat: now, exp: now + 3600, purpose: 'turnstile' };
  const encoded = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const data = `cfsm.${encoded}`;
  const signature = await crypto.subtle.sign(HMAC_ALGORITHM, await hmacKey(secret), new TextEncoder().encode(data));
  return `${data}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifyTurnstileVerified(token: string | null, secret: string): Promise<boolean> {
  return Boolean(token && await verifyToken(token, secret, 'turnstile'));
}

export interface AccessResult {
  authorized: boolean;
  appPassword: boolean;
  verified: boolean;
  turnstileVerified: string | null;
  response?: Response;
}

export async function authorizeDataRequest(request: Request, env: AuthEnv, settings: SettingsValues, options: { bypassTurnstile?: boolean; configWithoutTokenBypass?: boolean; requireAuthorized?: boolean } = {}): Promise<AccessResult> {
  const appPassword = hasAppPassword(request, settings);
  const authorized = appPassword || await checkAuth(request, env, settings);
  if ((settings.is_public !== 'true' || options.requireAuthorized) && !authorized) {
    return { authorized, appPassword, verified: false, turnstileVerified: null, response: Response.json({ error: 'Unauthorized', code: 401 }, { status: 401 }) };
  }
  if (settings.turnstile_enabled !== 'true' || options.bypassTurnstile || appPassword) {
    return { authorized, appPassword, verified: false, turnstileVerified: null };
  }
  const secret = sessionSecret(env, settings);
  const existing = request.headers.get('X-Turnstile-Verified');
  if (await verifyTurnstileVerified(existing, secret)) {
    return { authorized, appPassword, verified: true, turnstileVerified: existing };
  }
  const token = request.headers.get('X-Turnstile-Token');
  if (options.configWithoutTokenBypass && !token && !existing) {
    return { authorized, appPassword, verified: false, turnstileVerified: null };
  }
  if (token && await verifyTurnstileToken(token, String(settings.turnstile_secret_key ?? ''))) {
    const verified = await issueTurnstileVerified(secret);
    return { authorized, appPassword, verified: true, turnstileVerified: verified };
  }
  return { authorized, appPassword, verified: false, turnstileVerified: null, response: Response.json({ error: 'Verification failed', code: 403 }, { status: 403 }) };
}

export function unauthorizedResponse(): Response {
  return Response.json({ error: 'Unauthorized', code: 401 }, { status: 401 });
}

/** The browser socket request as the Hub receives it: marked with what the Worker verified, never with what the client claims. */
export function hubViewerRequest(request: Request, authorized: boolean): Request {
  const forwarded = new Request(request);
  forwarded.headers.delete(HUB_VIEWER_HEADER);
  if (authorized) forwarded.headers.set(HUB_VIEWER_HEADER, '1');
  return forwarded;
}
