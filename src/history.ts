import { ensureHistorySchemaOnce, queryHistory } from './storage/api.ts';
import type { HistoryEnv, HistoryQuery } from './storage/api.ts';
import type { HistoryResponse, ServerMeta } from './shared/types.ts';

export const SERVER_COLUMNS = [
  'id', 'name', 'server_group', 'region', 'tags', 'note', 'price', 'billing_cycle', 'auto_renewal',
  'currency', 'expire_date', 'traffic_limit', 'traffic_calc_type', 'traffic_alert_percent',
  'traffic_alert_state', 'interface', 'reset_day', 'collect_interval', 'report_interval',
  'wss_report_interval', 'connection_mode', 'ping_mode', 'auto_update', 'custom_ct', 'custom_cu',
  'custom_cm', 'custom_bd', 'node_1', 'node_2', 'node_3', 'node_4', 'rx_correction', 'tx_correction',
  'offline_notify_disabled', 'is_hidden', 'sort_order', 'history_partition_id', 'timestamp',
  'last_sample_ts', 'last_seen_ts',
] as const;

export interface StoredServer extends ServerMeta {
  timestamp: number;
  last_sample_ts: number;
  last_seen_ts: number;
}

function text(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}

function integer(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function serverFromRow(row: Record<string, unknown>): StoredServer {
  return {
    id: text(row.id),
    name: text(row.name),
    server_group: text(row.server_group, 'Default'),
    region: text(row.region),
    tags: text(row.tags),
    note: text(row.note),
    price: text(row.price),
    billing_cycle: text(row.billing_cycle, 'month'),
    auto_renewal: text(row.auto_renewal, '0'),
    currency: text(row.currency, '¥'),
    expire_date: text(row.expire_date),
    traffic_limit: text(row.traffic_limit),
    traffic_calc_type: text(row.traffic_calc_type, 'total'),
    traffic_alert_percent: nullableNumber(row.traffic_alert_percent),
    traffic_alert_state: row.traffic_alert_state == null ? null : text(row.traffic_alert_state),
    interface: text(row.interface),
    reset_day: integer(row.reset_day, 1),
    collect_interval: integer(row.collect_interval),
    report_interval: integer(row.report_interval, 60),
    wss_report_interval: integer(row.wss_report_interval, 2),
    connection_mode: text(row.connection_mode, 'auto'),
    ping_mode: text(row.ping_mode, 'tcp'),
    auto_update: text(row.auto_update, '0'),
    custom_ct: text(row.custom_ct),
    custom_cu: text(row.custom_cu),
    custom_cm: text(row.custom_cm),
    custom_bd: text(row.custom_bd),
    node_1: text(row.node_1),
    node_2: text(row.node_2),
    node_3: text(row.node_3),
    node_4: text(row.node_4),
    rx_correction: nullableNumber(row.rx_correction),
    tx_correction: nullableNumber(row.tx_correction),
    offline_notify_disabled: text(row.offline_notify_disabled, '0'),
    is_hidden: text(row.is_hidden, '0'),
    sort_order: integer(row.sort_order),
    history_partition_id: integer(row.history_partition_id),
    timestamp: integer(row.timestamp),
    last_sample_ts: integer(row.last_sample_ts),
    last_seen_ts: integer(row.last_seen_ts),
  };
}

export async function listServers(db: D1Database): Promise<StoredServer[]> {
  const result = await db.prepare('SELECT * FROM servers ORDER BY sort_order ASC, id ASC').all<Record<string, unknown>>();
  return (result.results ?? []).map(serverFromRow);
}

export async function getServer(db: D1Database, id: string): Promise<StoredServer | null> {
  const row = await db.prepare('SELECT * FROM servers WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return row ? serverFromRow(row) : null;
}

export async function loadHistory(env: HistoryEnv, query: HistoryQuery): Promise<HistoryResponse> {
  await ensureHistorySchemaOnce(env.DB);
  return queryHistory(env, query);
}
