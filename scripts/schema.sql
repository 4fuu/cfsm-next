CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  server_group TEXT NOT NULL DEFAULT 'Default',
  region TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  price TEXT NOT NULL DEFAULT '',
  billing_cycle TEXT NOT NULL DEFAULT 'month',
  auto_renewal TEXT NOT NULL DEFAULT '0',
  currency TEXT NOT NULL DEFAULT '¥',
  expire_date TEXT NOT NULL DEFAULT '',
  traffic_limit TEXT NOT NULL DEFAULT '',
  traffic_calc_type TEXT NOT NULL DEFAULT 'total',
  traffic_alert_percent INTEGER DEFAULT NULL,
  traffic_alert_state TEXT,
  "interface" TEXT NOT NULL DEFAULT '',
  reset_day INTEGER NOT NULL DEFAULT 1,
  collect_interval INTEGER NOT NULL DEFAULT 0,
  report_interval INTEGER NOT NULL DEFAULT 60,
  wss_report_interval INTEGER NOT NULL DEFAULT 2,
  connection_mode TEXT NOT NULL DEFAULT 'auto',
  ping_mode TEXT NOT NULL DEFAULT 'tcp',
  auto_update TEXT NOT NULL DEFAULT '0',
  custom_ct TEXT NOT NULL DEFAULT '',
  custom_cu TEXT NOT NULL DEFAULT '',
  custom_cm TEXT NOT NULL DEFAULT '',
  custom_bd TEXT NOT NULL DEFAULT '',
  node_1 TEXT NOT NULL DEFAULT '',
  node_2 TEXT NOT NULL DEFAULT '',
  node_3 TEXT NOT NULL DEFAULT '',
  node_4 TEXT NOT NULL DEFAULT '',
  rx_correction REAL DEFAULT NULL,
  tx_correction REAL DEFAULT NULL,
  offline_notify_disabled TEXT NOT NULL DEFAULT '0',
  is_hidden TEXT NOT NULL DEFAULT '0',
  sort_order INTEGER NOT NULL DEFAULT 0,
  history_partition_id INTEGER NOT NULL DEFAULT 0,
  timestamp INTEGER NOT NULL DEFAULT 0,
  last_sample_ts INTEGER NOT NULL DEFAULT 0,
  last_seen_ts INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_webhook_events_created_at ON webhook_events(created_at);
