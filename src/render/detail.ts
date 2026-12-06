import { HISTORY_RANGES, type HistoryResponse, type LiveServer, type SiteConfig, type SysConfig } from '../shared/types.ts';
import { formatAge, formatBytes, formatExpiry, formatPercent, formatSpeed, formatUptime, type Language } from '../shared/format.ts';
import { t } from '../shared/i18n.ts';
import { escapeAttribute, escapeHtml } from './html.ts';
import { flag, renderLayout } from './layout.ts';
import { renderHistoryCharts } from './history-charts.ts';

export interface DetailOptions {
  server: LiveServer;
  history: HistoryResponse;
  config: SiteConfig;
  sysConfig?: SysConfig;
  hours?: number;
  now?: number;
}

function fact(label: string, value: string, field?: string, format?: string): string {
  return `<div class="fact"><dt>${escapeHtml(label)}</dt><dd${field ? ` data-field="${escapeAttribute(field)}"${format ? ` data-format="${escapeAttribute(format)}"` : ''}` : ''}>${escapeHtml(value)}</dd></div>`;
}

export function renderDetail(options: DetailOptions): string {
  const language = options.config.default_language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
  const now = options.now ?? Date.now();
  const { server } = options;
  const requested = options.hours ?? options.history.hours ?? 1;
  const hours = HISTORY_RANGES.some((range) => range.hours === requested) ? requested : 1;
  const charts = renderHistoryCharts(options.history, options.sysConfig, language);
  const status = server.is_online ? t(language, 'online') : t(language, 'offline');
  const hero = `<section class="detail-hero" aria-labelledby="node-title"><a class="quiet" href="/">← ${escapeHtml(t(language, 'back'))}</a><div class="card group" data-server-id="${escapeAttribute(server.id)}"><div class="detail-title"><h1 id="node-title">${flag(server.region)}${escapeHtml(server.name)}</h1><span class="status ${server.is_online ? 'online' : 'offline'}" data-field="status"><span class="status-dot" aria-hidden="true"></span>${escapeHtml(status)}</span></div><div class="state-reading"><strong class="state-value ${server.is_online ? 'online' : 'offline'}" data-field="state">${escapeHtml(status)}</strong><div class="state-note"><div>↓ <span data-field="net_in_speed" data-format="speed">${escapeHtml(formatSpeed(server.net_in_speed))}</span> · ↑ <span data-field="net_out_speed" data-format="speed">${escapeHtml(formatSpeed(server.net_out_speed))}</span></div><div>${escapeHtml(t(language, 'lastSeen'))} <span data-field="last_seen">${escapeHtml(formatAge(server.last_seen_ts, now, language))}</span></div></div></div><dl class="facts">${fact(t(language, 'system'), `${server.os} · ${server.kernel_version}`)}${fact(t(language, 'cpu'), `${server.cpu_info} · ${server.cpu_cores} ${t(language, 'cores')}`)}${fact(t(language, 'memory'), `${formatBytes(server.ram_used * 1024 ** 2)} / ${formatBytes(server.ram_total * 1024 ** 2)}`)}${fact(t(language, 'disk'), `${formatBytes(server.disk_used * 1024 ** 2)} / ${formatBytes(server.disk_total * 1024 ** 2)}`)}${fact(t(language, 'architecture'), server.arch)}${fact(t(language, 'load'), server.load_avg || '—')}${fact(t(language, 'ipv4'), server.ip_v4 || '—')}${fact(t(language, 'agent'), server.agent_version || '—')}${fact(t(language, 'uptime'), formatUptime(server.boot_time, now, language), 'uptime')}${fact(t(language, 'expiry'), formatExpiry(server.expire_date, now, language))}</dl></div></section>`;
  const rangeLinks = HISTORY_RANGES.map((range) => `<a href="/s/${encodeURIComponent(server.id)}${escapeAttribute(`?hours=${range.hours}`)}" data-range="${range.hours}"${range.hours === hours ? ' aria-current="true"' : ''}>${escapeHtml(range.label)}</a>`).join('');
  const chartHead = (title: string, slot: string, extra = ''): string => `<div class="chart-head"><h3>${escapeHtml(title)}</h3>${extra}<output class="chart-readout" data-readout="${slot}" aria-live="polite"></output></div>`;
  const chartSection = `<section class="section" aria-labelledby="history-title"><div class="section-head"><div><p class="eyebrow">${escapeHtml(t(language, 'range'))}</p><h2 id="history-title">${escapeHtml(t(language, 'latency'))} / ${escapeHtml(t(language, 'cpu'))}</h2></div></div><div class="group range-bar"><nav class="range-links" aria-label="${escapeHtml(t(language, 'range'))}">${rangeLinks}</nav><span class="resolution" data-resolution>${escapeHtml(charts.resolution)}</span></div><div class="grid charts" data-charts data-server-id="${escapeAttribute(server.id)}" data-sys-config="${escapeAttribute(JSON.stringify(options.sysConfig ?? {}))}"><article class="card chart-card span-12">${chartHead(t(language, 'latency'), 'latency')}<div data-chart-slot="latency">${charts.latency}</div></article><article class="card chart-card span-7">${chartHead(`${t(language, 'cpu')} / ${t(language, 'memory')}`, 'cpuMemory')}<div data-chart-slot="cpuMemory">${charts.cpuMemory}</div></article><article class="card chart-card span-5">${chartHead(t(language, 'traffic'), 'network')}<div data-chart-slot="network">${charts.network}</div></article><article class="card chart-card span-7">${chartHead(t(language, 'disk'), 'disk', '<div class="chart-legend"><span class="legend-item"><span class="legend-line"></span>读取</span><span class="legend-item"><span class="legend-line dashed"></span>写入</span></div>')}<div data-chart-slot="disk">${charts.disk}</div></article><article class="card chart-card span-5">${chartHead(t(language, 'connections'), 'connections')}<div data-chart-slot="connections">${charts.connections}</div></article></div></section>`;
  const main = `${hero}${chartSection}`;
  return renderLayout({ title: `${server.name} · ${options.config.site_title}`, config: options.config, language, main, lastUpdate: server.last_updated, now, island: 'detail' });
}
