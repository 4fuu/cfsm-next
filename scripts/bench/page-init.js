(() => {
  const config = window.__CFSM_BENCH_CONFIG__ || {};
  const names = Array.isArray(config.serverNames) ? config.serverNames.filter((name) => typeof name === 'string' && name.length > 0) : [];
  const state = {
    firstPaintMs: null,
    firstContentfulPaintMs: null,
    largestContentfulPaintMs: null,
    cumulativeLayoutShift: 0,
    layoutShiftEntries: [],
    longTasks: [],
    longTaskEntries: [],
    firstServerName: null,
    firstServerNameMs: null,
    firstDataPaintMs: null,
  };
  window.__CFSM_BENCH_STATE__ = state;

  const observe = (type, callback) => {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) callback(entry);
      });
      observer.observe({ type, buffered: true });
      return observer;
    } catch {
      return null;
    }
  };

  observe('paint', (entry) => {
    if (entry.name === 'first-paint') state.firstPaintMs = entry.startTime;
    if (entry.name === 'first-contentful-paint') state.firstContentfulPaintMs = entry.startTime;
  });

  observe('largest-contentful-paint', (entry) => {
    state.largestContentfulPaintMs = entry.startTime;
  });

  let shiftWindowStart = 0;
  let lastShiftTime = 0;
  let shiftWindowValue = 0;
  observe('layout-shift', (entry) => {
    if (entry.hadRecentInput) return;
    state.layoutShiftEntries.push({ start_ms: entry.startTime, value: entry.value, source_count: entry.sources?.length || 0, sources: (entry.sources || []).slice(0, 3).map((source) => ({ node: source.node?.nodeName, className: typeof source.node?.className === 'string' ? source.node.className : undefined, text: source.node?.textContent?.slice(0, 60) })) });
    if (entry.startTime - lastShiftTime > 1000 || entry.startTime - shiftWindowStart > 5000) {
      shiftWindowStart = entry.startTime;
      shiftWindowValue = 0;
    }
    shiftWindowValue += entry.value;
    lastShiftTime = entry.startTime;
    state.cumulativeLayoutShift = Math.max(state.cumulativeLayoutShift, shiftWindowValue);
  });

  observe('longtask', (entry) => {
    state.longTasks.push(entry.duration);
    state.longTaskEntries.push({ start_ms: entry.startTime, duration_ms: entry.duration });
  });

  let mutationObserver = null;
  const visible = (element) => {
    if (!element || !element.isConnected) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
  };
  const inspectText = (node) => {
    if (state.firstServerNameMs !== null || node.nodeType !== Node.TEXT_NODE) return;
    const text = node.nodeValue || '';
    const match = names.find((name) => text.includes(name));
    if (!match || !visible(node.parentElement)) return;
    state.firstServerName = match;
    state.firstServerNameMs = performance.now();
    requestAnimationFrame(() => {
      state.firstDataPaintMs = performance.now();
    });
    mutationObserver?.disconnect();
  };
  const inspectNode = (node) => {
    if (state.firstServerNameMs !== null || node.nodeType !== Node.ELEMENT_NODE) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let current = walker.nextNode(); current; current = walker.nextNode()) inspectText(current);
  };
  const inspectRecord = (record) => {
    for (const node of record.addedNodes) {
      if (node.nodeType === Node.TEXT_NODE) inspectText(node);
      else inspectNode(node);
    }
    if (record.type === 'characterData') inspectText(record.target);
  };

  mutationObserver = new MutationObserver((records) => {
    for (const record of records) inspectRecord(record);
  });
  mutationObserver.observe(document, { childList: true, subtree: true, characterData: true });
  document.addEventListener('DOMContentLoaded', () => inspectNode(document.body), { once: true });
})();
