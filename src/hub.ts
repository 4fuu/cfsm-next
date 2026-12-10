import { DurableObject } from 'cloudflare:workers';
import { IngestError, describeAgentConfig, mergeSampleMetrics, normalizeMetrics, parseReport, sampleHasProbes, toWireSamples, updateResponse } from './ingest.ts';
import type { ParsedReport, SettingsValues } from './ingest.ts';
import { listServers, serverFromRow } from './history.ts';
import type { StoredServer } from './history.ts';
import { DEFAULT_SETTINGS, invalidateSettingsCache, loadSettings } from './settings.ts';
import { createHistoryWriter, ensureHistorySchema, ensureHistorySchemaOnce } from './storage/api.ts';
import type { HistoryWriter } from './storage/api.ts';
import { withD1Counters } from './counters.ts';
import type { D1Counters } from './counters.ts';
import { HUB_VIEWER_HEADER, PROBE_KEYS } from './shared/types.ts';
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
  latencyMs: number;
}

type WatchTier = 'active' | 'hidden' | 'none';

interface AgentAttachment {
  kind: 'agent';
  authenticated: boolean;
  serverId?: string;
  schema?: number;
  md5?: string;
  agentVersion?: string;
  watched?: boolean;
  watchTier?: WatchTier;
}

interface BrowserAttachment {
  kind: 'browser';
  scope: string;
  ids?: string[];
  active: boolean;
  /** Set by the Worker before the upgrade; only such a viewer may see a hidden server. */
  authorized?: boolean;
}

type Attachment = AgentAttachment | BrowserAttachment;

const ALARM_MS = 300_000;
const HOUR_MS = 3_600_000;
const SERVER_METADATA_FLUSH_MS = 3_600_000;
const HIDDEN_REPORT_MS = 30_000;
const IDLE_REPORT_MS = 300_000;
const PENDING_FLUSH_MS = 15_000;
const BROADCAST_BATCH_MS = 220;
/** Browsers draw the present, so a report that backfills hours sends them only its newest samples. */
const FANOUT_SAMPLES = 30;
const REPORT_PHASE_WINDOW_MS = 80;
const MAX_REPORT_LEAD_MS = 100;
const MIN_REPORT_LEAD_MS = 100;
const SERVER_SNAPSHOT_VERSION = '1';

function emptyState(server: StoredServer): LiveState {
  return { server, metrics: normalizeMetrics({}), agentVersion: '', lastUpdated: 0, lastSeenTs: server.last_seen_ts, latencyWindow: [], lossWindow: [], lastReport: null, latencyMs: 0 };
}

function onlineThreshold(server: StoredServer): number {
  return Math.max(6 * 60_000, 3 * server.report_interval * 1000);
}

function watchReportInterval(server: StoredServer, tier: WatchTier): number {
  if (tier === 'active') return Math.max(1_000, server.wss_report_interval * 1000);
  return tier === 'hidden' ? HIDDEN_REPORT_MS : IDLE_REPORT_MS;
}

function serverPhase(serverId: string, span: number): number {
  let hash = 2166136261;
  for (let i = 0; i < serverId.length; i += 1) {
    hash ^= serverId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % span;
}

function nextWatchReportAt(server: StoredServer, tier: WatchTier, now: number, latencyMs: number): number {
  const interval = watchReportInterval(server, tier);
  const lead = Math.min(MAX_REPORT_LEAD_MS, Math.max(0, Math.round(latencyMs / 2)));
  const phase = serverPhase(server.id, REPORT_PHASE_WINDOW_MS);
  const slot = Math.ceil((now + MIN_REPORT_LEAD_MS) / interval) * interval;
  return slot + MAX_REPORT_LEAD_MS + phase - lead;
}

function stateOnline(state: LiveState): boolean {
  return state.lastSeenTs > 0 && Date.now() - state.lastSeenTs <= onlineThreshold(state.server);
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
  private settings: SettingsValues = { ...DEFAULT_SETTINGS };
  private loaded = false;
  private loading: Promise<void> | null = null;
  private writer: HistoryWriter;
  private countedDb: D1Database;
  private d1Counters: D1Counters;
  private durableObjectRequests = 0;
  private pendingServerTimes = new Map<string, { lastSampleTs: number; lastSeenTs: number }>();
  private presenceNotified = new Set<string>();
  private lastImmediateReport = new Map<string, number>();
  private pendingUpdates = new Map<string, Array<{ ts: number; data: Record<string, unknown> }>>();
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null;
  private alarmAt: number | null = null;
  private alarming = false;
  private lastMetadataFlushAt = 0;
  private retentionRequested = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const counted = withD1Counters(env.DB);
    this.countedDb = counted.db;
    this.d1Counters = counted.counters;
    const storage = this.ctx.storage;
    this.writer = createHistoryWriter({
      DB: this.countedDb,
      HISTORY_BUCKET: this.env.HISTORY_BUCKET,
      OPEN: {
        rows: (sql, ...params) => storage.sql.exec(sql, ...params).toArray() as Record<string, unknown>[],
        transaction: (closure) => storage.transactionSync(closure),
      },
    });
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
    try { await this.writer.restore(); } catch (error) { console.warn('[hub] history restore failed', error instanceof Error ? error.message : String(error)); }
    const rows = this.ctx.storage.sql.exec('SELECT data FROM hub_servers').toArray() as Array<{ data: string }>;
    if (rows.length > 0 && this.meta('server_snapshot_version') === SERVER_SNAPSHOT_VERSION) {
      for (const row of rows) {
        const server = serverFromRow(JSON.parse(row.data) as Record<string, unknown>);
        this.states.set(server.id, emptyState(server));
      }
    } else {
      const servers = await listServers(this.countedDb);
      this.storeServers(servers);
      this.setMeta('server_snapshot_version', SERVER_SNAPSHOT_VERSION);
      for (const server of servers) this.states.set(server.id, emptyState(server));
    }
    for (const state of this.states.values()) {
      let latest = this.writer.latest(state.server.id);
      if (!latest) {
        // Only a server that has not reported since this Hub's storage began is looked up in D1.
        try {
          await ensureHistorySchemaOnce(this.countedDb);
          latest = await this.writer.latestStored(state.server.id);
        } catch (error) { console.warn('[hub] stored sample lookup failed', error instanceof Error ? error.message : String(error)); }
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
    for (const state of this.states.values()) {
      if (!stateOnline(state)) this.presenceNotified.add(state.server.id);
    }
    this.lastMetadataFlushAt = Number(this.meta('last_server_metadata_flush') ?? 0);
    this.alarmAt = await this.ctx.storage.getAlarm();
    if (!this.alarming) await this.ensureAlarm();
  }

  /**
   * The next UTC hour closes the open hour chunks, so that is when the alarm
   * is due unless something cannot wait: accepted samples still to be written
   * to the Hub's storage, a server about to turn offline, or the hourly write
   * of the servers' last-seen times.
   */
  private nextAlarmDelay(now = Date.now()): number {
    let delay = Math.max(1_000, (Math.floor(now / HOUR_MS) + 1) * HOUR_MS - now + 1_000);
    const flushAt = this.writer.nextFlushAt(now);
    if (flushAt !== null) delay = Math.min(delay, Math.max(1_000, flushAt - now));
    if (this.writer.hasQueuedRepair() || this.writer.repairDue(now)) delay = Math.min(delay, PENDING_FLUSH_MS);
    if (this.retentionRequested) delay = 1_000;
    if (this.pendingServerTimes.size > 0) {
      delay = Math.min(delay, Math.max(1_000, this.lastMetadataFlushAt + SERVER_METADATA_FLUSH_MS - now + 1_000));
    }
    for (const state of this.states.values()) {
      if (state.lastSeenTs === 0 || this.presenceNotified.has(state.server.id)) continue;
      delay = Math.min(delay, Math.max(1_000, state.lastSeenTs + onlineThreshold(state.server) + 1_000 - now));
    }
    return delay;
  }

  private async ensureAlarm(): Promise<void> {
    const now = Date.now();
    const at = now + this.nextAlarmDelay(now);
    if (this.alarmAt !== null && this.alarmAt <= at) return;
    await this.ctx.storage.setAlarm(at);
    this.alarmAt = at;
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
    for (const id of previous.keys()) {
      if (next.has(id)) continue;
      this.writer.forget(id);
      this.pendingUpdates.delete(id);
      this.presenceNotified.delete(id);
    }
    this.storeServers(servers);
    this.states = next;
    for (const state of this.states.values()) {
      if (!stateOnline(state)) this.presenceNotified.add(state.server.id);
    }
    invalidateSettingsCache(this.countedDb);
    this.settings = await loadSettings(this.countedDb);
    this.retentionRequested = true;
    this.alarmAt = await this.ctx.storage.getAlarm();
    await this.ensureAlarm();
    this.setMeta('settings', JSON.stringify(this.settings));
    this.loaded = true;
    await this.pushAgentConfigs();
  }

  private liveServer(state: LiveState): LiveServer {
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
      is_online: stateOnline(state),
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

  private liveServers(ids?: string[], viewer?: BrowserAttachment): LiveServer[] {
    const allowed = ids ? new Set(ids) : null;
    return Array.from(this.states.values())
      .filter(state => (!allowed || allowed.has(state.server.id)) && (!viewer || this.serverVisibleTo(viewer, state.server.id)))
      .sort((left, right) => left.server.sort_order - right.server.sort_order || left.server.id.localeCompare(right.server.id))
      .map(state => this.liveServer(state));
  }

  private send(ws: WebSocket, frame: HubFrame | Record<string, unknown>): void {
    try { ws.send(JSON.stringify(frame)); } catch { /* socket closed */ }
  }

  private serverVisibleTo(attachment: BrowserAttachment, serverId: string): boolean {
    const state = this.states.get(serverId);
    return state !== undefined && (attachment.authorized === true || state.server.is_hidden !== '1');
  }

  /** What a viewer watches: its subscription, or every server, without the hidden ones it may not see. */
  private subscriptionFor(attachment: BrowserAttachment, ids?: string[]): string[] {
    return (ids ?? [...this.states.keys()]).filter(id => this.serverVisibleTo(attachment, id));
  }

  private broadcastChanged(ids: string[], updates?: Array<{ serverId: string; samples: Array<{ ts: number; data: Record<string, unknown> }> }>): void {
    if (ids.length === 0) return;
    if (updates) {
      for (const update of updates) {
        const pending = this.pendingUpdates.get(update.serverId) ?? [];
        pending.push(...update.samples);
        this.pendingUpdates.set(update.serverId, pending);
      }
      if (!this.broadcastTimer) {
        this.broadcastTimer = setTimeout(() => {
          this.broadcastTimer = null;
          this.flushPendingUpdates();
        }, BROADCAST_BATCH_MS) as ReturnType<typeof setTimeout> & { unref?: () => void };
        this.broadcastTimer.unref?.();
      }
      return;
    }
    this.flushPendingUpdates();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (!attachment || attachment.kind !== 'browser') continue;
      const selected = ids.filter(id => (!attachment.ids || attachment.ids.includes(id)) && this.serverVisibleTo(attachment, id));
      if (selected.length === 0) continue;
      this.send(ws, { type: 'tick', ts: Date.now(), servers: this.liveServers(selected, attachment) });
    }
  }

  private flushPendingUpdates(): void {
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
    this.broadcastTimer = null;
    if (this.pendingUpdates.size === 0) return;
    const updates = [...this.pendingUpdates].map(([serverId, samples]) => ({ serverId, samples }));
    this.pendingUpdates.clear();
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (!attachment || attachment.kind !== 'browser') continue;
      const selected = updates.filter(update => (!attachment.ids || attachment.ids.includes(update.serverId)) && this.serverVisibleTo(attachment, update.serverId));
      if (selected.length > 0) this.send(ws, { type: 'batchUpdate', ts: Date.now(), updates: selected });
    }
  }

  private broadcastPresence(serverId: string): void {
    const state = this.states.get(serverId);
    if (!state) return;
    const frame = { type: 'presence' as const, ts: Date.now(), servers: [{ id: serverId, online: stateOnline(state), lastSeenTs: state.lastSeenTs }] };
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (!attachment || attachment.kind !== 'browser') continue;
      if (!this.serverVisibleTo(attachment, serverId)) continue;
      this.send(ws, frame);
    }
  }

  private browserPresence(serverId: string, exclude?: WebSocket): WatchTier {
    let hidden = false;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const attachment = ws.deserializeAttachment() as Attachment | null;
      if (!attachment || attachment.kind !== 'browser') continue;
      if (!this.serverVisibleTo(attachment, serverId)) continue;
      if (attachment.active !== false) return 'active';
      hidden = true;
    }
    return hidden ? 'hidden' : 'none';
  }

  private isServerWatched(serverId: string, exclude?: WebSocket): boolean {
    return this.browserPresence(serverId, exclude) !== 'none';
  }

  private connectedAgents(): Array<{ ws: WebSocket; attachment: AgentAttachment }> {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      return attachment?.kind === 'agent' ? [{ ws, attachment }] : [];
    });
  }

  private notifyAgentWatch(exclude?: WebSocket): void {
    for (const { ws, attachment } of this.connectedAgents()) {
      if (!attachment.authenticated || !attachment.serverId) continue;
      const tier = this.browserPresence(attachment.serverId, exclude);
      const active = tier !== 'none';
      if (attachment.watchTier === tier && attachment.watched === active) continue;
      const next = { ...attachment, watched: active, watchTier: tier };
      ws.serializeAttachment(next);
      const state = this.states.get(attachment.serverId);
      if (!state) continue;
      const serverTime = Date.now();
      const nextWssReportAt = nextWatchReportAt(state.server, tier, serverTime, state.latencyMs);
      this.send(ws, { type: 'watch', ts: serverTime, serverId: attachment.serverId, active, tier, nextWssReportAt, serverTime });
    }
    // Reports are about to slow down, so what the last fast ones accepted is
    // written now rather than left in memory until the next report.
    this.writer.flushPending();
  }

  private requestImmediateReport(ids?: string[]): void {
    const allowed = ids ? new Set(ids) : null;
    const now = Date.now();
    for (const { ws, attachment } of this.connectedAgents()) {
      if (!attachment.authenticated || !attachment.serverId) continue;
      if (allowed && !allowed.has(attachment.serverId)) continue;
      if (now - (this.lastImmediateReport.get(attachment.serverId) ?? 0) < 250) continue;
      this.lastImmediateReport.set(attachment.serverId, now);
      this.send(ws, { type: 'report_now', ts: now, serverId: attachment.serverId });
    }
  }

  private flushPresence(): void {
    for (const [serverId, state] of this.states) {
      if (state.lastSeenTs === 0 || stateOnline(state) || this.presenceNotified.has(serverId)) continue;
      this.presenceNotified.add(serverId);
      this.broadcastPresence(serverId);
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

    const wireSamples = toWireSamples(report.samples);
    this.writer.append(report.id, wireSamples);
    await this.ensureAlarm();
    const now = Date.now();
    const measuredRtt = report.rttMs ?? (report.sentAt ? now - report.sentAt : 0);
    if (measuredRtt > 0 && measuredRtt <= 60_000) {
      state.latencyMs = state.latencyMs > 0 ? Math.round(state.latencyMs * 0.7 + measuredRtt * 0.3) : Math.round(measuredRtt);
    }
    const latest = report.samples.at(-1);
    if (latest) {
      state.metrics = mergeSampleMetrics(state.metrics, latest);
      state.lastUpdated = latest.ts;
      state.lastSeenTs = now;
      this.presenceNotified.delete(report.id);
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
        samples: wireSamples.slice(-300).map((sample) => ({ ts: sample.ts, data: sample.metrics as Record<string, unknown> })),
      };
      this.pendingServerTimes.set(report.id, { lastSampleTs: latest.ts, lastSeenTs: now });
      this.broadcastChanged([report.id], [{
        serverId: report.id,
        samples: wireSamples.slice(-FANOUT_SAMPLES).map((sample) => ({
          ts: sample.ts,
          data: { ...sample.metrics, last_updated: sample.ts, last_seen_ts: now, is_online: true } as Record<string, unknown>,
        })),
      }]);
      await this.ensureAlarm();
    }
    return { state, correction: false };
  }

  private async flushServerMetadata(now: number): Promise<void> {
    const lastFlush = Number(this.meta('last_server_metadata_flush') ?? 0);
    this.lastMetadataFlushAt = lastFlush;
    if (now - lastFlush < SERVER_METADATA_FLUSH_MS) return;
    const statements: D1PreparedStatement[] = [];
    for (const [id, times] of this.pendingServerTimes) {
      statements.push(this.countedDb.prepare('UPDATE servers SET last_sample_ts = ?, last_seen_ts = ? WHERE id = ?').bind(times.lastSampleTs, times.lastSeenTs, id));
    }
    if (statements.length === 0) return;
    await this.countedDb.batch(statements);
    this.pendingServerTimes.clear();
    this.lastMetadataFlushAt = now;
    this.setMeta('last_server_metadata_flush', String(now));
  }

  override async alarm(): Promise<void> {
    this.alarmAt = null;
    this.alarming = true;
    try {
      await this.ensureLoaded();
      const now = Date.now();
      this.flushPresence();
      await ensureHistorySchema(this.countedDb);
      await this.writer.tick(now, {
        maxAgeDays: Number(this.settings.history_retention_days ?? 30),
        maxBytes: Number(this.settings.history_max_mb ?? 500) * 1_048_576,
        retentionNow: this.retentionRequested,
      });
      this.retentionRequested = false;
      await this.flushServerMetadata(now);
    } catch (error) {
      console.warn('[hub] alarm maintenance failed', error instanceof Error ? error.message : String(error));
    } finally {
      this.alarming = false;
      await this.ensureAlarm();
    }
  }

  private async pushAgentConfigs(): Promise<void> {
    for (const { ws, attachment } of this.connectedAgents()) {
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
    if (url.pathname === '/notify') {
      await this.ensureLoaded();
      const servers = this.liveServers().map((server) => ({
        id: server.id,
        last_seen_ts: server.last_seen_ts,
        cpu: server.cpu,
        ram_used: server.ram_used,
        ram_total: server.ram_total,
        disk_used: server.disk_used,
        disk_total: server.disk_total,
        net_in_speed: server.net_in_speed,
        net_out_speed: server.net_out_speed,
        net_rx: server.net_rx,
        net_tx: server.net_tx,
        net_rx_monthly: server.net_rx_monthly,
        net_tx_monthly: server.net_tx_monthly,
        tcp_conn: server.tcp_conn,
        udp_conn: server.udp_conn,
      }));
      return Response.json({ servers }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/server') {
      await this.ensureLoaded();
      const id = url.searchParams.get('id') ?? '';
      const state = this.states.get(id);
      if (!state) return Response.json({ error: 'Server not found', code: 404 }, { status: 404 });
      return Response.json(this.liveServer(state), { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/page') {
      await this.ensureLoaded();
      return Response.json({ servers: this.liveServers(), settings: this.settings }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/open' || url.pathname === '/history/server') {
      await this.ensureLoaded();
      const id = url.searchParams.get('id') ?? '';
      const from = Number(url.searchParams.get('from'));
      const to = Number(url.searchParams.get('to'));
      if (!id || !Number.isFinite(from) || !Number.isFinite(to)) return Response.json({ error: 'Invalid range', code: 400 }, { status: 400 });
      const points = this.writer.openPoints(id, from, to);
      if (url.pathname === '/history/server') {
        const state = this.states.get(id);
        // The minute a range starts in is whole, so it is read from its first second.
        return Response.json({ points, minutes: this.writer.openMinutes(id, Math.floor(from / 60_000) * 60_000, to), server: state ? this.liveServer(state) : null }, { headers: { 'cache-control': 'no-store' } });
      }
      return Response.json({ points }, { headers: { 'cache-control': 'no-store' } });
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
        if (isObject(body) && body.agent_version === undefined) {
          const version = request.headers.get('X-Agent-Version');
          if (version) body.agent_version = version;
        }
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
        watchTier: 'none',
        agentVersion: request.headers.get('X-Agent-Version') ?? undefined,
        ...(schema !== undefined && Number.isInteger(schema) ? { schema } : {}),
        md5: url.searchParams.get('config_md5') ?? request.headers.get('X-Agent-Config-Md5') ?? undefined,
      };
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment(attachment);
      this.send(server, { type: 'hello', ts: Date.now(), protocol: 'update' });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/api/ws' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      await this.ensureLoaded();
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({
        kind: 'browser', scope: 'all', active: true,
        authorized: request.headers.get(HUB_VIEWER_HEADER) === '1',
      } satisfies BrowserAttachment);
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
    if (frame.type === 'ping') {
      const ts = typeof frame.ts === 'number' ? frame.ts : Date.now();
      this.send(ws, { type: 'pong', ts });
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
      if (!report.agentVersion && attachment.agentVersion) report.agentVersion = attachment.agentVersion;
      const { state, correction } = await this.ingest(report);
      const schema = Number(data.config_schema ?? data.configSchema ?? data.schema_version ?? attachment.schema);
      const md5 = String(data.config_md5 ?? data.configMd5 ?? attachment.md5 ?? '');
      const tier = this.browserPresence(report.id);
      const nextAttachment: AgentAttachment = { ...attachment, authenticated: true, serverId: report.id, agentVersion: report.agentVersion || attachment.agentVersion, ...(Number.isInteger(schema) ? { schema } : {}), md5, watched: tier !== 'none', watchTier: tier };
      ws.serializeAttachment(nextAttachment);
      if (correction) {
        this.send(ws, { type: 'ack', ts: Date.now(), correction: true });
        return;
      }
      const reportIntervalMs = Math.max(60_000, state.server.report_interval * 1000);
      const serverTime = Date.now();
      const interval = watchReportInterval(state.server, tier);
      const scheduleAnchor = report.reportNowAt && report.reportNowAt <= serverTime && report.reportNowAt > serverTime - interval ? report.reportNowAt : serverTime;
      let nextReportAt = nextWatchReportAt(state.server, tier, scheduleAnchor, state.latencyMs);
      if (nextReportAt <= serverTime + 50) nextReportAt += interval;
      const nextReportMs = Math.max(1, nextReportAt - serverTime);
      if (Number.isInteger(schema) && schema >= 3 && schema <= 7) {
        const descriptor = await describeAgentConfig(state.server, this.settings, schema);
        const hasConfig = md5 !== descriptor.md5 || descriptor.hasCorrection;
        this.send(ws, {
          type: 'ack', ts: serverTime, serverTime, persisted: true, nextD1WriteAfterMs: tier === 'none' ? IDLE_REPORT_MS : reportIntervalMs,
          nextWssReportAfterMs: nextReportMs, nextWssReportAt: nextReportAt,
          config_schema: schema, config_md5: descriptor.md5, has_config: hasConfig,
          ua: String(this.settings.ua || 'cfsm'),
          ...(hasConfig ? { body: descriptor.body, config_body: descriptor.body, payload: { ...descriptor.payload, config_md5: descriptor.md5 } } : {}),
        });
      } else {
        this.send(ws, { type: 'ack', ts: serverTime, serverTime, persisted: false, nextD1WriteAfterMs: tier === 'none' ? IDLE_REPORT_MS : ALARM_MS, nextWssReportAfterMs: nextReportMs, nextWssReportAt: nextReportAt });
      }
    } catch (error) {
      const status = error instanceof IngestError ? error.status : 500;
      const message = error instanceof Error ? error.message : 'Ingest failed';
      console.warn('[agent] report failed', status, message);
      this.send(ws, { type: 'error', code: status, error: message });
      ws.close(status === 401 ? 1008 : 1011, status === 404 ? 'Server not found' : 'Report rejected');
    }
  }

  private async browserMessage(ws: WebSocket, attachment: BrowserAttachment, message: string | ArrayBuffer): Promise<void> {
    let frame: ClientFrame;
    try { frame = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)) as ClientFrame; } catch {
      this.send(ws, { type: 'error', code: 400, error: 'Invalid JSON' });
      return;
    }
    if (frame.type === 'ping') {
      this.send(ws, { type: 'pong', ts: frame.ts });
      return;
    }
    // A socket that outlived a Hub restart is the first thing to wake it.
    try { await this.ensureLoaded(); } catch {
      this.send(ws, { type: 'error', code: 503, error: 'Hub unavailable' });
      return;
    }
    if (frame.type === 'activity') {
      const active = frame.active !== false;
      if (attachment.active === active) return;
      ws.serializeAttachment({ ...attachment, active });
      this.notifyAgentWatch();
      if (active) this.requestImmediateReport(this.subscriptionFor(attachment));
      return;
    }
    if (frame.type === 'subscribe') {
      const requested = 'ids' in frame && Array.isArray(frame.ids) ? frame.ids.filter((id): id is string => typeof id === 'string').slice(0, 500) : undefined;
      const ids = this.subscriptionFor(attachment, requested);
      const scope = requested ? 'ids' : 'all';
      const next: BrowserAttachment = { ...attachment, scope, ...(requested ? { ids } : {}) };
      ws.serializeAttachment(next);
      const servers = this.liveServers(requested ? ids : undefined, attachment);
      this.send(ws, { type: 'subscribed', scope, ...(requested ? { ids } : {}), count: servers.length });
      this.send(ws, { type: 'snapshot', ts: Date.now(), servers });
      this.notifyAgentWatch();
      if (next.active) this.requestImmediateReport(ids);
    }
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.durableObjectRequests += 1;
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment?.kind === 'agent') await this.agentMessage(ws, attachment, message);
    else if (attachment?.kind === 'browser') await this.browserMessage(ws, attachment, message);
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment?.kind === 'browser') this.notifyAgentWatch(ws);
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (attachment?.kind === 'browser') this.notifyAgentWatch(ws);
    try { ws.close(1011, 'WebSocket error'); } catch { /* already closed */ }
  }
}
