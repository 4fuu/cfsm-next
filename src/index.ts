import { Hub } from './hub.ts';

export { Hub };

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return Response.json({ ok: true });
    if (url.pathname === '/api/ws') {
      const id = env.HUB.idFromName('global');
      return env.HUB.get(id).fetch(request);
    }
    return new Response('cfsm-next', { headers: { 'content-type': 'text/plain' } });
  },
};

export interface Env {
  DB: D1Database;
  HISTORY: R2Bucket;
  HUB: DurableObjectNamespace<Hub>;
  ASSETS: Fetcher;
  API_SECRET: string;
}
