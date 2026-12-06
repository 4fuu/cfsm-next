import type { LiveServer, ProbeKey, ServerStats, SiteConfig, SysConfig } from '../shared/types.ts';
import { PROBE_KEYS } from '../shared/types.ts';
import { formatBytes, formatExpiry, formatNumber, formatPercent, formatSpeed, formatTrafficLimit, formatUptime, type Language } from '../shared/format.ts';
import { t } from '../shared/i18n.ts';
import { latencyStrip } from './charts.ts';
import { escapeAttribute, escapeHtml, joinClasses, queryString } from './html.ts';
import { flag, renderLayout } from './layout.ts';
import { renderGlobe } from './globe.ts';
import type { SceneKind } from './scenes.ts';

export type DashboardSort = 'default' | 'name' | 'cpu' | 'memory' | 'disk' | 'uptime' | 'expiry';
export type DashboardView = 'cards' | 'table';

export interface DashboardQuery {
  group?: string;
  q?: string;
  sort?: DashboardSort;
  view?: DashboardView;
  scene?: SceneKind;
  paused?: boolean;
}

export interface DashboardOptions {
  servers: LiveServer[];
  stats?: ServerStats;
  config: SiteConfig;
  sysConfig?: SysConfig;
  query?: DashboardQuery;
  now?: number;
}

interface NormalizedQuery {
  group: string;
  q: string;
  sort: DashboardSort;
  view: DashboardView;
}

const SORTS: DashboardSort[] = ['default', 'name', 'cpu', 'memory', 'disk', 'uptime', 'expiry'];

function normalizeQuery(query: DashboardQuery | undefined): NormalizedQuery {
  const sort = query?.sort && SORTS.includes(query.sort) ? query.sort : 'default';
  return {
    group: query?.group?.trim() ?? '',
    q: query?.q?.trim() ?? '',
    sort,
    view: query?.view === 'table' ? 'table' : 'cards',
  };
}

function dashboardUrl(query: NormalizedQuery, changes: Partial<NormalizedQuery> = {}): string {
  const next = { ...query, ...changes };
  return `/${queryString({ group: next.group || undefined, q: next.q || undefined, sort: next.sort === 'default' ? undefined : next.sort, view: next.view === 'cards' ? undefined : next.view })}`;
}

function usagePercent(used: number, total: number): number {
  return total > 0 ? (used / total) * 100 : 0;
}

function meter(value: number, field: string, tone: 'normal' | 'warn' | 'accent' = 'normal'): string {
  const width = Math.max(0, Math.min(100, value));
  return `<div class="meter ${tone === 'normal' ? '' : tone}" aria-hidden="true"><span data-meter-for="${escapeAttribute(field)}" style="width:${width.toFixed(1)}%"></span></div>`;
}

function probeLabels(sysConfig: SysConfig | undefined, language: Language): Record<ProbeKey, string> {
  return {
    ct: sysConfig?.custom_ct_name || (language === 'zh' ? '电信' : 'CT'),
    cu: sysConfig?.custom_cu_name || (language === 'zh' ? '联通' : 'CU'),
    cm: sysConfig?.custom_cm_name || (language === 'zh' ? '移动' : 'CM'),
    bd: sysConfig?.custom_bd_name || 'BGP',
    node_1: sysConfig?.node_1_name || 'N1',
    node_2: sysConfig?.node_2_name || 'N2',
    node_3: sysConfig?.node_3_name || 'N3',
    node_4: sysConfig?.node_4_name || 'N4',
  };
}

function probesFor(server: LiveServer): ProbeKey[] {
  return PROBE_KEYS.filter((key) => {
    if (key === 'ct' || key === 'cu' || key === 'cm') return server.ping[key] !== false || server.loss[key] !== false || server.latency_window.some((point) => point[key] !== undefined && point[key] !== false);
    const configField = key === 'bd' ? 'custom_bd' : key;
    return Boolean(server[configField as keyof LiveServer]) && (server.ping[key] !== false || server.loss[key] !== false);
  });
}

function statusMarkup(server: LiveServer, language: Language): string {
  return `<span class="status ${server.is_online ? 'online' : 'offline'}" data-field="status"><span class="status-dot" aria-hidden="true"></span>${escapeHtml(t(language, server.is_online ? 'online' : 'offline'))}</span>`;
}

function latencyMarkup(server: LiveServer, sysConfig: SysConfig | undefined, language: Language, width: number): string {
  const probes = probesFor(server);
  return `<div data-field="latency" data-probes="${escapeAttribute(probes.join(','))}" data-probe-labels="${escapeAttribute(JSON.stringify(probeLabels(sysConfig, language)))}">${latencyStrip(server.latency_window, probes, probeLabels(sysConfig, language), { width, height: 72, title: t(language, 'latency') })}</div>`;
}

function nodeCard(server: LiveServer, index: number, count: number, options: DashboardOptions, language: Language, now: number): string {
  const cpu = Number(server.cpu) || 0;
  const ramPercent = usagePercent(Number(server.ram_used), Number(server.ram_total));
  const diskPercent = usagePercent(Number(server.disk_used), Number(server.disk_total));
  const monthly = Number(server.net_rx_monthly) + Number(server.net_tx_monthly);
  const classes = joinClasses(
    'card', 'node-card', 'span-4',
    count > 1 && count % 3 === 1 && index >= count - 2 && 'node-card--pair',
    count > 1 && count % 3 === 1 && index === count - 2 && 'node-card--pair-start',
    count === 1 && 'node-card--single',
    !server.is_online && 'is-offline',
  );
  return `<article class="${classes}" data-server-id="${escapeAttribute(server.id)}"><div class="node-head"><h3 class="node-name">${flag(server.region)}<a href="/s/${encodeURIComponent(server.id)}">${escapeHtml(server.name)}</a></h3>${statusMarkup(server, language)}</div><div class="node-meta"><span data-field="os">${escapeHtml(server.os)} · ${escapeHtml(server.arch)}</span><span>${escapeHtml(t(language, 'uptime'))} <span data-field="uptime">${escapeHtml(formatUptime(server.boot_time, now, language))}</span> · ${escapeHtml(t(language, 'expiry'))} ${escapeHtml(formatExpiry(server.expire_date, now, language))}</span></div><div class="card-row metric-grid"><div class="metric"><span class="metric-label">${escapeHtml(t(language, 'cpu'))} · ${escapeHtml(formatNumber(server.cpu_cores))} ${escapeHtml(t(language, 'cores'))}</span><span class="metric-value" data-field="cpu" data-format="percent">${escapeHtml(formatPercent(cpu))}</span>${meter(cpu, 'cpu', cpu >= 80 ? 'accent' : cpu >= 55 ? 'warn' : 'normal')}</div><div class="metric"><span class="metric-label">${escapeHtml(t(language, 'memory'))}</span><span class="metric-value"><span data-field="ram_used" data-format="mb">${escapeHtml(formatBytes(server.ram_used * 1024 ** 2))}</span> / <span data-field="ram_total" data-format="mb">${escapeHtml(formatBytes(server.ram_total * 1024 ** 2))}</span></span>${meter(ramPercent, 'ram', ramPercent >= 85 ? 'accent' : ramPercent >= 70 ? 'warn' : 'normal')}</div></div><div class="card-row metric-grid"><div class="metric"><span class="metric-label">${escapeHtml(t(language, 'disk'))}</span><span class="metric-value"><span data-field="disk_used" data-format="mb">${escapeHtml(formatBytes(server.disk_used * 1024 ** 2))}</span> / <span data-field="disk_total" data-format="mb">${escapeHtml(formatBytes(server.disk_total * 1024 ** 2))}</span></span>${meter(diskPercent, 'disk', diskPercent >= 85 ? 'accent' : diskPercent >= 70 ? 'warn' : 'normal')}</div><div class="metric"><span class="metric-label">${escapeHtml(t(language, 'traffic'))}</span><span class="metric-value" data-field="monthlyTraffic" data-format="bytes">${escapeHtml(formatBytes(monthly))}</span><span class="metric-label">${escapeHtml(formatTrafficLimit(server.traffic_limit, monthly, language))}</span></div></div><div class="card-row throughput"><div><span class="direction">↓ ${escapeHtml(t(language, 'download'))}</span><span class="metric-value" data-field="net_in_speed" data-format="speed">${escapeHtml(server.is_online ? formatSpeed(server.net_in_speed) : '—')}</span></div><div><span class="direction">↑ ${escapeHtml(t(language, 'upload'))}</span><span class="metric-value" data-field="net_out_speed" data-format="speed">${escapeHtml(server.is_online ? formatSpeed(server.net_out_speed) : '—')}</span></div></div><div class="card-row">${latencyMarkup(server, options.sysConfig, language, 320)}</div></article>`;
}

function nodeRow(server: LiveServer, options: DashboardOptions, language: Language, now: number): string {
  const monthly = Number(server.net_rx_monthly) + Number(server.net_tx_monthly);
  return `<tr data-server-id="${escapeAttribute(server.id)}"><td><span class="node-cell">${flag(server.region)}<a href="/s/${encodeURIComponent(server.id)}">${escapeHtml(server.name)}</a></span><span class="muted" data-field="os">${escapeHtml(server.os)}</span></td><td>${statusMarkup(server, language)}</td><td class="num" data-field="cpu" data-format="percent">${escapeHtml(formatPercent(server.cpu))}</td><td class="num"><span data-field="ram_used" data-format="mb">${escapeHtml(formatBytes(server.ram_used * 1024 ** 2))}</span> / <span data-field="ram_total" data-format="mb">${escapeHtml(formatBytes(server.ram_total * 1024 ** 2))}</span></td><td class="num" data-field="diskPercent" data-format="percent">${escapeHtml(formatPercent(usagePercent(server.disk_used, server.disk_total)))}</td><td class="num" data-field="monthlyTraffic" data-format="bytes">${escapeHtml(formatBytes(monthly))}</td><td class="num"><span data-field="net_in_speed" data-format="speed">${escapeHtml(server.is_online ? formatSpeed(server.net_in_speed) : '—')}</span><br><span data-field="net_out_speed" data-format="speed">${escapeHtml(server.is_online ? formatSpeed(server.net_out_speed) : '—')}</span></td><td class="latency-cell">${latencyMarkup(server, options.sysConfig, language, 180)}</td></tr>`;
}

function statsOf(servers: LiveServer[], supplied: ServerStats | undefined): ServerStats {
  if (supplied) return supplied;
  return {
    total: servers.length,
    online: servers.filter((server) => server.is_online).length,
    offline: servers.filter((server) => !server.is_online).length,
    globalSpeedIn: servers.filter((server) => server.is_online).reduce((sum, server) => sum + Number(server.net_in_speed || 0), 0),
    globalSpeedOut: servers.filter((server) => server.is_online).reduce((sum, server) => sum + Number(server.net_out_speed || 0), 0),
    globalNetTx: servers.reduce((sum, server) => sum + Number(server.net_tx || 0), 0),
    globalNetRx: servers.reduce((sum, server) => sum + Number(server.net_rx || 0), 0),
  };
}

export function filterAndSortServers(servers: LiveServer[], query: NormalizedQuery, now: number): LiveServer[] {
  const search = query.q.toLocaleLowerCase();
  const filtered = servers.filter((server) => {
    if (query.group && server.region.toUpperCase() !== query.group.toUpperCase()) return false;
    if (!search) return true;
    return `${server.name} ${server.os} ${server.tags} ${server.server_group} ${server.region}`.toLocaleLowerCase().includes(search);
  });
  return filtered.sort((a, b) => {
    switch (query.sort) {
      case 'name': return a.name.localeCompare(b.name);
      case 'cpu': return Number(b.cpu) - Number(a.cpu);
      case 'memory': return usagePercent(b.ram_used, b.ram_total) - usagePercent(a.ram_used, a.ram_total);
      case 'disk': return usagePercent(b.disk_used, b.disk_total) - usagePercent(a.disk_used, a.disk_total);
      case 'uptime': return Number(a.boot_time) - Number(b.boot_time);
      case 'expiry': return a.expire_date.localeCompare(b.expire_date);
      default: return a.sort_order - b.sort_order || a.name.localeCompare(b.name);
    }
  });
}

export function renderDashboard(options: DashboardOptions): string {
  const language = options.config.default_language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
  const now = options.now ?? Date.now();
  const query = normalizeQuery(options.query);
  const servers = filterAndSortServers([...options.servers], query, now);
  const stats = statsOf(options.servers, options.stats);
  const regions = Array.from(new Set(options.servers.map((server) => server.region.toUpperCase()))).sort();
  const monthly = options.servers.reduce((sum, server) => sum + Number(server.net_rx_monthly) + Number(server.net_tx_monthly), 0);
  const totalTraffic = Number(stats.globalNetRx) + Number(stats.globalNetTx);
  const configuredScene = options.config.theme_options.scene === 'wraith' ? 'ghost' : options.config.theme_options.scene ?? 'pond';
  const scene = options.query?.scene ?? (options.config.theme_options.pond ? configuredScene : 'off');
  const summary = `<section class="hero grid" aria-labelledby="page-title"><div class="span-8 section-head"><div><p class="eyebrow">${escapeHtml(options.config.site_title)}</p><h1 id="page-title">${escapeHtml(t(language, 'overview'))}</h1><p>${escapeHtml(t(language, 'nodes'))} ${stats.total} · ${escapeHtml(t(language, 'regions'))} ${regions.length}</p></div></div><div class="card span-8"><h2 class="sr-only">${escapeHtml(t(language, 'overview'))}</h2><div class="summary-primary"><div class="summary-metric summary-online"><span class="label">${escapeHtml(t(language, 'online'))}</span><strong class="summary-value"><span data-summary="online">${stats.online}</span><small> / <span data-summary="total">${stats.total}</span></small></strong></div><div class="summary-metric"><span class="label">↓ ${escapeHtml(t(language, 'download'))}</span><strong class="summary-value" data-summary="speedIn" data-format="speed">${escapeHtml(formatSpeed(stats.globalSpeedIn))}</strong></div><div class="summary-metric"><span class="label">↑ ${escapeHtml(t(language, 'upload'))}</span><strong class="summary-value" data-summary="speedOut" data-format="speed">${escapeHtml(formatSpeed(stats.globalSpeedOut))}</strong></div></div><div class="summary-secondary"><span>${escapeHtml(t(language, 'monthlyTraffic'))} <strong data-summary="monthly" data-format="bytes">${escapeHtml(formatBytes(monthly))}</strong></span><span>${escapeHtml(t(language, 'totalTraffic'))} <strong data-summary="totalTraffic" data-format="bytes">${escapeHtml(formatBytes(totalTraffic))}</strong></span><span>${escapeHtml(t(language, 'offline'))} <strong data-summary="offline">${stats.offline}</strong></span></div></div><aside class="card globe-card span-4" aria-labelledby="globe-title"><div class="section-head"><h2 id="globe-title">${escapeHtml(t(language, 'distribution'))}</h2><span class="muted">${regions.length}</span></div>${renderGlobe(options.servers, 280)}<div class="region-links">${regions.map((region) => `<a class="chip" href="${escapeAttribute(dashboardUrl(query, { group: query.group === region ? '' : region }))}"${query.group === region ? ' aria-current="true"' : ''}>${escapeHtml(region)} ${options.servers.filter((server) => server.region.toUpperCase() === region).length}</a>`).join('')}</div></aside></section>`;
  const groupLinks = `<div class="region-links" aria-label="${escapeHtml(t(language, 'regions'))}"><a class="chip" href="${escapeAttribute(dashboardUrl(query, { group: '' }))}"${!query.group ? ' aria-current="true"' : ''}>${escapeHtml(t(language, 'all'))} ${options.servers.length}</a>${regions.map((region) => `<a class="chip" href="${escapeAttribute(dashboardUrl(query, { group: region }))}"${query.group === region ? ' aria-current="true"' : ''}>${escapeHtml(region)} ${options.servers.filter((server) => server.region.toUpperCase() === region).length}</a>`).join('')}</div>`;
  const toolbar = `<div class="toolbar">${groupLinks}<div class="toolbar"><form method="get" action="/" data-search-form><input type="hidden" name="group" value="${escapeAttribute(query.group)}"><input type="hidden" name="view" value="${escapeAttribute(query.view)}"><label class="sr-only" for="node-search">${escapeHtml(t(language, 'search'))}</label><input class="search-input" id="node-search" name="q" type="search" placeholder="${escapeAttribute(t(language, 'searchPlaceholder'))}" value="${escapeAttribute(query.q)}"><label class="sr-only" for="node-sort">${escapeHtml(t(language, 'sort'))}</label><select class="select" id="node-sort" name="sort">${SORTS.map((sort) => `<option value="${sort}"${query.sort === sort ? ' selected' : ''}>${escapeHtml(t(language, `${sort}Sort`))}</option>`).join('')}</select><button class="quiet" type="submit">${escapeHtml(t(language, 'apply'))}</button></form><div class="view-switch" aria-label="${escapeHtml(t(language, 'view'))}"><a href="${escapeAttribute(dashboardUrl(query, { view: 'cards' }))}" data-view-link="cards"${query.view === 'cards' ? ' aria-current="true"' : ''}>${escapeHtml(t(language, 'cards'))}</a><a href="${escapeAttribute(dashboardUrl(query, { view: 'table' }))}" data-view-link="table"${query.view === 'table' ? ' aria-current="true"' : ''}>${escapeHtml(t(language, 'table'))}</a></div></div></div>`;
  const empty = options.servers.length === 0
    ? `<div class="card empty-state"><div><h3>${escapeHtml(t(language, 'noNodes'))}</h3><p>${escapeHtml(t(language, 'noNodesBody'))}</p></div></div>`
    : servers.length === 0
      ? `<div class="card empty-state"><div><h3>${escapeHtml(t(language, 'noMatches'))}</h3><p>${escapeHtml(t(language, 'noMatchesBody'))}</p><div class="form-actions"><a class="quiet" href="${escapeAttribute(dashboardUrl(query, { group: '', q: '' }))}">${escapeHtml(t(language, 'clearFilters'))}</a></div></div></div>`
      : '';
  const cardContent = `<div class="grid node-grid">${servers.map((server, index) => nodeCard(server, index, servers.length, options, language, now)).join('')}</div>`;
  const tableContent = `<div class="card table-card"><div class="table-wrap"><table class="data-table"><thead><tr><th>${escapeHtml(t(language, 'node'))}</th><th>${escapeHtml(t(language, 'currentState'))}</th><th class="num">${escapeHtml(t(language, 'cpu'))}</th><th class="num">${escapeHtml(t(language, 'memory'))}</th><th class="num">${escapeHtml(t(language, 'disk'))}</th><th class="num">${escapeHtml(t(language, 'traffic'))}</th><th class="num">↓ / ↑</th><th>${escapeHtml(t(language, 'latency'))}</th></tr></thead><tbody>${servers.map((server) => nodeRow(server, options, language, now)).join('')}</tbody></table></div></div>`;
  const cards = empty ? empty : query.view === 'cards' ? `<div data-node-list="cards">${cardContent}</div>` : '';
  const table = empty || query.view !== 'table' ? '' : `<div data-node-list="table">${tableContent}</div>`;
  const main = `${summary}<section class="section" aria-labelledby="nodes-title"><div class="section-head"><div><p class="eyebrow">${escapeHtml(t(language, 'nodes'))}</p><h2 id="nodes-title">${escapeHtml(t(language, 'nodes'))} <span class="muted">${servers.length}</span></h2></div></div><div class="group">${toolbar}</div><div class="group">${cards}${table}</div></section>`;
  const lastUpdate = options.servers.reduce((latest, server) => Math.max(latest, Number(server.last_updated) || 0), 0) || now;
  return renderLayout({ title: options.config.site_title || t(language, 'overview'), config: options.config, language, main, scene, scenePaused: options.query?.paused, lastUpdate, now });
}
