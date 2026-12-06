import type { LiveServer } from '../shared/types.ts';
import { escapeAttribute, escapeHtml } from './html.ts';
import { LAND_BITS, LAND_H, LAND_W } from './land.ts';

interface Marker {
  code: string;
  label: string;
  lat: number;
  lon: number;
  count: number;
  online: number;
}

const REGION_POINTS: Record<string, { lat: number; lon: number; label: string }> = {
  US: { lat: 37, lon: -118, label: 'US' },
  CA: { lat: 52, lon: -105, label: 'CA' },
  BR: { lat: -12, lon: -50, label: 'BR' },
  GB: { lat: 54, lon: -3, label: 'GB' },
  DE: { lat: 51, lon: 10, label: 'DE' },
  FR: { lat: 47, lon: 2, label: 'FR' },
  NL: { lat: 52, lon: 5, label: 'NL' },
  RU: { lat: 58, lon: 70, label: 'RU' },
  IN: { lat: 22, lon: 79, label: 'IN' },
  SG: { lat: 1.3, lon: 103.8, label: 'SG' },
  HK: { lat: 22.3, lon: 114.2, label: 'HK' },
  CN: { lat: 34, lon: 112, label: 'CN' },
  JP: { lat: 37, lon: 138, label: 'JP' },
  KR: { lat: 36, lon: 128, label: 'KR' },
  AU: { lat: -25, lon: 134, label: 'AU' },
  NZ: { lat: -41, lon: 174, label: 'NZ' },
};

let land: Uint8Array | null = null;

function isLand(lat: number, lon: number): boolean {
  land ??= Uint8Array.from(atob(LAND_BITS), (character) => character.charCodeAt(0));
  const column = Math.floor(((((lon + 180) % 360) + 360) % 360) * (LAND_W / 360));
  const row = Math.max(0, Math.min(LAND_H - 1, Math.floor((90 - lat) * (LAND_H / 180))));
  const bit = row * LAND_W + column;
  return ((land[bit >> 3]! >> (7 - (bit & 7))) & 1) === 1;
}

function landPath(size: number): string {
  const radius = size / 2 - 14;
  const center = size / 2;
  const spacing = 5;
  const radians = Math.PI / 180;
  const viewLat = 20 * radians;
  const parts: string[] = [];
  let row = 0;
  for (let lat = -78; lat <= 78; lat += spacing, row++) {
    const count = Math.max(1, Math.round((360 * Math.cos(lat * radians)) / spacing));
    for (let index = 0; index < count; index++) {
      const lon = -180 + ((index + (row % 2) * 0.5) * 360) / count;
      if (!isLand(lat, lon)) continue;
      const longitude = lon * radians;
      const latitude = lat * radians;
      const x3 = Math.cos(latitude) * Math.sin(longitude);
      const y3 = Math.sin(latitude);
      const z3 = Math.cos(latitude) * Math.cos(longitude);
      const y = y3 * Math.cos(viewLat) - z3 * Math.sin(viewLat);
      const z = y3 * Math.sin(viewLat) + z3 * Math.cos(viewLat);
      if (z < -0.08) continue;
      const perspective = 1 + z * 0.06;
      parts.push(`M${(center + x3 * radius * perspective).toFixed(1)} ${(center - y * radius * perspective).toFixed(1)}h.01`);
    }
  }
  return parts.join('');
}

function project(lat: number, lon: number, size: number): { x: number; y: number; visible: boolean } {
  const radius = size / 2 - 14;
  const center = size / 2;
  const radians = Math.PI / 180;
  const longitude = lon * radians;
  const latitude = lat * radians;
  const viewLat = 20 * radians;
  const x3 = Math.cos(latitude) * Math.sin(longitude);
  const y3 = Math.sin(latitude);
  const z3 = Math.cos(latitude) * Math.cos(longitude);
  const y = y3 * Math.cos(viewLat) - z3 * Math.sin(viewLat);
  const z = y3 * Math.sin(viewLat) + z3 * Math.cos(viewLat);
  return { x: center + x3 * radius, y: center - y * radius, visible: z >= 0 };
}

function markersOf(servers: LiveServer[]): Marker[] {
  const markers: Marker[] = [];
  for (const server of servers) {
    const point = REGION_POINTS[server.region.toUpperCase()];
    if (!point) continue;
    const existing = markers.find((marker) => marker.code === server.region.toUpperCase());
    if (existing) {
      existing.count++;
      if (server.is_online) existing.online++;
    } else {
      markers.push({ code: server.region.toUpperCase(), ...point, count: 1, online: server.is_online ? 1 : 0 });
    }
  }
  return markers.sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

export function renderGlobe(servers: LiveServer[], size = 280): string {
  const markers = markersOf(servers);
  const center = size / 2;
  const radius = size / 2 - 14;
  const markerShapes = markers.map((marker) => {
    const point = project(marker.lat, marker.lon, size);
    if (!point.visible) return '';
    const tone = marker.online === marker.count ? 'online' : marker.online === 0 ? 'offline' : 'warn';
    return `<g class="globe-marker ${tone}"><title>${escapeHtml(`${marker.label}: ${marker.online}/${marker.count} online`)}</title><circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="7" class="marker-ring"/><circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3" class="marker-dot"/><text x="${(point.x + 10).toFixed(1)}" y="${(point.y + 4).toFixed(1)}" class="marker-label">${escapeHtml(marker.label)}</text></g>`;
  }).join('');
  const description = markers.length
    ? markers.map((marker) => `${marker.label} ${marker.online}/${marker.count}`).join(', ')
    : 'No regions';
  return `<svg class="globe" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${escapeAttribute(`Fleet globe. ${description}`)}"><title>${escapeHtml('Fleet distribution')}</title><defs><clipPath id="globe-clip"><circle cx="${center}" cy="${center}" r="${radius}"/></clipPath></defs><circle class="globe-disc" cx="${center}" cy="${center}" r="${radius}"/><g clip-path="url(#globe-clip)"><path class="globe-land" d="${landPath(size)}"/></g>${markerShapes}</svg>`;
}
