import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { HISTORY_RANGES } from '../src/shared/types.ts';
import { FIXTURE_SERVERS, FIXTURE_SITE_CONFIG, FIXTURE_SYS_CONFIG, fixtureHistory } from './fixtures.ts';
import { renderDashboard } from '../src/render/dashboard.ts';
import { renderDetail } from '../src/render/detail.ts';
import { renderAdminConsole, renderAdminLogin } from '../src/render/admin.ts';

const now = 1_796_566_070_000;

function dashboard(servers = FIXTURE_SERVERS): string {
  return renderDashboard({ servers, config: FIXTURE_SITE_CONFIG, sysConfig: FIXTURE_SYS_CONFIG, now });
}

test('dashboard HTML contains the fleet data in the first response', () => {
  const html = dashboard();
  for (const server of FIXTURE_SERVERS) assert.ok(html.includes(server.name));
  assert.match(html, /data-summary="online">5</);
  assert.match(html, /9\.3 MB\/s/);
  assert.match(html, /7\.3 MB\/s/);
  assert.match(html, /latency-strip/);
  assert.match(html, /globe-land/);
  assert.match(html, /data-view-link="table"/);
  assert.doesNotMatch(html, /<template data-node-template=/);
  assert.doesNotMatch(html, /<div data-node-list="table">/);
  assert.doesNotMatch(html, /<script src=/);
  assert.doesNotMatch(html, /fetch\(/);
});

test('dashboard server-renders the requested table view without duplicating cards', () => {
  const html = renderDashboard({ servers: FIXTURE_SERVERS, config: FIXTURE_SITE_CONFIG, sysConfig: FIXTURE_SYS_CONFIG, query: { view: 'table' }, now });
  assert.match(html, /<div data-node-list="table">/);
  assert.match(html, /<table class="data-table">/);
  assert.doesNotMatch(html, /data-node-list="cards"/);
  for (const server of FIXTURE_SERVERS) assert.ok(html.includes(server.name));
});

test('dashboard escapes untrusted names and site settings', () => {
  const hostile = '<script>alert("x")</script>';
  const servers = FIXTURE_SERVERS.map((server, index) => index === 0 ? { ...server, name: hostile, os: hostile } : server);
  const html = renderDashboard({ servers, config: { ...FIXTURE_SITE_CONFIG, site_title: hostile }, sysConfig: FIXTURE_SYS_CONFIG, now });
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes(hostile));
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
});

test('dashboard renders the offline state and recomputed summary', () => {
  const servers = FIXTURE_SERVERS.map((server, index) => index === 0 ? { ...server, is_online: false, last_seen_ts: now - 37 * 60_000, latency_window: [] } : server);
  const html = dashboard(servers);
  assert.match(html, /data-summary="online">4</);
  assert.match(html, /data-summary="offline">1</);
  assert.match(html, /data-summary="speedIn"[^>]*>1\.4 MB\/s</);
  assert.match(html, /离线/);
  assert.match(html, /No data/);
});

test('dashboard renders a finished empty-fleet state', () => {
  const html = dashboard([]);
  assert.match(html, /暂无节点/);
  assert.match(html, /data-summary="total">0</);
  assert.doesNotMatch(html, /data-server-id=/);
});

test('inline CSS and dashboard HTML fit the tightened budgets', () => {
  const html = dashboard();
  const css = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
  assert.ok(css.length > 0);
  assert.ok(gzipSync(css).length <= 6000);
  assert.ok(gzipSync(html).length <= 30 * 1024);
});

test('detail HTML contains every history range and the honest resolution', () => {
  const server = FIXTURE_SERVERS[0]!;
  const history = fixtureHistory(server.id, 1, 300_000, now);
  const html = renderDetail({ server, history, config: FIXTURE_SITE_CONFIG, sysConfig: FIXTURE_SYS_CONFIG, hours: 1, now });
  for (const range of HISTORY_RANGES) assert.ok(html.includes(`data-range="${range.hours}"`));
  assert.match(html, /5-minute averages/);
  for (const id of ['latency-chart', 'cpu-memory-chart', 'network-chart', 'disk-chart', 'connections-chart']) assert.ok(html.includes(`id="${id}"`));
  assert.match(html, /data-hover-times=/);
  assert.match(html, /data-island="detail"/);
});

test('long-range charts use date scales instead of repeated clock labels', () => {
  const server = FIXTURE_SERVERS[0]!;
  const history = fixtureHistory(server.id, 2160, 10_800_000, now);
  const html = renderDetail({ server, history, config: FIXTURE_SITE_CONFIG, sysConfig: FIXTURE_SYS_CONFIG, hours: 2160, now });
  assert.match(html, /data-hover-time-format="date"/);
  assert.match(html, />\d{2}-\d{2}</);
});

test('admin login and console expose native forms with legacy actions', () => {
  const login = renderAdminLogin({ config: FIXTURE_SITE_CONFIG });
  assert.match(login, /method="post" action="\/admin\/api"/);
  assert.match(login, /name="action" value="login"/);
  assert.match(login, /name="password" type="password"/);
  assert.match(login, /data-island="admin"/);
  const base = { config: FIXTURE_SITE_CONFIG, servers: FIXTURE_SERVERS, settings: {}, now };
  const servers = renderAdminConsole(base);
  assert.match(servers, /name="action" value="delete"/);
  assert.match(servers, /name="action" value="logout"/);
  assert.match(servers, /admin-table/);
  assert.match(renderAdminConsole({ ...base, view: 'add' }), /name="action" value="add"/);
  assert.match(renderAdminConsole({ ...base, view: 'edit', editServerId: FIXTURE_SERVERS[0]!.id }), /name="action" value="edit"/);
  assert.match(renderAdminConsole({ ...base, view: 'settings' }), /name="action" value="save_settings"/);
  const notifications = renderAdminConsole({ ...base, view: 'notifications' });
  assert.match(notifications, /name="action" value="save_settings"/);
  assert.match(notifications, /name="action" value="send_test_notification"/);
  assert.match(notifications, /notification_webhook_url/);
  assert.doesNotMatch(notifications, /\son[a-z]+\s*=/i);
});

test('admin renders field errors, confirmations, and result notices', () => {
  const base = { config: FIXTURE_SITE_CONFIG, servers: FIXTURE_SERVERS, settings: {}, now };
  const validation = renderAdminConsole({ ...base, view: 'add', fieldErrors: { name: '请输入节点名称。' } });
  assert.match(validation, /field-error/);
  assert.match(validation, /aria-invalid="true"/);
  const confirmation = renderAdminConsole({ ...base, confirmDeleteId: FIXTURE_SERVERS[0]!.id });
  assert.match(confirmation, /confirm-card/);
  assert.match(confirmation, /name="action" value="delete"/);
  assert.match(renderAdminConsole({ ...base, view: 'settings', notice: { tone: 'success', message: '设置已保存。' } }), /设置已保存/);
  assert.match(renderAdminConsole({ ...base, view: 'notifications', notice: { tone: 'error', message: '测试通知发送失败。' } }), /测试通知发送失败/);
  assert.match(renderAdminLogin({ config: FIXTURE_SITE_CONFIG, error: '会话已过期，请重新登录。' }), /会话已过期/);
});
