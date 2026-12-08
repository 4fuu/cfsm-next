// Wire types shared by the Worker, the Hub Durable Object, and the render layer.
// Field names are the old project's on purpose: installed agents and scripts
// keep working, and a rename would only add risk.

export type ProbeKey = 'ct' | 'cu' | 'cm' | 'bd' | 'node_1' | 'node_2' | 'node_3' | 'node_4';

export const PROBE_KEYS: readonly ProbeKey[] = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'];

/** Marks the browser socket request the Worker forwards to the Hub as belonging to an authenticated viewer. */
export const HUB_VIEWER_HEADER = 'x-cfsm-authorized';

/** A latency value: ms, `null` when the round timed out, `false` when the probe is not configured. */
export type ProbeValue = number | null | false;

export interface DiskIo {
  read_bps: number;
  write_bps: number;
  read_iops: number;
  write_iops: number;
  await_ms: number;
  util: number;
}

export interface GpuItem {
  id: string;
  name: string;
  info: number | null;
  mem_used?: number;
  mem_total?: number;
  sm_clock?: number;
  power?: number;
}

/** What an agent reports. Numeric fields may arrive as strings. */
export interface Metrics {
  cpu?: string | number;
  ram_total?: string | number;
  ram_used?: string | number;
  swap_total?: string | number;
  swap_used?: string | number;
  disk_total?: string | number;
  disk_used?: string | number;
  disk?: Partial<DiskIo>;
  load_avg?: string;
  boot_time?: string | number;
  net_rx?: string | number;
  net_tx?: string | number;
  net_rx_monthly?: string | number;
  net_tx_monthly?: string | number;
  net_in_speed?: string | number;
  net_out_speed?: string | number;
  os?: string;
  arch?: string;
  kernel_version?: string;
  cpu_info?: string;
  cpu_cores?: string | number;
  gpu_info?: GpuItem[] | null;
  processes?: string | number;
  tcp_conn?: string | number;
  udp_conn?: string | number;
  ip_v4?: string | number;
  ip_v6?: string | number;
  ping_ct?: string | number | null | false;
  ping_cu?: string | number | null | false;
  ping_cm?: string | number | null | false;
  ping_bd?: string | number | null | false;
  ping_node_1?: string | number | null | false;
  ping_node_2?: string | number | null | false;
  ping_node_3?: string | number | null | false;
  ping_node_4?: string | number | null | false;
  loss_ct?: string | number | null | false;
  loss_cu?: string | number | null | false;
  loss_cm?: string | number | null | false;
  loss_bd?: string | number | null | false;
  loss_node_1?: string | number | null | false;
  loss_node_2?: string | number | null | false;
  loss_node_3?: string | number | null | false;
  loss_node_4?: string | number | null | false;
}

export interface Sample {
  ts: number;
  metrics: Metrics;
}

export interface ReportBody {
  id: string;
  secret: string;
  metrics?: Metrics;
  samples?: Sample[];
  batch?: Sample[];
  collect_interval?: number;
  report_interval?: number;
  wss_report_interval?: number;
  rx_correction?: number;
  tx_correction?: number;
}

/** One point of the latency window shown on a node card. */
export interface LatencyPoint {
  ts: number;
  ct?: ProbeValue;
  cu?: ProbeValue;
  cm?: ProbeValue;
  bd?: ProbeValue;
  node_1?: ProbeValue;
  node_2?: ProbeValue;
  node_3?: ProbeValue;
  node_4?: ProbeValue;
}

/** Static facts about a server, from the `servers` table. */
export interface ServerMeta {
  id: string;
  name: string;
  server_group: string;
  region: string;
  tags: string;
  note?: string;
  price: string;
  billing_cycle: string;
  auto_renewal: string;
  currency: string;
  expire_date: string;
  traffic_limit: string;
  traffic_calc_type: string;
  traffic_alert_percent: number | null;
  traffic_alert_state: string | null;
  interface: string;
  reset_day: number;
  collect_interval: number;
  report_interval: number;
  wss_report_interval: number;
  connection_mode: string;
  ping_mode: string;
  auto_update?: string;
  custom_ct: string;
  custom_cu: string;
  custom_cm: string;
  custom_bd: string;
  node_1: string;
  node_2: string;
  node_3: string;
  node_4: string;
  rx_correction: number | null;
  tx_correction: number | null;
  offline_notify_disabled: string;
  is_hidden: string;
  sort_order: number;
  history_partition_id: number;
}

/** The numbers that change, as the Hub holds them. */
export interface LiveMetrics {
  cpu: number;
  load_avg: string;
  net_in_speed: number;
  net_out_speed: number;
  net_rx: number;
  net_tx: number;
  net_rx_monthly: number;
  net_tx_monthly: number;
  ram_total: number;
  ram_used: number;
  swap_total: number;
  swap_used: number;
  disk_total: number;
  disk_used: number;
  disk?: DiskIo;
  processes: number;
  tcp_conn: number;
  udp_conn: number;
  cpu_cores: number;
  cpu_info: string;
  gpu_info: GpuItem[] | string;
  arch: string;
  os: string;
  kernel_version: string;
  boot_time: string;
  ip_v4: string;
  ip_v6: string;
  ping: Record<ProbeKey, ProbeValue>;
  loss: Record<ProbeKey, ProbeValue>;
}

/** What the Hub broadcasts and what the pages render. */
export interface LiveServer extends ServerMeta, Omit<LiveMetrics, 'ping' | 'loss'> {
  agent_version: string;
  last_updated: number;
  timestamp: number;
  last_seen_ts: number;
  is_online: boolean;
  /** Flat latency per probe, as the public API has always returned it. */
  ping_ct: ProbeValue;
  ping_cu: ProbeValue;
  ping_cm: ProbeValue;
  ping_bd: ProbeValue;
  ping_node_1: ProbeValue;
  ping_node_2: ProbeValue;
  ping_node_3: ProbeValue;
  ping_node_4: ProbeValue;
  loss_ct: ProbeValue;
  loss_cu: ProbeValue;
  loss_cm: ProbeValue;
  loss_bd: ProbeValue;
  loss_node_1: ProbeValue;
  loss_node_2: ProbeValue;
  loss_node_3: ProbeValue;
  loss_node_4: ProbeValue;
  /** Recent latency/loss points for the card, newest last. */
  ping: LatencyPoint[];
  loss: LatencyPoint[];
}

export interface ServerStats {
  total: number;
  online: number;
  offline: number;
  globalSpeedIn: number;
  globalSpeedOut: number;
  globalNetTx: number;
  globalNetRx: number;
}

export interface SysConfig {
  show_price?: boolean;
  show_expire?: boolean;
  show_tf?: boolean;
  show_three_net_details?: boolean;
  long_history_points?: number;
  custom_ct_name?: string;
  custom_cu_name?: string;
  custom_cm_name?: string;
  custom_bd_name?: string;
  node_1_name?: string;
  node_2_name?: string;
  node_3_name?: string;
  node_4_name?: string;
  display_mode?: string;
  latency_window?: { points: number; hours: number };
}

/** The samples of a server's last report, as the public API replays them. */
export interface LatestReportUpdate {
  serverId: string;
  reportTs: number;
  reportAgeMs: number;
  samples: Array<{ ts: number; data: Record<string, unknown> }>;
}

export interface ServersResponse {
  servers: LiveServer[];
  latestReportUpdates?: LatestReportUpdate[];
  stats: ServerStats;
  regionStats?: Record<string, number>;
  sysConfig?: SysConfig;
}

export interface ThemeOptions {
  notice?: string;
  show_summary?: boolean;
  show_globe?: boolean;
  show_toolbar?: boolean;
  show_groups?: boolean;
  color_mode?: 'auto' | 'light' | 'dark';
  footer?: string;
  show_price?: boolean;
  show_cost?: boolean;
  primary_currency?: 'CNY' | 'USD';
  live_rates?: boolean;
  show_ping?: boolean;
  ping_probes?: string;
  ping_style?: 'blocks' | 'chart' | 'compact';
  empty_ping_mode?: 'auto' | 'compact' | 'info' | 'placeholder';
  ping_layout?: 'rows' | 'grid';
  hero_peak?: 'cpu' | 'mem' | 'net';
  pond?: boolean;
  scene?: 'pond' | 'wraith';
  pond_feed?: boolean;
  pond_fish?: 'auto' | 'few' | 'many';
  [key: string]: unknown;
}

export interface SiteConfig {
  version: string;
  last_workers_version?: string | null;
  last_agent_version?: string | null;
  is_public: boolean;
  authorization: boolean;
  turnstile_enabled: boolean;
  turnstile_login_enabled?: boolean;
  turnstile_site_key: string;
  custom_ct_name?: string;
  custom_cu_name?: string;
  custom_cm_name?: string;
  custom_bd_name?: string;
  node_1_name?: string;
  node_2_name?: string;
  node_3_name?: string;
  node_4_name?: string;
  site_title: string;
  favicon?: string;
  preferred_theme?: string;
  default_language?: string;
  theme_options: ThemeOptions;
  verified: boolean;
  turnstile_verified: string | null;
  frontend_ws_timeout_minutes: number;
  long_history_points: number;
  latency_window?: { points: number; hours: number };
}

export type HubFrame =
  | { type: 'hello'; ts: number; protocol: 'hub' }
  | { type: 'subscribed'; scope: string; ids?: string[]; count: number }
  | { type: 'pong'; ts: number }
  | { type: 'snapshot'; ts: number; servers: LiveServer[] }
  | { type: 'tick'; ts: number; servers: LiveServer[] }
  | { type: 'batchUpdate'; ts: number; updates: Array<{ serverId: string; samples: Array<{ ts: number; data: Record<string, unknown> }> }> }
  | { type: 'presence'; ts: number; servers: Array<{ id: string; online: boolean; lastSeenTs: number }> }
  | { type: 'watch'; ts: number; serverId: string; active: boolean; tier?: 'active' | 'hidden' | 'none'; nextWssReportAt?: number; serverTime?: number }
  | { type: 'report_now'; ts: number; serverId: string };

export type ClientFrame =
  | { type: 'subscribe'; scope: 'all' }
  | { type: 'subscribe'; ids: string[] }
  | { type: 'activity'; active: boolean }
  | { type: 'ping'; ts: number };

/** One bucket of a history query. Rollup fields are present only for rollup tiers. */
export interface HistoryPoint {
  ts: number;
  n?: number;
  cpu?: number;
  cpu_max?: number;
  load_avg?: string;
  ram_used?: number;
  ram_used_max?: number;
  ram_total?: number;
  swap_used?: number;
  swap_total?: number;
  disk_used?: number;
  disk_total?: number;
  net_in_speed?: number;
  net_in_speed_max?: number;
  net_out_speed?: number;
  net_out_speed_max?: number;
  net_rx?: number;
  net_tx?: number;
  net_rx_delta?: number;
  net_tx_delta?: number;
  processes?: number;
  tcp_conn?: number;
  udp_conn?: number;
  disk_read_bps?: number;
  disk_write_bps?: number;
  disk_read_iops?: number;
  disk_write_iops?: number;
  disk_await_ms?: number;
  disk_util?: number;
  ping_ct?: number | null;
  ping_ct_max?: number | null;
  loss_ct?: number | null;
  ping_cu?: number | null;
  ping_cu_max?: number | null;
  loss_cu?: number | null;
  ping_cm?: number | null;
  ping_cm_max?: number | null;
  loss_cm?: number | null;
  ping_bd?: number | null;
  ping_bd_max?: number | null;
  loss_bd?: number | null;
  ping_node_1?: number | null;
  ping_node_2?: number | null;
  ping_node_3?: number | null;
  ping_node_4?: number | null;
  loss_node_1?: number | null;
  loss_node_2?: number | null;
  loss_node_3?: number | null;
  loss_node_4?: number | null;
}

export type HistoryResolution = 'raw' | '1m' | '5m' | '1h';

export interface HistoryResponse {
  id: string;
  hours: number;
  resolution: HistoryResolution;
  /** Bucket width in ms. */
  step: number;
  points: HistoryPoint[];
  /** Spans with no data, so a chart can show a gap instead of drawing a line through it. */
  gaps: Array<{ from: number; to: number }>;
}

/**
 * The most samples one report carries. An agent that could not reach the Hub
 * sends everything it sampled since in its next report; past this many, the
 * oldest are dropped and the newest kept. The Hub takes the same number, and
 * writes accepted samples to its own storage before it acknowledges them.
 */
export const MAX_REPORT_SAMPLES = 3_600;

/** The detail page's selectable ranges. The first eight are the old theme's values. */
export const HISTORY_RANGES: ReadonlyArray<{ hours: number; label: string }> = [
  { hours: 0.167, label: '10m' },
  { hours: 0.5, label: '30m' },
  { hours: 1, label: '1h' },
  { hours: 6, label: '6h' },
  { hours: 12, label: '12h' },
  { hours: 24, label: '1d' },
  { hours: 48, label: '2d' },
  { hours: 96, label: '4d' },
  { hours: 168, label: '7d' },
  { hours: 720, label: '30d' },
  { hours: 2160, label: '90d' },
  { hours: 8760, label: '1y' },
  { hours: 43800, label: '5y' },
];

/** The range a detail page opens on: a day of what was stored, at five-minute detail. */
export const DEFAULT_HISTORY_HOURS = 24;

export interface ApiError {
  error: string;
  code: number;
}
