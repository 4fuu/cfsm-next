import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constantTimeEqual, hashPassword, md5Hex, verifyPassword } from '../src/crypto.ts';
import { buildAgentConfig, normalizeMetrics, parseReport, toWireSamples, updateResponse } from '../src/ingest.ts';
import { authorizeDataRequest, generateToken, hubViewerRequest, verifyToken } from '../src/auth.ts';
import { runNotificationChecks, sendNotification } from '../src/notify.ts';
import { normalizedPageUrl } from '../src/cache.ts';
import { DEFAULT_SETTINGS, normalizeSettings, sanitizeAdminSettings } from '../src/settings.ts';
import { handleAdminAPI } from '../src/admin.ts';
import { FIXTURE_SERVERS } from './fixtures.ts';
import { MAX_REPORT_SAMPLES } from '../src/shared/types.ts';

test('page cache keys collapse language parameters', () => {
  assert.equal(normalizedPageUrl('https://example.test/?lang=en&b=2&a=1'), normalizedPageUrl('https://example.test/?language=zh&a=1&b=2'));
  assert.equal(normalizedPageUrl('https://example.test/s/node?tab=latency&hours=1&utm_source=x'), 'https://example.test/s/node?tab=latency&hours=1');
});

test('idle notification cron skips server and Hub reads', async () => {
  const queries: string[] = [];
  const db = {
    prepare(sql: string) {
      queries.push(sql);
      const statement = {
        bind() { return statement; },
        async all() { return { results: sql.includes('FROM settings') ? [{ key: 'site_options', value: '{}' }] : [] }; },
        async first() { return null; },
        async run() { return { success: true }; },
      };
      return statement;
    },
    async batch() {},
  } as unknown as D1Database;
  const env = {
    DB: db,
    HUB: {
      idFromName() { throw new Error('idle cron must not resolve the Hub'); },
      get() { throw new Error('idle cron must not call the Hub'); },
    },
  } as unknown as Parameters<typeof runNotificationChecks>[0];
  await runNotificationChecks(env, Date.now());
  assert.equal(queries.length, 2);
  assert.match(queries[0]!, /FROM settings/);
  assert.match(queries[1]!, /traffic_alert_percent/);
});

test('detail access can require authentication while the dashboard stays public', async () => {
  const settings = { ...DEFAULT_SETTINGS, is_public: 'true', turnstile_enabled: 'false' };
  const env = { API_SECRET: 'a-long-enough-local-test-secret' };
  const request = new Request('https://example.test/s/node');
  const publicAccess = await authorizeDataRequest(request, env, settings);
  assert.equal(publicAccess.response, undefined);
  const detailAccess = await authorizeDataRequest(request, env, settings, { requireAuthorized: true });
  assert.equal(detailAccess.response?.status, 401);
});

test('the Hub trusts only the viewer mark the Worker sets on a browser socket request', () => {
  const upgrade = { headers: { upgrade: 'websocket', 'x-cfsm-authorized': '1' } };
  const spoofed = hubViewerRequest(new Request('https://example.test/api/ws', upgrade), false);
  assert.equal(spoofed.headers.get('x-cfsm-authorized'), null);
  assert.equal(spoofed.headers.get('upgrade'), 'websocket');
  assert.equal(hubViewerRequest(new Request('https://example.test/api/ws', { headers: { upgrade: 'websocket' } }), true).headers.get('x-cfsm-authorized'), '1');
});

test('MD5 matches the standard known vector', async () => {
  assert.equal(await md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
});

test('metric normalization accepts numeric strings and preserves probe states', () => {
  const metrics = normalizeMetrics({
    cpu: '12.5', ram_total: '8192', processes: '42', ping_ct: '23', ping_cu: false,
    ping_cm: null, ping_bd: 'false', loss_ct: '0', loss_cu: 'false', loss_cm: null,
    disk: { read_bps: '4096', write_bps: 0, read_iops: 0, write_iops: 0, await_ms: 0, util: 0 },
  });
  assert.equal(metrics.cpu, 12.5);
  assert.equal(metrics.ram_total, 8192);
  assert.equal(metrics.processes, 42);
  assert.deepEqual(metrics.ping, { ct: 23, cu: false, cm: null, bd: false, node_1: false, node_2: false, node_3: false, node_4: false });
  assert.deepEqual(metrics.loss, { ct: 0, cu: false, cm: null, bd: false, node_1: false, node_2: false, node_3: false, node_4: false });
  assert.equal(metrics.disk?.read_bps, 4096);
});

test('report validation rejects malformed bodies and wrong secrets', () => {
  assert.throws(() => parseReport(null, 'secret'), error => error instanceof Error && 'status' in error && error.status === 400);
  assert.throws(() => parseReport({ id: 'node-1', secret: 'wrong', metrics: {} }, 'secret'), error => error instanceof Error && 'status' in error && error.status === 401);
  const report = parseReport({ id: 'node-1', secret: 'secret', metrics: { cpu: '7' }, sent_at: 1000, rtt_ms: 25, report_now_at: 900 }, 'secret');
  assert.equal(report.samples.length, 1);
  assert.equal(report.samples[0]?.metrics.cpu, 7);
  assert.equal(report.sentAt, 1000);
  assert.equal(report.rttMs, 25);
  assert.equal(report.reportNowAt, 900);
});

test('agent config response echoes schema, returns MD5, then 204 on match', async () => {
  const server = FIXTURE_SERVERS[0]!;
  const descriptor = await buildAgentConfig(server, DEFAULT_SETTINGS, 5);
  const params = new URLSearchParams(descriptor.body);
  assert.equal(params.get('schema_version'), '5');
  assert.equal(params.get('collect_interval'), '10');
  assert.equal(params.get('report_interval'), '60');
  assert.equal(params.get('wss_report_interval'), '2');
  assert.equal(params.get('connection_mode'), 'auto');
  assert.equal(params.get('ping_mode'), 'tcp');
  assert.ok(params.has('node_1'));
  assert.equal(descriptor.md5, await md5Hex(descriptor.body));
  assert.match(descriptor.md5, /^[0-9a-f]{32}$/);
  // An installed agent decodes the JSON payload into a typed struct: the
  // numbers must stay numbers, or it drops the whole configuration.
  assert.equal(typeof descriptor.payload.collect_interval, 'number');
  assert.equal(typeof descriptor.payload.report_interval, 'number');
  assert.equal(typeof descriptor.payload.reset_day, 'number');
  assert.equal(typeof descriptor.payload.schema_version, 'number');
  assert.equal(typeof descriptor.payload.wss_report_interval, 'number');
  assert.equal(descriptor.payload.collect_interval, 10);
  assert.equal(descriptor.payload.schema_version, 5);
  assert.equal(descriptor.payload.custom_ct, params.get('custom_ct'));
  const explicit = await buildAgentConfig({ ...server, collect_interval: 5 }, DEFAULT_SETTINGS, 5);
  assert.equal(new URLSearchParams(explicit.body).get('collect_interval'), '5');

  const first = await updateResponse(new Request('https://example.test/update', { headers: { 'X-Agent-Config-Schema': '5', 'X-Agent-Config-Md5': 'none' } }), server, DEFAULT_SETTINGS);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('x-agent-config-md5'), descriptor.md5);
  assert.equal(await first.text(), descriptor.body);
  const second = await updateResponse(new Request('https://example.test/update', { headers: { 'X-Agent-Config-Schema': '5', 'X-Agent-Config-Md5': descriptor.md5 } }), server, DEFAULT_SETTINGS);
  assert.equal(second.status, 204);
  const legacy = await updateResponse(new Request('https://example.test/update'), server, DEFAULT_SETTINGS);
  assert.equal(legacy.status, 200);
  assert.equal(await legacy.text(), 'OK');
});

test('wire samples preserve all probe states for the history writer', () => {
  const report = parseReport({
    id: 'node-1', secret: 'secret', samples: [{ ts: 123, metrics: { cpu: '7', ping_ct: false, ping_cu: null, ping_cm: '25', loss_ct: '0', loss_cu: false } }],
  }, 'secret');
  const sample = toWireSamples(report.samples)[0]!;
  assert.equal(sample.metrics.cpu, 7);
  assert.equal(sample.metrics.ping_ct, false);
  assert.equal(sample.metrics.ping_cu, null);
  assert.equal(sample.metrics.ping_cm, 25);
  assert.equal(sample.metrics.loss_ct, 0);
  assert.equal(sample.metrics.loss_cu, false);
});

test('custom webhook posts JSON with title and content', async () => {
  const originalFetch = globalThis.fetch;
  const captured: { body?: Record<string, unknown> } = {};
  globalThis.fetch = async (_input, init) => {
    captured.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response('', { status: 200 });
  };
  try {
    const error = await sendNotification({
      ...DEFAULT_SETTINGS,
      notification_webhook_enabled: 'true',
      notification_webhook_url: 'https://example.test/webhook',
      notification_webhook_method: 'POST',
      notification_webhook_format: 'json',
      notification_webhook_body: '{"title":"{{event}}","content":"{{notification}}"}',
    }, 'webhook body', { event: 'Test event' });
    assert.equal(error, null);
    assert.equal(captured.body?.title, 'Test event');
    assert.match(String(captured.body?.content), /webhook body/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('history retention settings default to 30 days and 500 MB and reject invalid values', () => {
  assert.equal(DEFAULT_SETTINGS.history_retention_days, '30');
  assert.equal(DEFAULT_SETTINGS.history_max_mb, '500');
  assert.equal(normalizeSettings({ history_retention_days: '45', history_max_mb: '750' }).history_retention_days, '45');
  assert.equal(normalizeSettings({ history_retention_days: '45', history_max_mb: '750' }).history_max_mb, '750');
  assert.equal(normalizeSettings({ history_retention_days: '0', history_max_mb: '-1' }).history_retention_days, '30');
  assert.equal(normalizeSettings({ history_retention_days: '0', history_max_mb: '-1' }).history_max_mb, '500');
});

test('password hashes and signed session tokens verify', async () => {
  const hash = await hashPassword('correct horse battery staple');
  assert.match(hash, /^pbkdf2_sha256\$50000\$/);
  assert.equal((await verifyPassword('correct horse battery staple', hash)).valid, true);
  assert.equal((await verifyPassword('wrong', hash)).valid, false);
  assert.equal(constantTimeEqual('same', 'same'), true);
  assert.equal(constantTimeEqual('same', 'diff'), false);
  const token = await generateToken('a-secret-with-at-least-32-characters');
  assert.equal(await verifyToken(token, 'a-secret-with-at-least-32-characters'), true);
  assert.equal(await verifyToken(token, 'a-different-secret-with-32-characters'), false);
});

test('the console reads no secret it does not need, only whether each is set', () => {
  const safe = sanitizeAdminSettings({ ...DEFAULT_SETTINGS, password: 'pbkdf2_sha256$50000$hash', app_password: 'an-app-password-of-24-chars', jwt_secret: 'signing-secret' });
  assert.equal(safe.password, undefined);
  assert.equal(safe.app_password, undefined);
  assert.equal(safe.jwt_secret, undefined);
  assert.equal(safe.password_configured, true);
  assert.equal(safe.app_password_configured, true);
  const bare = sanitizeAdminSettings({ ...DEFAULT_SETTINGS, password: '', app_password: '' });
  assert.equal(bare.password_configured, false);
  assert.equal(bare.app_password_configured, false);
});

test('the site default language keeps every language the theme has', () => {
  assert.equal(normalizeSettings({ default_language: 'zh-TW' }).default_language, 'zh-TW');
  assert.equal(normalizeSettings({ default_language: 'en' }).default_language, 'en');
  assert.equal(normalizeSettings({ default_language: 'ja' }).default_language, 'auto');
});

test('changing the admin password needs the current one, a session alone is not enough', async () => {
  const stored = JSON.stringify({ username: 'admin', password: await hashPassword('current-password') });
  const db = {
    prepare(sql: string) {
      const statement = {
        values: [] as unknown[],
        bind(...values: unknown[]) { statement.values = values; return statement; },
        async all() { return { results: sql.includes('FROM settings') ? [{ key: 'site_options', value: stored }] : [] }; },
        async first() { return null; },
        async run() { return { success: true }; },
      };
      return statement;
    },
    async batch() {},
  } as unknown as D1Database;
  const env = {
    DB: db,
    API_SECRET: 'a-secret-with-at-least-32-characters',
    HUB: { idFromName() { return 'hub'; }, get() { return { async fetch() { return new Response('{}'); } }; } },
  } as unknown as Parameters<typeof handleAdminAPI>[1];
  const token = await generateToken(env.API_SECRET);
  const call = (body: Record<string, unknown>) => handleAdminAPI(new Request('https://example.test/admin/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  }), env);

  const missing = await call({ action: 'save_settings', settings: { password: 'new-password' } });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json<{ error: string }>()).error, 'currentPasswordRequired');

  const wrong = await call({ action: 'save_settings', settings: { password: 'new-password' }, current_password: 'not-it' });
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json<{ error: string }>()).error, 'currentPasswordWrong');

  const unchanged = await call({ action: 'save_settings', settings: { site_title: 'Renamed' } });
  assert.equal(unchanged.status, 200);

  const right = await call({ action: 'save_settings', settings: { password: 'new-password' }, current_password: 'current-password' });
  assert.equal(right.status, 200);
});

test('a report carries a long backfill up to the shared limit, newest samples kept', () => {
  const first = Date.UTC(2026, 0, 1);
  const samples = Array.from({ length: MAX_REPORT_SAMPLES + 400 }, (_, index) => ({ ts: first + index * 1_000, metrics: { cpu: index % 100 } }));
  const report = parseReport({ id: 'node-1', secret: 'secret', samples }, 'secret');
  assert.equal(report.samples.length, MAX_REPORT_SAMPLES);
  assert.equal(report.samples[0]?.ts, first + 400 * 1_000);
  assert.equal(report.samples.at(-1)?.ts, first + (MAX_REPORT_SAMPLES + 399) * 1_000);
});
