# cfsm-next — shared contract

This file records the current wire, storage, and compatibility contract.

## What this is

A rewrite of [CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor)
(MIT, © huilang-me) with the
[Glyphscape](https://github.com/Sa3ura/cfsm-theme-glyphscape) theme (MIT, © stqfdyr and
Ethan2258) as the design, not as a third-party theme URL. The goal is a status page that
opens instantly, costs almost nothing to run, and looks designed rather than tiled.

The user's three asks, in priority order:

1. **Performance**: page-open speed, reporting cost, and running cost as low as the
   platform allows. Current local measurements and their commands are in
   `docs/PERF.md`; do not claim a multiplier that the measurements do not support.
2. **Design**: fix the "everything tiled, nothing aligned" look. Follow
   `docs/DESIGN.md` (derived from [taste-skill](https://github.com/leonxlnx/taste-skill)).
3. **History**: a real place for long history to live, with a defined retention tier per
   resolution, instead of the current weekly table rotation that drops everything older
   than about two weeks.

## Stack (decided; do not substitute)

| Layer | Choice | Why |
|---|---|---|
| Runtime | Cloudflare Workers, TypeScript, `wrangler` 4 | Same platform as before, no servers to run |
| Ingest + realtime | One SQLite-backed Durable Object (`Hub`). Agent and browser sockets use the WebSocket Hibernation API; presence changes use a Durable Object alarm | Live state and fan-out in one place; batching in memory removes the per-report durable write, and idle sockets do not keep the object billably awake |
| Raw history | R2 chunk objects with D1 `sample_chunks` index rows, one row per server per UTC hour | The bulky two-day tier lives in object storage; D1 keeps bounded metadata and retention |
| Long history | D1 `rollup_chunks` rows, one per server per UTC day at five minutes and per UTC month at one hour | Small chunks that are read for years, read whole from one store; see `docs/HISTORY.md` |
| Frontend | The Glyphscape theme ported as it is (vendored at `src/render/glyphscape/`): its components, Tailwind classes and copy, rendered on the server with the data in the first response and hydrated with Preact (`preact/compat`) | The user chose this theme for its look and asked that it be kept, not reinterpreted; server rendering keeps the first paint fast |
| Agent | Go 1.27, single static binary | Same language as the installed agent; portable |
| Tests | `node --test` with TypeScript (Node 26 runs `.ts` natively) | No extra test framework |
| Frontend build | Vite or esbuild for the client and server bundles, Tailwind CSS v4 | The theme already builds with them |

The frontend is the exception to a dependency-free rule: it carries the theme's own
dependencies (Tailwind CSS v4, the icon set, the vendored scene engines) and runs on
Preact with `preact/compat`. React itself is allowed only where `preact/compat` cannot
serve a piece of the theme, and the port reports it. The Worker and the history engine
stay dependency-free.

The raw tier is stored in R2 when a `HISTORY_BUCKET` binding is present, and the two
rollup tiers in D1. D1 also keeps the index of every chunk, and is the fallback for all
three tiers when the binding is absent.

Node 26 runs the TypeScript tests directly. The Go agent has its own module under
`agent/`.

## Repository layout

```
cfsm-next/
  docs/            CONTRACT.md (this), DESIGN.md, HISTORY.md, PERF.md
  src/
    index.ts       Worker entry: routing, static assets, HTML responses
    hub.ts         Hub Durable Object: agent sockets, live state, browser fan-out
    ingest.ts      sample validation, auth, per-server state update
    history.ts     history routes and the loader over src/storage
    storage/       history engine: chunk codec, rollup reducer, tier planner,
                   the Hub's open-state store, the chunk writer and retention
    auth.ts        admin session, app password, turnstile
    settings.ts    site settings load/save, defaults
    notify.ts      offline / resource / expiry / test notifications
    admin.ts       admin actions
    render/        the ported Glyphscape theme (see docs/DESIGN.md)
      glyphscape/  the theme's source tree; the port works in place here
      admin/       the admin console, built from the theme's tokens
      tsconfig.json  the port's own TypeScript program (theme options, preact/compat)
    shared/        types.ts (wire types), format.ts, i18n.ts
  public/          static files served as-is (fonts, flags, os icons, favicon)
  agent/           Go module: cmd/cfsm-agent, internal/*
  scripts/         build.mjs, bench/*.mjs
  test/            node --test files, `*.test.ts`
  wrangler.toml    example config; real deploy config comes from env at deploy time
```

Shared wire and configuration files (`src/shared/types.ts`, `wrangler.toml`, and
`package.json`) are edited additively: add, never rename or remove an existing export
or key without a compatibility migration.

## Wire protocol

### Agent → Hub

Two transports, same message shapes.

- `POST /update` — JSON body, one request per report.
- `GET /update` with `Upgrade: websocket` → routed to the Hub DO.

Auth: body field `secret` equals `env.API_SECRET` (constant-time compare). The first
frame on a WebSocket must carry `id` and `secret`; later frames may omit both.

Request body (superset of the old agent's body, so installed agents keep working):

```ts
interface ReportBody {
  id: string;            // server UUID
  secret: string;
  metrics?: Metrics;     // latest sample
  samples?: Sample[];    // batch, newest last; `batch` is accepted as an alias; at most
                         // MAX_REPORT_SAMPLES (3,600), past which the Hub keeps the newest
  collect_interval?: number;
  report_interval?: number;
  wss_report_interval?: number;
  rx_correction?: number; tx_correction?: number;  // ack of a pending correction
}
interface Sample { ts: number; metrics: Metrics }
```

`Metrics` is the old field set, unchanged: `cpu, ram_total, ram_used, swap_total,
swap_used, disk_total, disk_used, disk{read_bps,write_bps,read_iops,write_iops,await_ms,util},
load_avg, boot_time, net_rx, net_tx, net_rx_monthly, net_tx_monthly, net_in_speed,
net_out_speed, os, arch, kernel_version, cpu_info, cpu_cores, gpu_info[], processes,
tcp_conn, udp_conn, ip_v4, ip_v6, ping_{ct,cu,cm,bd,node_1..4}, loss_{...}`.

Numeric fields may arrive as strings or numbers. `ping_*`/`loss_*` use the old
convention: `false` = not configured, `null` = timed out this round, number = value.

Response: `204` when nothing changed; `200` with the config body when the agent's
`X-Agent-Config-Md5` differs. The config body format is fixed by the installed agent:
`application/x-www-form-urlencoded`, `schema_version` must equal what the agent sent in
`X-Agent-Config-Schema`, `collect_interval` ∈ {0,1,2,5,10}, `report_interval` ∈
{30,60,120,180}, `wss_report_interval` ∈ [1,5], `reset_day` ∈ [0,31],
`connection_mode`, `ping_mode`, `interface`, `custom_ct/cu/cm/bd`, `node_1..4`.
The response header `X-Agent-Config-Md5` must be a 32-hex MD5 of the body. Old agents
that send no schema header get `200 OK` as plain text.

### The install command the admin generates

Agents post to the URL they are given, verbatim; they do not append a path. The admin's
install command must therefore pass the full ingest URL, as the old project does:
`-url='https://<host>/update'`.

### Hub → browser

`GET /api/ws` upgrades to the Hub. Client frames: `{type:'subscribe', scope:'all'}` or
`{type:'subscribe', ids:[...]}`, `{type:'activity', active:boolean}`, `{type:'ping', ts}`.
Browser visibility changes the agent reporting tier without closing the socket. Server frames:

```ts
type HubFrame =
  | { type: 'hello'; ts: number; protocol: 'hub' }
  | { type: 'subscribed'; scope: string; ids?: string[]; count: number }
  | { type: 'pong'; ts: number }
  | { type: 'snapshot'; ts: number; servers: LiveServer[] }        // once after subscribe
  | { type: 'tick'; ts: number; servers: LiveServer[] }            // legacy changed servers
  | { type: 'batchUpdate'; ts: number; updates: Array<{ serverId: string; samples: Array<{ ts: number; data: Record<string, unknown> }> }> }
  | { type: 'presence'; ts: number; servers: Array<{ id: string; online: boolean; lastSeenTs: number }> }
  | { type: 'watch'; ts: number; serverId: string; active: boolean; tier?: 'active' | 'hidden' | 'none'; nextWssReportAt?: number; serverTime?: number } // sent to agents
  | { type: 'report_now'; ts: number; serverId: string }           // sent to agents
```

The Hub chooses the agent reporting interval and sends the next report time in each
acknowledgement, as the absolute server timestamp `nextWssReportAt` and as the equivalent
`nextWssReportAfterMs`. The agent treats that time as authoritative and keeps a local
sample buffer for batch reports. Agent `{type:'ping', ts}` frames receive
`{type:'pong', ts}`; the 30-second heartbeat is independent of the reporting cadence.
Detail pages, `/api/server`, and `/api/history*` require an authenticated admin session
even when the dashboard is public. A single-server WebSocket subscription uses
`/api/ws?subscribe=<server-id>` and requires the same session.

A server with `is_hidden` set reaches only the browser sockets whose upgrade request the
Worker marked as an authenticated viewer. An anonymous socket cannot subscribe to that
server, receive its snapshot, updates or presence, or speed up its agent's reporting.

`LiveServer` is the per-server live state defined in `src/shared/types.ts`. `tick`
remains for compatibility; current clients use coalesced `batchUpdate` frames and
`presence` changes. `watch` tells an agent which reporting tier applies to its server
and when its next report is due.

The status page's ten-minute throughput window is client-side: live samples append to
it, and once per page load, after first paint, the client seeds it from `GET /api/speed`,
which returns every visible server's stored ten-minute raw rate window (the same raw
tier the detail page's 10m range reads) with its holes. Samples are bucketed to one
minute so several servers sum per bucket; a bucket the live feed already covers stays
as the live feed drew it. The route follows `/api/servers` access rules, so anonymous
visitors of a public site can seed too, while `/api/history` stays login-only. Spans
with no data break the curve instead of bridging it: the socket's down/up transitions
record an outage span, a frozen page records one on resume, and the seeded `gaps` join
them.

Live pushes are applied as they arrive, coalesced per animation frame with a timer
backstop, so a backgrounded or frozen tab cannot leave buffered samples unapplied when
it returns. A server's base is compared under one key: SSR same-origin servers carry no
base, HTTP servers carry the absolute origin, and both name the same pipe. A data-age
watchdog runs on each heartbeat: while the page is visible, if frames are fresh but
nothing has reached the UI for six seconds, it re-asserts the subscription and snapshot
once, then rebuilds the socket manager. A silent pipe stays the stale-frame reconnect
path's job, not the watchdog's.

### Browser → Worker HTTP

| Route | Method | Returns |
|---|---|---|
| `/` | GET | Server-rendered dashboard HTML, complete with data |
| `/s/:id` | GET | Server-rendered detail page with charts |
| `/admin` | GET | Admin page (login form or console) |
| `/api/config` | GET | `SiteConfig` JSON (same fields as the old project) |
| `/api/servers` | GET | `{servers, stats, regionStats, sysConfig}` JSON, for scripts and the old theme |
| `/api/server?id=` | GET | one `Server` JSON |
| `/api/speed` | GET | `{servers:[{id, points:[{ts, rx, tx}], gaps}]}` JSON: the stored ten-minute rate window of every visible server, for seeding the live throughput curve |
| `/api/history?id=&hours=` | GET | `{id, hours, step, points:[...], resolution}` JSON |
| `/api/history/all` | GET | same shape as the old project for compatibility |
| `/api/ws` | GET | WebSocket |
| `/update` | POST / WS | agent ingest |
| `/admin/api` | POST | `{action, ...}` admin actions, same action names as the old project |
| `/api/theme_options` | POST | save theme options (admin) |
| `/healthz` | GET | `{ok:true}` |

The Worker also calls the Hub's compact internal `/notify`, `/server`, and
`/history/server` routes. They are not public browser endpoints.

HTML responses set `Cache-Control: public, max-age=5, stale-while-revalidate=30` unless
the page depends on the session (admin) or the site is private. JSON under `/api` is
`no-store` for private sites, `public, max-age=5` for public sites.

## Auth

- `API_SECRET` env: agent ingest secret, and the admin password when no admin password
  is set.
- Admin: username + PBKDF2-SHA256 password in settings; login returns a signed session
  token in an `HttpOnly; Secure; SameSite=Lax` cookie `cfsm_auth`, 7 days. The
  `Authorization: Bearer <token>` header is also accepted, for scripts.
- `get_settings` returns no password and no app password, only `password_configured` and
  `app_password_configured`. `save_settings` changes the password only with a matching
  `current_password` beside the settings, and accepts `zh-TW` as `default_language`.
- App password: `X-App-Password` header, read-only access to data routes.
- Turnstile: optional, same bypass list as the old project (`/api/ws`, `/update`, app
  password, and `/api/config` without a token).
- Private site: `is_public !== 'true'` requires a session or app password for every
  data route and for the HTML pages.

## Data model

D1 tables (names are fixed):

- `servers` — one row per server. Columns are the old project's columns plus
  `last_sample_ts INTEGER`, `last_seen_ts INTEGER`. `history_partition_id` is kept for
  import compatibility and is not used for routing.
- `sample_chunks` — raw samples packed into one row per server per UTC hour:
  `(server_id TEXT, chunk_ts INTEGER, n INTEGER, data BLOB, r2_key TEXT, bytes INTEGER,
  PRIMARY KEY (server_id, chunk_ts)) WITHOUT ROWID`. `chunk_ts` is the hour start in ms.
  `data` holds fixed-width little-endian sample records with a version byte at offset 0;
  when `r2_key` is set, the bytes live in R2 and `data` is empty. `bytes` is the chunk
  length used by size retention.
- `rollup_chunks` — rollup buckets packed into one row per server per resolution per UTC
  period: `(server_id TEXT, resolution TEXT, chunk_ts INTEGER, n INTEGER, data BLOB,
  r2_key TEXT, bytes INTEGER, PRIMARY KEY (server_id, resolution, chunk_ts)) WITHOUT ROWID`.
  `resolution` is `5m` or `1h`; `5m` uses one row per UTC day and `1h` uses one row per
  UTC month. `r2_key` follows the same rule as `sample_chunks`.
- The Hub's open state lives in the Durable Object's own SQLite storage, not in D1:
  `history_open_hours` holds each open UTC hour's raw-tier samples packed into one row
  per server-hour, `history_open_minute_hours` each open UTC hour's closed minutes in one
  row per server-hour, and `history_open_state` one row per server with its latest
  sample, raw thinning mark and minute in progress. A report that follows the previous
  one by 30 seconds or more is written here before it is acknowledged. Faster reports
  share those rows and are written at most a minute apart, so an eviction can lose at
  most the last minute of a watched server. A `checkpoints` table in D1 is left over
  from earlier versions: it is read once, to bring over what it held, and never written.
- `settings` — `key TEXT PRIMARY KEY, value TEXT`, with `site_options` JSON as before.
- `webhook_events` — idempotency for the notification webhook.
- `sessions` — optional server-side session store; only if the signed cookie is not
  enough.

D1 limits that shape the code: 100 bound parameters per statement, 100 columns per
table, 50 queries per invocation on the free plan, 500 MB per database on the free plan
(10 GB paid). Use `db.batch()` for multi-statement writes.

## Retention (decided)

| Tier | Resolution | Where | Kept |
|---|---|---|---|
| Raw | as reported, at most one sample per 10 s | R2 object + D1 `sample_chunks` index row per server-hour | 48 hours |
| 5-minute rollup | 300 s | D1 `rollup_chunks` row per server-day | 1 year |
| 1-hour rollup | 3600 s | D1 `rollup_chunks` row per server-month | 5 years |

The 1-minute rollup is computed in memory as the intermediate step between raw samples
and the 5-minute bucket. It is not stored.

Two global limits are configurable in the admin console: `history_retention_days`
(default 30) and `history_max_mb` (default 500). A chunk is removed when it exceeds either
its tier limit or the global age limit. When the summed chunk bytes exceed the global
size limit, the raw chunks are removed first, then the 5-minute chunks of months that
have their hourly chunk, and the rest oldest first, so every span stays readable at some
resolution.

The detail page offers: 10 min, 30 min, 1 h, 6 h, 12 h, 24 h, 2 d, 4 d, 7 d, 30 d, 90 d, 1 y, 5 y,
and opens on the last 24 hours (`DEFAULT_HISTORY_HOURS`).
The old theme's `ALLOWED_HISTORY_HOURS` values (`0.167, 0.5, 1, 6, 12, 24, 48, 96, 168`)
must all still work.

## Ingest rules

- The Hub holds the live state for every server in memory, so a browser snapshot never
  touches D1. Agent and browser sockets both use the Hibernation API
  (`ctx.acceptWebSocket()`), and each socket's session lives in its attachment. A Hub
  that was evicted restores its servers from its own storage on the next agent report, or
  on a browser's `subscribe` or `activity` frame, before it answers; a cold start reads
  no D1.
- No report touches D1 or R2. A report is accepted into memory and shares the open hour
  rows in the Hub's own storage; a report that follows the previous one by 30 seconds or
  more is written before it is acknowledged. The Hub's alarm calls the history
  writer's `tick(now)`, which writes a closed hour's chunk, a closed day's 5-minute chunk
  and a closed month's hourly chunk, and applies the retention limits. The alarm is set
  for the next UTC hour, and sooner when a report is due for its next write, when a
  server is about to turn offline, or when the hourly write of the servers' last-seen
  times is due.
- A restart of the Hub loses at most the last minute of a server that reports faster
  than once every 30 seconds. A slower report is durable before its acknowledgement.
- A browser is sent the newest 30 samples of a report, so a report that backfills hours
  after an outage is stored in full without being pushed to every open browser.
- The Hub sets each agent's cadence from the browsers watching its server: every
  `wss_report_interval` (2 seconds by default) while one is visible, every 30 seconds
  while they are all hidden tabs, and every 5 minutes with none. Every acknowledgement
  and `watch` frame carries the next report as the absolute server timestamp
  `nextWssReportAt`, on a grid shared by all servers and shifted by half the agent's
  measured latency, so that the reports of one slot are batched into one
  `batchUpdate` per browser. A `report_now` frame asks for one immediate report; the
  Hub sends it when a browser subscribes or becomes visible.
- A sample is rejected (`400`) only if the body is malformed, `id` is unknown, or the
  secret is wrong (`401`). Missing metric fields default as in the old project.
- Offline detection: a server is offline when `now - last_seen_ts > max(6 min,
  3 × report_interval)`.

## Compatibility

- Installed agents (cfsm-agent 1.1.4, schema 5–7) must keep reporting after cutover
  with no reinstall. The old bash/PowerShell agents must also work.
- `/api/config`, `/api/servers`, `/api/server`, `/api/history/all`, `/api/ws`,
  `/admin/api` keep their old request and response shapes so the iOS Scriptable
  widgets and the old theme keep working.
- Notification checks run every 5 minutes and return before reading servers or
  calling the Hub when no notification rule is enabled.
- The notification webhook keeps posting JSON with `title` and `content` (the Amp
  plugin `cfsm-notifier` depends on it).
- Notification settings keys are unchanged: `notification_webhook_enabled`,
  `notification_webhook_url`, `notification_webhook_method`,
  `notification_webhook_format`, `notification_webhook_body`,
  `notification_webhook_headers`, `notification_template`, `notification_language`,
  `notification_timezone`, `resource_alert_rules`, `traffic_alert_threshold`,
  `expire_reminder`, `expire_notification_time`.

## Conventions

- TypeScript strict mode. No `any` in exported signatures.
- Units: bytes and bytes/s on the wire, milliseconds for timestamps and latency,
  percent for usage and loss. Format only in `src/shared/format.ts` and the render layer.
- Errors: JSON `{error, code}` with the HTTP status mirrored, as before.
- Logging: `console.log` with a bracketed tag, e.g. `[ingest] ...`. Never log secrets,
  tokens, or full IP addresses.
- Comments: only where the code cannot say why. No comment that restates the code.
- Tests assert observable behavior through public functions and HTTP responses, not
  private helpers.
