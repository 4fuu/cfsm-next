export function initControls(): void {
  if ('FontFace' in window) {
    const font = new FontFace('Geist Mono', 'url(/fonts/geist-mono-latin.woff2)', { display: 'swap' });
    void font.load().then((loaded) => document.fonts.add(loaded)).catch(() => {});
  }
  const theme = document.querySelector<HTMLButtonElement>('[data-theme-toggle]');
  theme?.addEventListener('click', () => {
    const root = document.documentElement;
    const explicit = root.dataset.theme;
    const dark = explicit ? explicit === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('cfsm-theme', dark ? 'light' : 'dark'); } catch { /* storage is optional */ }
    window.dispatchEvent(new CustomEvent('cfsm:theme'));
  });
  try {
    const saved = localStorage.getItem('cfsm-theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
  } catch { /* storage is optional */ }

  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-view-link]')) {
    link.addEventListener('click', async (event) => {
      const view = link.dataset.viewLink;
      if (view !== 'cards' && view !== 'table') return;
      event.preventDefault();
      link.setAttribute('aria-busy', 'true');
      try {
        let active = document.querySelector<HTMLElement>(`[data-node-list="${view}"]`);
        if (!active) {
          const response = await fetch(link.href, { headers: { Accept: 'text/html' } });
          if (!response.ok) throw new Error(`View request failed: ${response.status}`);
          const parsed = new DOMParser().parseFromString(await response.text(), 'text/html');
          const source = parsed.querySelector<HTMLElement>(`[data-node-list="${view}"]`);
          const anchor = document.querySelector<HTMLElement>('[data-node-list]');
          if (!source || !anchor) throw new Error('View missing from response');
          active = document.createElement('div');
          active.dataset.nodeList = view;
          active.innerHTML = source.innerHTML;
          anchor.insertAdjacentElement('afterend', active);
          window.dispatchEvent(new CustomEvent('cfsm:servers'));
        }
        for (const candidate of document.querySelectorAll<HTMLAnchorElement>('[data-view-link]')) {
          const selected = candidate.dataset.viewLink === view;
          candidate.toggleAttribute('aria-current', selected);
          if (selected) candidate.setAttribute('aria-current', 'true');
        }
        for (const list of document.querySelectorAll<HTMLElement>('[data-node-list]')) list.hidden = list.dataset.nodeList !== view;
        const url = new URL(location.href);
        if (view === 'cards') url.searchParams.delete('view');
        else url.searchParams.set('view', view);
        history.replaceState(null, '', url);
      } catch {
        location.assign(link.href);
      } finally {
        link.removeAttribute('aria-busy');
      }
    });
  }

  const form = document.querySelector<HTMLFormElement>('[data-search-form]');
  const sort = form?.querySelector('select');
  if (form && sort) sort.addEventListener('change', () => form.requestSubmit());
}
