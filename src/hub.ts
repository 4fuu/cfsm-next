import { DurableObject } from 'cloudflare:workers';
import { IngestError, describeAgentConfig, mergeSampleMetrics, normalizeMetrics, parseReport, sampleHasProbes, toWireSamples, updateResponse } from './ingest.ts';
import type { ParsedReport, SettingsValues } from './ingest.ts';
import { listServers, serverFromRow } from './history.ts';
import type { StoredServer } from './history.ts';
import { DEFAULT_SETTINGS, loadSettings } from './settings.ts';
import { createHistoryWriter, ensureHistorySchema } from './storage/api.ts';
import type { HistoryWriter } from './storage/api.ts';
import { withD1Counters } from './counters.ts';
import type { D1Counters } from './counters.ts';
import { PROBE_KEYS } from './shared/types.ts';
import type { ClientFrame, HubFrame, LatestReportUpdate, LatencyPoint, LiveMetrics, LiveServer, ProbeKey } from './shared/types.ts';
import type { Env } from './index.ts';

interface LiveState {
  server: StoredServer;
  metrics: LiveMetrics;
  agentVersion: string;
  lastUpdated: number;
  lastSeenTs: number;
  latencyWindow: LatencyPoint[];
  lossWindow: LatencyPoint[];
  /** The samples of the last report, for `/api/servers` replay. */
  lastReport: { reportTs: number; samples: Array<{ ts: number; data: Record<string, unknown> }> } | null;
}

interface AgentAttachment {
  kind: 'agent';
  authenticated: boolean;
  serverId?: string;
  schema?: number;
  md5?: string;
  agentVersion?: string;
}

interface BrowserAttachment {
  kind: 'browser';
  scope: string;
  ids?: string[];
  lastTickTs?: number;
}

type Attachment = AgentAttachment | BrowserAttachment;

const ALARM_MS = 300_000;
const SERVER_METADATA_FLUSH_MS = 3_600_000;

function emptyState(server: StoredServer): LiveState {
  return { server, metrics: normalizeMetrics({}), agentVersion: '', lastUpdated: 0, lastSeenTs: server.last_seen_ts, latencyWindow: [], lossWindow: [], lastReport: null };
}

function latencyPoint(ts: number, metrics: LiveMetrics): LatencyPoint {
  const point: LatencyPoint = { ts };
  for (const key of PROBE_KEYS) point[key] = metrics.ping[key];
  return point;
}

function lossPoint(ts: number, metrics: LiveMetrics): LatencyPoint {
  const point: LatencyPoint = { ts };
  for (const key of PROBE_KEYS) point[key] = metrics.loss[key];
  return point;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class Hub extends DurableObject<Env> {
  private states = new Map<string, LiveState>();
  private agentConnections = new Map<WebSocket, AgentAttachment>();
  private settings: SettingsValues = { ...DEFAULT_SETTINGS };
  private loaded = false;
  private loading: Promise<void> | null = null;
  private writer: HistoryWriter;
  private countedDb: D1Database;
  private d1Counters: D1Counters;
  private durableObjectRequests = 0;
  private pendingServerTimes = new Map<string, { lastSampleTs: number; lastSeenTs: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const counted = withD1Counters(env.DB);
    this.countedDb = counted.db;
    this.d1Counters = counted.counters;
    this.writer = createHistoryWriter({ DB: this.countedDb });
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS hub_servers (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }

  private meta(key: string): string | null {
    const row = this.ctx.storage.sql.exec('SELECT value FROM hub_meta WHERE key = ?', key).toArray()[0] as { value?: unknown } | undefined;
    return row?.value === undefined ? null : String(row.value);
  }

  private setMeta(key: string, value: string): void {
    this.ctx.storage.sql.exec('INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  private storeServers(servers: StoredServer[]): void {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec('DELETE FROM hub_servers');
      for (const server of servers) this.ctx.storage.sql.exec('INSERT INTO hub_servers (id, data) VALUES (?, ?)', server.id, JSON.stringify(server));
    });
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (this.loading) return this.loading;
    this.loading = this.load();
    try {
      await this.loading;
      this.loaded = true;
    } finally {
      this.loading = null;
    }
  }

  private async load(): Promise<void> {
    await ensureHistorySchema(this.countedDb);
    try { await this.writer.restore(); } catch (error) { console.warn('[hub] history restore failed', error instanceof Error ? error.message : String(error)); }
    const rows = this.ctx.storage.sql.exec('SELECT data FROM hub_servers').toArray() as Array<{ data: string }>;
    if (rows.length > 0) {
      for (const row of rows) {
        const server = serverFromRow(JSON.parse(row.data) as Record<string, unknown>);
        this.states.set(server.id, emptyState(server));
      }
    } else {
      const servers = await listServers(this.countedDb);
      this.storeServers(servers);
      for (const server of servers) this.states.set(server.id, emptyState(server));
    }
    for (const state of this.states.values()) {
      let latest = this.writer.latest(state.server.id);
      if (!latest) {
        try { latest = await this.writer.latestStored(state.server.id); } catch (error) { console.warn('[hub] stored sample lookup failed', error instanceof Error ? error.message : String(error)); }
      }
      if (!latest) continue;
      state.metrics = normalizeMetrics(latest.metrics);
      if (latest.agentVersion) state.agentVersion = latest.agentVersion;
      state.lastUpdated = latest.ts;
      state.lastSeenTs = Math.max(state.lastSeenTs, latest.ts);
      state.latencyWindow = [latencyPoint(latest.ts, state.metrics)];
      state.lossWindow = [lossPoint(latest.ts, state.metrics)];
    }
    const storedSettings = this.meta('settings');
    if (storedSettings) {
      try { this.settings = JSON.parse(storedSettings) as SettingsValues; } catch { this.settings = { ...DEFAULT_SETTINGS }; }
    } else {
      this.settings = await loadSettings(this.countedDb);
      this.setMeta('settings', JSON.stringify(this.settings));
    }
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  private async reload(): Promise<void> {
    const servers = await listServers(this.countedDb);
    const previous = this.states;
    const next = new Map<string, LiveState>();
    for (const server of servers) {
      const state = previous.get(server.id) ?? emptyState(server);
      state.server = server;
      next.set(server.id, state);
    }
    // A server deleted in the admin console must stop being written: the
    // history writer would otherwise keep its open samples and checkpoints.
    for (const id of previous.keys()) if (!next.has(id)) this.writer.forget(id);
    this.storeServers(servers);
    this.states = next;
    this.settings = await loadSettings(this.countedDb);
    this.setMeta('settings', JSON.stringify(this.settings));
    this.loaded = true;
    await this.pushAgentConfigs();
  }

  private liveServer(state: LiveState): LiveServer {
    const threshold = Math.max(5 * 60_000, 3 * state.server.report_interval * 1000);
    const { ping, loss, ...metrics } = state.metrics;
    const flat = {} as Pick<LiveServer, `ping_${ProbeKey}` | `loss_${ProbeKey}`>;
    for (const key of PROBE_KEYS) {
      flat[`ping_${key}`] = ping[key];
      flat[`loss_${key}`] = loss[key];
    }
    return {
      ...state.server,
      ...metrics,
      ...flat,
      ping: state.latencyWindow,
      loss: state.lossWindow,
      agent_version: state.agentVersion,
      last_updated: state.lastUpdated,
      timestamp: state.server.timestamp,
      last_seen_ts: state.lastSeenTs,
      is_online: state.lastSeenTs > 0 && Date.now() - state.lastSeenTs <= threshold,
    };
  }

  /** The last report of each server that has one, as the public API has always returned it. */
  private latestReportUpdates(): LatestReportUpdate[] {
    const now = Date.now();
    const updates: LatestReportUpdate[] = [];
    for (const state of this.states.values()) {
      if (!state.lastReport) continue;
      updates.push({ serverId: state.server.id, reportTs: state.lastReport.reportTs, reportAgeMs: Math.max(0, now - state.lastReport.reportTs), samples: state.lastReport.samples });
    }
    return updates;
  }

  private liveServers(ids?: string[]): LiveServer[] {
    const allowed = ids ? new Set(ids) : null;
    return Array.from(this.states.values())
      .filter(state => !allowed || allowed.has(state.server.id))
      .sort((left, right) => left.server.sort_order - right.server.sort_order || left.server.id.localeCompare(right.server.id))
      .map(state => this.liveServer(state));
  }

  private send(ws: WebSocket, frame: HubFrame | Record<string, unknown>): void {
    try { ws.send(JSON.stringify(frame)); } catch { /* socket closed */ }
  }

  private broadcastChanged(ids: string[]): void {
    if (ids.length === 0) return;
    const changed = new Set(ids);
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (!attachment || attachment.kind !== 'browser') continue;
      const selected = attachment.ids ? attachment.ids.filter(id => changed.has(id)) : ids;
      if (selected.length === 0) continue;
      this.send(ws, { type: 'tick', ts: Date.now(), servers: this.liveServers(selected) });
      ws.serializeAttachment({ ...attachment, lastTickTs: Date.now() } satisfies BrowserAttachment);
    }
  }

  private async ingest(report: ParsedReport): Promise<{ state: LiveState; correction: boolean }> {
    await this.ensureLoaded();
    const state = this.states.get(report.id);
    if (!state) throw new IngestError(404, 'server_not_found', 'Server not found');
    if (report.correctionAck) {
      const updates: string[] = [];
      if (report.rxCorrection !== undefined) {
        if (state.server.rx_correction !== report.rxCorrection) throw new IngestError(400, 'invalid_correction', 'Traffic correction mismatch');
        updates.push('rx_correction = NULL');
      }
      if (report.txCorrection !== undefined) {
        if (state.server.tx_correction !== report.txCorrection) throw new IngestError(400, 'invalid_correction', 'Traffic correction mismatch');
        updates.push('tx_correction = NULL');
      }
      if (updates.length > 0) {
        await this.countedDb.prepare(`UPDATE servers SET ${updates.join(', ')} WHERE id = ?`).bind(report.id).run();
        if (report.rxCorrection !== undefined) state.server.rx_correction = null;
        if (report.txCorrection !== undefined) state.server.tx_correction = null;
      }
      this.broadcastChanged([report.id]);
      return { state, correction: true };
    }

    this.writer.append(report.id, toWireSamples(report.samples));
    const now = Date.now();
    const latest = report.samples.at(-1);
    if (latest) {
      state.metrics = mergeSampleMetrics(state.metrics, latest);
      state.lastUpdated = latest.ts;
      state.lastSeenTs = now;
      if (report.agentVersion) state.agentVersion = report.agentVersion;
      // Only a sample that carries probes adds a point; a fast frame has none
      // and would otherwise blank the window.
      for (const sample of report.samples) {
        if (!sampleHasProbes(sample)) continue;
        const point = latencyPoint(sample.ts, sample.metrics);
        const loss = lossPoint(sample.ts, sample.metrics);
        if (state.latencyWindow.at(-1)?.ts === point.ts) state.latencyWindow[state.latencyWindow.length - 1] = point;
        else state.latencyWindow.push(point);
        if (state.lossWindow.at(-1)?.ts === loss.ts) state.lossWindow[state.lossWindow.length - 1] = loss;
        else state.lossWindow.push(loss);
      }
      if (state.latencyWindow.length > 120) state.latencyWindow.splice(0, state.latencyWindow.length - 120);
      if (state.lossWindow.length > 120) state.lossWindow.splice(0, state.lossWindow.length - 120);
      state.lastReport = {
        reportTs: now,
        samples: toWireSamples(report.samples.slice(-300)).map((sample) => ({ ts: sample.ts, data: sample.metrics as Record<string, unknown> })),
      };
      this.pendingServerTimes.set(report.id, { lastSampleTs: latest.ts, lastSeenTs: now });
      this.broadcastChanged([report.id]);
    }
    return { state, correction: false };
  }

  private async flushServerMetadata(now: number): Promise<void> {
    const lastFlush = Number(this.meta('last_server_metadata_flush') ?? 0);
    if (now - lastFlush < SERVER_METADATA_FLUSH_MS) return;
    const statements: D1PreparedStatement[] = [];
    for (const [id, times] of this.pendingServerTimes) {
      statements.push(this.countedDb.prepare('UPDATE servers SET last_sample_ts = ?, last_seen_ts = ? WHERE id = ?').bind(times.lastSampleTs, times.lastSeenTs, id));
    }
    if (statements.length === 0) return;
    await this.countedDb.batch(statements);
    this.pendingServerTimes.clear();
    this.setMeta('last_server_metadata_flush', String(now));
  }

  override async alarm(): Promise<void> {
    try {
      await this.ensureLoaded();
      const now = Date.now();
      await this.writer.tick(now);
      await this.flushServerMetadata(now);
    } catch (error) {
      console.warn('[hub] alarm maintenance failed', error instanceof Error ? error.message : String(error));
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    }
  }

  private async pushAgentConfigs(): Promise<void> {
    for (const [ws, attachment] of this.agentConnections) {
      if (!attachment.authenticated || !attachment.serverId || !attachment.schema) continue;
      const state = this.states.get(attachment.serverId);
      if (!state) continue;
      const descriptor = await describeAgentConfig(state.server, this.settings, attachment.schema);
      if (attachment.md5 === descriptor.md5 && !descriptor.hasCorrection) continue;
      this.send(ws, { type: 'config', ts: Date.now(), config_schema: descriptor.schemaVersion, config_md5: descriptor.md5, body: descriptor.body, config_body: descriptor.body });
    }
  }

  override async fetch(request: Request): Promise<Response> {
    this.durableObjectRequests += 1;
    const url = new URL(request.url);
    if (url.pathname === '/state') {
      await this.ensureLoaded();
      return Response.json({ servers: this.liveServers(), latestReportUpdates: this.latestReportUpdates() }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/page') {
      await this.ensureLoaded();
      return Response.json({ servers: this.liveServers(), settings: this.settings }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/open') {
      await this.ensureLoaded();
      const id = url.searchParams.get('id') ?? '';
      const from = Number(url.searchParams.get('from'));
      const to = Number(url.searchParams.get('to'));
      if (!id || !Number.isFinite(from) || !Number.isFinite(to)) return Response.json({ error: 'Invalid range', code: 400 }, { status: 400 });
      return Response.json({ points: this.writer.openPoints(id, from, to) }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/stats') {
      await this.ensureLoaded();
      return Response.json({
        d1: { statements: this.d1Counters.statements, rows_read: this.d1Counters.rowsRead, rows_written: this.d1Counters.rowsWritten },
        durableObjects: { requests: this.durableObjectRequests },
      });
    }
    if (url.pathname === '/reload' && request.method === 'POST') {
      await this.reload();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/update' && request.method === 'POST') {
      try {
        await this.ensureLoaded();
        const body = await request.json().catch(() => null);
        const report = parseReport(body, this.env.API_SECRET);
        const { state } = await this.ingest(report);
        return updateResponse(request, state.server, this.settings);
      } catch (error) {
        if (error instanceof IngestError) return Response.json({ error: error.message, code: error.status }, { status: error.status });
        console.warn('[ingest] report failed', error instanceof Error ? error.message : String(error));
        return Response.json({ error: 'Ingest failed', code: 500 }, { status: 500 });
      }
    }
    if (url.pathname === '/update' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      await this.ensureLoaded();
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      const schemaHeader = url.searchParams.get('config_schema') ?? request.headers.get('X-Agent-Config-Schema');
      const schema = schemaHeader === null ? undefined : Number(schemaHeader);
      const attachment: AgentAttachment = {
        kind: 'agent',
        authenticated: false,
        ...(schema !== undefined && Number.isInteger(schema) ? { schema } : {}),
        md5: url.searchParams.get('config_md5') ?? request.headers.get('X-Agent-Config-Md5') ?? undefined,
      };
      server.accept();
      this.agentConnections.set(server, attachment);
      server.addEventListener('message', event => {
        this.durableObjectRequests += 1;
        const current = this.agentConnections.get(server);
        const data = event.data;
        if (current && (typeof data === 'string' || data instanceof ArrayBuffer)) void this.agentMessage(server, current, data);
      });
      server.addEventListener('close', () => this.agentConnections.delete(server));
      server.addEventListener('error', () => this.agentConnections.delete(server));
      this.send(server, { type: 'hello', ts: Date.now(), protocol: 'update' });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/api/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      await this.ensureLoaded();
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ kind: 'browser', scope: 'all' } satisfies BrowserAttachment);
      this.send(server, { type: 'hello', ts: Date.now(), protocol: 'hub' });
      return new Response(null, { status: 101, webSocket: client });
    }
    return Response.json({ ok: true, mode: 'hub' });
  }

  private async agentMessage(ws: WebSocket, attachment: AgentAttachment, message: string | ArrayBuffer): Promise<void> {
    let frame: unknown;
    try { frame = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)); } catch {
      this.send(ws, { type: 'error', code: 400, error: 'Invalid JSON' });
      ws.close(1008, 'Invalid JSON');
      return;
    }
    if (!isObject(frame)) {
      this.send(ws, { type: 'error', code: 400, error: 'Invalid report' });
      ws.close(1008, 'Invalid report');
      return;
    }
    let data: Record<string, unknown> = frame;
    if (frame.type === 'update' && isObject(frame.payload)) data = { ...frame.payload, id: frame.id ?? frame.payload.id, secret: frame.secret ?? frame.payload.secret };
    if (attachment.authenticated && attachment.serverId && data.id !== undefined && String(data.id) !== attachment.serverId) {
      this.send(ws, { type: 'error', code: 403, error: 'Server id changed' });
      ws.close(1008, 'Server id changed');
      return;
    }
    if (attachment.authenticated) {
      if (data.id === undefined) data.id = attachment.serverId;
      if (data.secret === undefined) data.secret = this.env.API_SECRET;
    }
    try {
      const report = parseReport(data, this.env.API_SECRET);
      const { state, correction } = await this.ingest(report);
      const schema = Number(data.config_schema ?? data.configSchema ?? data.schema_version ?? attachment.schema);
      const md5 = String(data.config_md5 ?? data.configMd5 ?? attachment.md5 ?? '');
      const nextAttachment: AgentAttachment = { ...attachment, authenticated: true, serverId: report.id, agentVersion: report.agentVersion || attachment.agentVersion, ...(Number.isInteger(schema) ? { schema } : {}), md5 };
      this.agentConnections.set(ws, nextAttachment);
      if (correction) {
        this.send(ws, { type: 'ack', ts: Date.now(), correction: true });
        return;
      }
      if (Number.isInteger(schema) && schema >= 3 && schema <= 7) {
        const descriptor = await describeAgentConfig(state.server, this.settings, schema);
        const hasConfig = md5 !== descriptor.md5 || descriptor.hasCorrection;
        // The hints an installed agent follows: it sends its full report (the
        // probes and machine facts) on the D1-write cadence, and fast frames
        // only while a browser is watching. As the previous Worker did.
        const reportIntervalMs = Math.max(60_000, state.server.report_interval * 1000);
        const watching = this.ctx.getWebSockets().length > 0;
        this.send(ws, {
          type: 'ack', ts: Date.now(), persisted: true, nextD1WriteAfterMs: reportIntervalMs,
          nextWssReportAfterMs: watching ? Math.max(1_000, state.server.wss_report_interval * 1000) : reportIntervalMs,
          config_schema: schema, config_md5: descriptor.md5, has_config: hasConfig,
          ua: String(this.settings.ua || 'cfsm'),
          ...(hasConfig ? { body: descriptor.body, config_body: descriptor.body, payload: { ...descriptor.payload, config_md5: descriptor.md5 } } : {}),
        });
      } else {
        this.send(ws, { type: 'ack', ts: Date.now(), persisted: false, nextD1WriteAfterMs: ALARM_MS, nextWssReportAfterMs: state.server.wss_report_interval * 1000 });
      }
    } catch (error) {
      const status = error instanceof IngestError ? error.status : 500;
      this.send(ws, { type: 'error', code: status, error: error instanceof Error ? error.message : 'Ingest failed' });
      ws.close(status === 401 ? 1008 : 1011, status === 404 ? 'Server not found' : 'Report rejected');
    }
  }

  private browserMessage(ws: WebSocket, attachment: BrowserAttachment, message: string | ArrayBuffer): void {
    let frame: ClientFrame;
    try { frame = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)) as ClientFrame; } catch {
      this.send(ws, { type: 'error', code: 400, error: 'Invalid JSON' });
      return;
    }
    if (frame.type === 'ping') {
      this.send(ws, { type: 'pong', ts: frame.ts });
      return;
    }
    if (frame.type === 'subscribe') {
      const ids = 'ids' in frame && Array.isArray(frame.ids) ? frame.ids.filter((id): id is string => typeof id === 'string').slice(0, 500) : undefined;
      const scope = ids ? 'ids' : 'all';
      const next: BrowserAttachment = { ...attachment, scope, ...(ids ? { ids } : {}) };
      ws.serializeAttachment(next);
      const servers = this.liveServers(ids);
      this.send(ws, { type: 'subscribed', scope, ...(ids ? { ids } : {}), count: servers.length });
      this.send(ws, { type: 'snapshot', ts: Date.now(), servers });
    }
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.durableObjectRequests += 1;
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment?.kind === 'browser') this.browserMessage(ws, attachment, message);
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    this.agentConnections.delete(ws);
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.agentConnections.delete(ws);
    try { ws.close(1011, 'WebSocket error'); } catch { /* already closed */ }
  }
}
