import type { HistoryResponse, SysConfig } from '../../shared/types.ts';
import { formatDate, formatTime } from '../../shared/format.ts';
import { languageOf } from '../../shared/i18n.ts';
import { renderHistoryCharts, type HistoryChartSet } from '../history-charts.ts';

function attachHover(root: HTMLElement): void {
  for (const svg of root.querySelectorAll<SVGSVGElement>('svg[data-hover-times]')) {
    if (svg.dataset.hoverReady === 'true') continue;
    svg.dataset.hoverReady = 'true';
    svg.addEventListener('pointermove', (event) => {
      const times = (svg.dataset.hoverTimes ?? '').split(',').filter(Boolean).map(Number);
      const values = (svg.dataset.hoverValues ?? '').split(';');
      const labels = (svg.dataset.hoverLabels ?? '').split('|');
      const plot = (svg.dataset.plot ?? '').split(',').map(Number);
      if (!times.length || plot.length !== 4 || plot[2] === undefined) return;
      const rect = svg.getBoundingClientRect();
      const viewWidth = svg.viewBox.baseVal.width || rect.width;
      const x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * viewWidth;
      const indices = (svg.dataset.hoverIndices ?? '').split(',').filter(Boolean).map(Number);
      const lastIndex = indices.at(-1) ?? times.length - 1;
      const rawIndex = Math.max(0, Math.min(lastIndex, Math.round(((x - (plot[0] ?? 0)) / (plot[2] ?? 1)) * lastIndex)));
      const index = indices.length
        ? indices.reduce((best, candidate, candidateIndex) => Math.abs(candidate - rawIndex) < Math.abs((indices[best] ?? rawIndex) - rawIndex) ? candidateIndex : best, 0)
        : rawIndex;
      const row = values[index]?.split(', ') ?? [];
      const output = svg.closest('.chart-card')?.querySelector<HTMLOutputElement>('[data-readout]');
      if (!output) return;
      const ts = times[index];
      const timeFormat = svg.dataset.hoverTimeFormat;
      const timeLabel = ts === undefined ? '' : timeFormat === 'date' ? formatDate(ts) : timeFormat === 'month' ? formatDate(ts).slice(0, 7) : formatTime(ts);
      output.textContent = ts === undefined ? '' : `${timeLabel} · ${labels.map((label, labelIndex) => `${label} ${row[labelIndex] ?? '—'}`).join(' · ')}`;
    });
    svg.addEventListener('pointerleave', () => {
      const output = svg.closest('.chart-card')?.querySelector<HTMLOutputElement>('[data-readout]');
      if (output) output.textContent = '';
    });
  }
}

function applyCharts(charts: HistoryChartSet, root: HTMLElement): void {
  const slots: Array<[string, string]> = [['latency', charts.latency], ['cpuMemory', charts.cpuMemory], ['network', charts.network], ['disk', charts.disk], ['connections', charts.connections]];
  for (const [name, markup] of slots) {
    const slot = root.querySelector<HTMLElement>(`[data-chart-slot="${name}"]`);
    if (slot) slot.innerHTML = markup;
  }
  const resolution = document.querySelector<HTMLElement>('[data-resolution]');
  if (resolution) resolution.textContent = charts.resolution;
  attachHover(root);
}

export function initDetail(): void {
  const root = document.querySelector<HTMLElement>('[data-charts]');
  if (!root) return;
  attachHover(root);
  const id = root.dataset.serverId;
  if (!id) return;
  const language = languageOf(document.documentElement.lang);
  let sysConfig: SysConfig = {};
  try { sysConfig = JSON.parse(root.dataset.sysConfig ?? '{}') as SysConfig; } catch { /* defaults */ }
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-range]')) {
    link.addEventListener('click', async (event) => {
      const hours = link.dataset.range;
      if (!hours) return;
      event.preventDefault();
      link.setAttribute('aria-busy', 'true');
      try {
        const response = await fetch(`/api/history?id=${encodeURIComponent(id)}&hours=${encodeURIComponent(hours)}`, { headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error(`History request failed: ${response.status}`);
        const historyData = await response.json() as HistoryResponse;
        applyCharts(renderHistoryCharts(historyData, sysConfig, language), root);
        for (const candidate of document.querySelectorAll<HTMLAnchorElement>('[data-range]')) {
          if (candidate === link) candidate.setAttribute('aria-current', 'true');
          else candidate.removeAttribute('aria-current');
        }
        const url = new URL(location.href);
        url.searchParams.set('hours', hours);
        window.history.replaceState(null, '', url);
      } catch {
        for (const output of root.querySelectorAll<HTMLOutputElement>('[data-readout]')) output.textContent = '—';
      } finally {
        link.removeAttribute('aria-busy');
      }
    });
  }
}

initDetail();
