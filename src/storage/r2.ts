import type { ChunkResolution } from './d1.ts';

export function historyChunkKey(serverId: string, chunkTs: number, resolution?: ChunkResolution): string {
  const server = encodeURIComponent(serverId);
  return resolution
    ? `history/v1/rollup/${resolution}/${server}/${chunkTs}.bin`
    : `history/v1/samples/${server}/${chunkTs}.bin`;
}

export async function putHistoryChunk(bucket: R2Bucket, key: string, data: Uint8Array): Promise<void> {
  await bucket.put(key, data, { httpMetadata: { contentType: 'application/octet-stream' } });
}

/** An index row whose object is no longer in the bucket. Unlike a failed request, it will not heal by retrying. */
export class MissingHistoryChunk extends Error {
  constructor(key: string) {
    super(`History chunk is missing from R2: ${key}`);
    this.name = 'MissingHistoryChunk';
  }
}

export async function getHistoryChunk(bucket: R2Bucket, key: string): Promise<Uint8Array> {
  const object = await bucket.get(key);
  if (!object) throw new MissingHistoryChunk(key);
  return new Uint8Array(await object.arrayBuffer());
}
