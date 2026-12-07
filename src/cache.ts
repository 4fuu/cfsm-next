const PAGE_TTL_MS = 5_000;
const PAGE_STALE_MS = 2_000;
const INDEX_KEY = 'https://cfsm-pages.invalid/__index';
const INDEX_LIMIT = 256;
let indexWrite: Promise<void> = Promise.resolve();

function cache(): Cache {
  return (caches as unknown as { default: Cache }).default;
}

export function normalizedPageUrl(raw: string): string {
  const url = new URL(raw);
  const allowed = new URLSearchParams();
  for (const key of ['tab', 'hours']) {
    const value = url.searchParams.get(key);
    if (value !== null) allowed.set(key, value);
  }
  url.search = allowed.toString();
  return url.toString();
}

export async function matchPage(raw: string): Promise<{ response: Response; age: number } | null> {
  const key = normalizedPageUrl(raw);
  const response = await cache().match(new Request(key));
  if (!response) return null;
  const cachedAt = Number(response.headers.get('x-cfsm-cached-at') ?? 0);
  const age = cachedAt > 0 ? Date.now() - cachedAt : PAGE_TTL_MS + 1;
  if (age > PAGE_TTL_MS) {
    await cache().delete(new Request(key));
    return null;
  }
  return { response, age };
}

export async function cachePage(raw: string, response: Response): Promise<void> {
  const key = normalizedPageUrl(raw);
  const stored = response.clone();
  stored.headers.set('x-cfsm-cached-at', String(Date.now()));
  await cache().put(new Request(key), stored);
  indexWrite = indexWrite.catch(() => {}).then(async () => {
    const indexResponse = await cache().match(INDEX_KEY);
    const index = indexResponse ? await indexResponse.json<unknown[]>().catch(() => []) : [];
    const keys = [...new Set([...index, key])].slice(-INDEX_LIMIT);
    await cache().put(INDEX_KEY, Response.json(keys, { headers: { 'cache-control': 'public, max-age=3600' } }));
  });
  await indexWrite;
}

export async function purgePageCache(): Promise<void> {
  await indexWrite.catch(() => {});
  const indexResponse = await cache().match(INDEX_KEY);
  if (!indexResponse) return;
  const keys = await indexResponse.json<string[]>().catch(() => []);
  await Promise.all(keys.filter(key => typeof key === 'string').map(key => cache().delete(new Request(key))));
  await cache().delete(INDEX_KEY);
}

export function isFreshPage(age: number): boolean {
  return age <= PAGE_STALE_MS;
}
