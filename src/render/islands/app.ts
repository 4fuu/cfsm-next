import { initControls } from './controls.ts';
import { initLive } from './live.ts';

function loadScript(src: string): void {
  if (document.querySelector(`script[src="${src}"]`)) return;
  const script = document.createElement('script');
  script.src = src;
  script.defer = true;
  document.head.appendChild(script);
}

initControls();
initLive();

const island = document.body.dataset.island;
if (island === 'detail') loadScript('/detail.js');
if (island === 'admin') loadScript('/admin.js');

let sceneLoaded = false;
const loadScene = () => {
  if (sceneLoaded) return;
  sceneLoaded = true;
  loadScript('/scene.js');
};
const sceneMenu = document.querySelector<HTMLDetailsElement>('.scene-menu');
sceneMenu?.addEventListener('toggle', () => { if (sceneMenu.open) loadScene(); });
if (document.querySelector('[data-scene-band]')) loadScene();
