export type SceneKind = 'off' | 'pond' | 'ghost';

export function renderScene(kind: SceneKind): string {
  if (kind === 'off') return '';
  return `<canvas class="scene-canvas" data-scene-kind="${kind}" width="1440" height="160" aria-hidden="true"></canvas>`;
}
