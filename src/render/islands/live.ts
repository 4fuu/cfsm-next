import type { HubFrame, LiveServer, ProbeKey } from '../../shared/types.ts';
import { formatAge, formatBytes, formatPercent, formatSpeed, formatUptime } from '../../shared/format.ts';
import { languageOf, t } from '../../shared/i18n.ts';
import { latencyStrip } from '../charts.ts';

type ConnectionState = 'live' | 'reconnecting' | 'paused';

function fieldValue(server: LiveServer, field: string): number | string {
  switch (field) {
    case 'status': return server.is_online ? 'online' : 'offline';
    case 'state': return server.is_online ? 'online' : 'offline';
    case 'monthlyTraffic': return Number(server.net_rx_monthly) + Number(server.net_tx_monthly);
    case 'diskPercent': return server.disk_total > 0 ? (server.disk_used / server.disk_total) * 100 : 0;
    case 'last_seen': return server.last_seen_ts;
    case 'uptime': return server.boot_time;
    default: {
      const value = server[field as keyof LiveServer];
      return typeof value === 'number' || typeof value === 'string' ? value : '';
    }
  }
}

function formatted(field: string, value: number | string, server: LiveServer, now: number, language: ReturnType<typeof languageOf>): string {
  const format = field === 'cpu' || field === 'diskPercent' ? 'percent' : field === 'net_in_speed' || field === 'net_out_speed' ? 'speed' : field === 'monthlyTraffic' ? 'bytes' : field === 'ram_used' || field === 'ram_total' || field === 'disk_used' || field === 'disk_total' ? 'mb' : field === 'last_seen' ? 'age' : field === 'uptime' ? 'uptime' : '';
  switch (format) {
    case 'percent': return formatPercent(Number(value));
    case 'speed': return server.is_online ? formatSpeed(Number(value)) : '—';
    case 'bytes': return formatBytes(Number(value));
    case 'mb': return formatBytes(Number(value) * 1024 ** 2);
    case 'age': return formatAge(Number(value), now, language);
    case 'uptime': return formatUptime(value, now, language);
    default: return String(value);
  }
}

function updateServer(server: LiveServer, language: ReturnType<typeof languageOf>, now: number): void {
  const roots = Array.from(document.querySelectorAll<HTMLElement>('[data-server-id]')).filter((element) => element.dataset.serverId === server.id);
  for (const root of roots) {
    root.classList.toggle('is-offline', !server.is_online);
    for (const element of root.querySelectorAll<HTMLElement>('[data-field]')) {
      const field = element.dataset.field;
      if (!field) continue;
      if (field === 'latency') {
        const probes = (element.dataset.probes ?? '').split(',').filter(Boolean) as ProbeKey[];
        let labels: Record<ProbeKey, string> = { ct: 'CT', cu: 'CU', cm: 'CM', bd: 'BGP', node_1: 'N1', node_2: 'N2', node_3: 'N3', node_4: 'N4' };
        try { labels = JSON.parse(element.dataset.probeLabels ?? '{}') as Record<ProbeKey, string>; } catch { /* keep defaults */ }
        const width = Number(root.querySelector('svg')?.getAttribute('width')) || 320;
        element.innerHTML = latencyStrip(server.latency_window, probes, labels, { width, height: 72, title: 'Latency' });
        continue;
      }
      const value = fieldValue(server, field);
      if (field === 'status') {
        const textNode = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        if (textNode) textNode.textContent = t(language, server.is_online ? 'online' : 'offline');
        element.classList.toggle('online', server.is_online);
        element.classList.toggle('offline', !server.is_online);
      } else if (field === 'state') {
        element.textContent = t(language, server.is_online ? 'online' : 'offline');
        element.classList.toggle('online', server.is_online);
        element.classList.toggle('offline', !server.is_online);
      } else if (field === 'os') {
        element.textContent = element.textContent?.includes('·') ? `${server.os} · ${server.arch}` : server.os;
      } else {
        const next = formatted(field, value, server, now, language);
        if (element.textContent !== next) element.textContent = next;
      }
    }
    const percentages: Record<string, number> = {
      cpu: Number(server.cpu),
      ram: server.ram_total > 0 ? (server.ram_used / server.ram_total) * 100 : 0,
      disk: server.disk_total > 0 ? (server.disk_used / server.disk_total) * 100 : 0,
    };
    for (const meter of root.querySelectorAll<HTMLElement>('[data-meter-for]')) {
      const value = percentages[meter.dataset.meterFor ?? ''];
      if (value !== undefined) meter.style.width = `${Math.max(0, Math.min(100, value)).toFixed(1)}%`;
    }
  }
}

function updateSummary(servers: Map<string, LiveServer>, language: ReturnType<typeof languageOf>): void {
  if (!servers.size) return;
  const all = [...servers.values()];
  const values: Record<string, number> = {
    online: all.filter((server) => server.is_online).length,
    total: all.length,
    offline: all.filter((server) => !server.is_online).length,
    speedIn: all.filter((server) => server.is_online).reduce((sum, server) => sum + Number(server.net_in_speed), 0),
    speedOut: all.filter((server) => server.is_online).reduce((sum, server) => sum + Number(server.net_out_speed), 0),
    monthly: all.reduce((sum, server) => sum + Number(server.net_rx_monthly) + Number(server.net_tx_monthly), 0),
    totalTraffic: all.reduce((sum, server) => sum + Number(server.net_rx) + Number(server.net_tx), 0),
  };
  for (const element of document.querySelectorAll<HTMLElement>('[data-summary]')) {
    const key = element.dataset.summary ?? '';
    const value = values[key];
    if (value === undefined) continue;
    const format = element.dataset.format;
    const next = format === 'speed' ? formatSpeed(value) : format === 'bytes' ? formatBytes(value) : String(value);
    if (element.textContent !== next) element.textContent = next;
  }
  void language;
}

export function initLive(): void {
  const connection = document.querySelector<HTMLElement>('[data-connection]');
  if (!connection) return;
  const language = languageOf(document.documentElement.lang);
  const servers = new Map<string, LiveServer>();
  let socket: WebSocket | null = null;
  let retry = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastUpdate = Number(document.querySelector<HTMLElement>('[data-last-update]')?.dataset.lastUpdateTs) || Date.now();
  let expectedClose = false;
  let state: ConnectionState = 'reconnecting';

  const setState = (next: ConnectionState) => {
    state = next;
    connection.dataset.state = next;
    const label = connection.querySelector<HTMLElement>('[data-connection-label]');
    if (label) label.textContent = t(language, next === 'live' ? 'live' : next === 'paused' ? 'paused' : 'reconnecting');
  };
  const updateAge = () => {
    const now = Date.now();
    for (const element of document.querySelectorAll<HTMLElement>('[data-last-update]')) {
      element.textContent = state === 'live' ? '' : `· ${formatAge(lastUpdate, now, language)}`;
    }
    for (const server of servers.values()) updateServer(server, language, now);
  };
  const schedule = () => {
    if (document.hidden || retryTimer) return;
    const delay = Math.min(30_000, 1000 * 2 ** retry) + Math.random() * 250;
    retryTimer = setTimeout(() => { retryTimer = undefined; connect(); }, delay);
  };
  const connect = () => {
    if (document.hidden || socket) return;
    expectedClose = false;
    setState('reconnecting');
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(`${protocol}//${location.host}/api/ws`);
    socket.addEventListener('open', () => {
      retry = 0;
      setState('live');
      const detail = document.querySelector<HTMLElement>('[data-charts]');
      const id = detail?.dataset.serverId;
      socket?.send(JSON.stringify(id ? { type: 'subscribe', ids: [id] } : { type: 'subscribe', scope: 'all' }));
    });
    socket.addEventListener('message', (event) => {
      let frame: HubFrame;
      try { frame = JSON.parse(String(event.data)) as HubFrame; } catch { return; }
      if (frame.type !== 'snapshot' && frame.type !== 'tick') return;
      lastUpdate = frame.ts;
      for (const server of frame.servers) {
        servers.set(server.id, server);
        updateServer(server, language, Date.now());
      }
      updateSummary(servers, language);
      updateAge();
    });
    socket.addEventListener('close', () => {
      socket = null;
      if (expectedClose || document.hidden) return;
      retry++;
      setState('reconnecting');
      schedule();
    });
    socket.addEventListener('error', () => socket?.close());
  };
  const pause = () => {
    expectedClose = true;
    socket?.close(1000, 'hidden');
    socket = null;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    setState('paused');
    updateAge();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
    else { retry = 0; connect(); updateAge(); }
  });
  window.addEventListener('cfsm:servers', () => {
    const now = Date.now();
    for (const server of servers.values()) updateServer(server, language, now);
    updateSummary(servers, language);
  });
  window.setInterval(updateAge, 1000);
  if (document.hidden) pause();
  else connect();
}
