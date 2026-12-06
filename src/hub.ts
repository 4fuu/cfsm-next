import { DurableObject } from 'cloudflare:workers';

export class Hub extends DurableObject {
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: 'hello', ts: Date.now(), protocol: 'hub' }));
      return new Response(null, { status: 101, webSocket: client });
    }
    return Response.json({ ok: true, mode: 'hub' });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    const frame = JSON.parse(text) as { type?: string; ts?: number };
    if (frame.type === 'ping') ws.send(JSON.stringify({ type: 'pong', ts: frame.ts ?? Date.now() }));
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try { ws.close(code, reason); } catch { /* already closed */ }
  }
}
