import { cp, mkdir, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const dist = new URL('dist/', root);
const source = new URL('public/', root);

await mkdir(dist, { recursive: true });
try {
  await cp(source, dist, { recursive: true });
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
const marker = new URL('.keep', dist);
await writeFile(marker, '').catch(() => {});
