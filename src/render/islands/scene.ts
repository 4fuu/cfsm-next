import { languageOf, t } from '../../shared/i18n.ts';
import { escapeHtml } from '../html.ts';
import type { SceneKind } from '../scenes.ts';

interface SceneInstance {
  destroy: () => void;
  measure?: () => void;
}

interface SceneModule {
  mount: (canvas: HTMLCanvasElement, options: Record<string, unknown>) => SceneInstance;
}

let currentKind: SceneKind = 'off';
let active: SceneInstance | null = null;
let paused = false;

function sceneLabel(kind: SceneKind): string {
  const language = languageOf(document.documentElement.lang);
  return t(language, kind === 'pond' ? 'scenePond' : 'sceneGhost');
}

function canvasOf(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('[data-scene-band] canvas');
}

async function mountCurrent(): Promise<void> {
  const canvas = canvasOf();
  if (!canvas || currentKind === 'off' || paused) return;
  active?.destroy();
  active = null;
  const kind = currentKind;
  const url = kind === 'pond' ? '/pond.js' : '/ghost.js';
  const module = await import(url) as SceneModule;
  if (currentKind !== kind || !canvas.isConnected || paused) return;
  const dark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  const maxDpr = () => matchMedia('(pointer: coarse)').matches || innerWidth < 640 ? 1 : 2;
  const options = kind === 'pond'
    ? { species: ['koi'], theme: dark ? 'dark' : 'light', feed: false, fps: 30, maxDpr, autoMeasure: false }
    : { theme: dark ? 'dark' : 'light', leftTree: false, fps: 30, maxDpr };
  active = module.mount(canvas, options);
  active.measure?.();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) requestAnimationFrame(() => active?.destroy());
}

async function apply(kind: SceneKind): Promise<void> {
  currentKind = kind;
  paused = false;
  active?.destroy();
  active = null;
  document.querySelector('[data-scene-toolbar]')?.remove();
  document.querySelector('[data-scene-band]')?.remove();
  if (kind === 'off') return;
  const language = languageOf(document.documentElement.lang);
  const toolbar = document.createElement('div');
  toolbar.className = 'scene-toolbar shell';
  toolbar.dataset.sceneToolbar = 'true';
  toolbar.innerHTML = `<span>${escapeHtml(`${t(language, 'scene')} · ${sceneLabel(kind)}`)}</span><button type="button" class="quiet" data-scene-pause="true">${escapeHtml(t(language, 'pause'))}</button>`;
  const band = document.createElement('div');
  band.className = 'scene-band';
  band.dataset.sceneBand = 'true';
  const canvas = document.createElement('canvas');
  canvas.className = 'scene-canvas';
  canvas.dataset.sceneKind = kind;
  canvas.width = 1440;
  canvas.height = 160;
  canvas.setAttribute('aria-hidden', 'true');
  band.appendChild(canvas);
  const header = document.querySelector('.header');
  header?.insertAdjacentElement('afterend', toolbar);
  toolbar.insertAdjacentElement('afterend', band);
  await mountCurrent();
}

export function initScenes(): void {
  const existing = document.querySelector<HTMLCanvasElement>('[data-scene-band] canvas')?.dataset.sceneKind;
  if (existing === 'pond' || existing === 'ghost') {
    currentKind = existing;
    paused = document.querySelector('[data-scene-band]')?.classList.contains('is-paused') ?? false;
    if (!paused) void mountCurrent();
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-scene-choice]')) {
    button.addEventListener('click', () => {
      const kind = button.dataset.sceneChoice;
      if (kind === 'off' || kind === 'pond' || kind === 'ghost') void apply(kind);
      button.closest('details')?.removeAttribute('open');
    });
  }
  document.addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-scene-pause]');
    if (!button) return;
    paused = !paused;
    const language = languageOf(document.documentElement.lang);
    button.textContent = t(language, paused ? 'resume' : 'pause');
    document.querySelector('[data-scene-band]')?.classList.toggle('is-paused', paused);
    if (paused) {
      active?.destroy();
      active = null;
    } else {
      void mountCurrent();
    }
  });
  window.addEventListener('cfsm:theme', () => { if (currentKind !== 'off') void mountCurrent(); });
  window.addEventListener('resize', () => active?.measure?.());
}

initScenes();
