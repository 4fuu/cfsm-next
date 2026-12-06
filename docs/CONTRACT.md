# cfsm-next — shared contract

Every thread builds against this file. Do not reopen decisions here; if something is
missing or wrong, say so in the report instead of changing it unilaterally.

## What this is

A rewrite of [CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor)
(MIT, © huilang-me) with the
[Glyphscape](https://github.com/Sa3ura/cfsm-theme-glyphscape) theme (MIT, © stqfdyr and
Ethan2258) as the design, not as a third-party theme URL. The goal is a status page that
opens instantly, costs almost nothing to run, and looks designed rather than tiled.

The user's three asks, in priority order:

1. **Performance**: page-open speed, reporting cost, and running cost as low as the
   platform allows. The user asked for "100x". Measured before numbers are in
   `docs/BASELINE.md`; each thread reports its own after numbers against them. Do not
   claim a multiplier that the measurements do not support.
2. **Design**: fix the "everything tiled, nothing aligned" look. Follow
   `docs/DESIGN.md` (derived from [taste-skill](https://github.com/leonxlnx/taste-skill)).
3. **History**: a real place for long history to live, with a defined retention tier per
   resolution, instead of the current weekly table rotation that drops everything older
   than about two weeks.

## Stack (decided; do not substitute)

| Layer | Choice | Why |
|---|---|---|
| Runtime | Cloudflare Workers, TypeScript, `wrangler` 4 | Same platform as before, no servers to run |
| Ingest + realtime | One SQLite-backed Durable Object (`Hub`). Agent sockets use the standard WebSocket API so the object keeps its open state in memory; browser sockets use the Hibernation API | Live state and fan-out in one place; batching in memory removes the per-report durable write |
| Raw history | D1, `samples` table, one row per accepted sample | Queryable, bounded by retention |
| Long history | R2, columnar chunk objects per server per hour | Cheap storage, no row limits; see `docs/HISTORY.md` |
| Frontend | The Glyphscape theme ported as it is (vendored at `src/render/glyphscape/`): its components, Tailwind classes and copy, rendered on the server with the data in the first response and hydrated with Preact (`preact/compat`) | The user chose this theme for its look and asked that it be kept, not reinterpreted; server rendering keeps the first paint fast |
| Agent | Go 1.27, single static binary | Same language as the installed agent; portable |
| Tests | `node --test` with TypeScript (Node 26 runs `.ts` natively) | No extra test framework |
| Frontend build | Vite or esbuild for the client and server bundles, Tailwind CSS v4 | The theme already builds with them |

The frontend is the exception to a dependency-free rule: it carries the theme's own
dependencies (Tailwind CSS v4, the icon set, the vendored scene engines) and runs on
Preact with `preact/compat`. React itself is allowed only where `preact/compat` cannot
serve a piece of the theme, and the port reports it. The Worker and the history engine
stay dependency-free.

Node 26 is installed (`node --test` understands TypeScript). Go and Rust are not
installed; the agent thread installs Go into `.amp/in/orb-backup/toolchains/`, outside
the repository.

## Repository layout

```
cfsm-next/
  docs/            CONTRACT.md (this), DESIGN.md, HISTORY.md, BASELINE.md, API.md
  src/
    index.ts       Worker entry: routing, static assets, HTML responses
    hub.ts         Hub Durable Object: agent sockets, live state, browser fan-out
    ingest.ts      sample validation, auth, per-server state update
    history.ts     history routes and the loader over src/storage
    storage/       history engine: chunk codec, rollup reducer, tier planner,
                   D1 chunk writer and checkpoint, retention (owned by the history thread)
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

Each thread owns specific directories (see Ownership). Shared files that several threads
must touch (`src/shared/types.ts`, `wrangler.toml`, `package.json`, `docs/API.md`) are
edited additively only: add, never rename or remove an existing export or key.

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
  samples?: Sample[];    // batch, newest last; `batch` is accepted as an alias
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
`{type:'subscribe', ids:[...]}`, `{type:'ping', ts}`. Server frames:

```ts
type HubFrame =
  | { type: 'hello'; ts: number; protocol: 'hub' }
  | { type: 'subscribed'; scope: string; ids?: string[]; count: number }
  | { type: 'pong'; ts: number }
  | { type: 'snapshot'; ts: number; servers: LiveServer[] }        // once after subscribe
  | { type: 'tick'; ts: number; servers: LiveServer[] }            // changed servers only
```

`LiveServer` is the per-server live state defined in `src/shared/types.ts`. `tick`
carries only servers whose state changed since the previous tick to that client.

### Browser → Worker HTTP

| Route | Method | Returns |
|---|---|---|
| `/` | GET | Server-rendered dashboard HTML, complete with data |
| `/s/:id` | GET | Server-rendered detail page with charts |
| `/admin` | GET | Admin page (login form or console) |
| `/api/config` | GET | `SiteConfig` JSON (same fields as the old project) |
| `/api/servers` | GET | `{servers, stats, regionStats, sysConfig}` JSON, for scripts and the old theme |
| `/api/server?id=` | GET | one `Server` JSON |
| `/api/history?id=&hours=` | GET | `{id, hours, step, points:[...], resolution}` JSON |
| `/api/history/all` | GET | same shape as the old project for compatibility |
| `/api/ws` | GET | WebSocket |
| `/update` | POST / WS | agent ingest |
| `/admin/api` | POST | `{action, ...}` admin actions, same action names as the old project |
| `/api/theme_options` | POST | save theme options (admin) |
| `/healthz` | GET | `{ok:true}` |

HTML responses set `Cache-Control: public, max-age=5, stale-while-revalidate=30` unless
the page depends on the session (admin) or the site is private. JSON under `/api` is
`no-store` for private sites, `public, max-age=5` for public sites.

## Auth

- `API_SECRET` env: agent ingest secret, and the admin password when no admin password
  is set.
- Admin: username + PBKDF2-SHA256 password in settings; login returns a signed session
  token in an `HttpOnly; Secure; SameSite=Lax` cookie `cfsm_auth`, 7 days. The
  `Authorization: Bearer <token>` header is also accepted, for scripts.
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
  `(server_id TEXT, chunk_ts INTEGER, n INTEGER, data BLOB, PRIMARY KEY (server_id,
  chunk_ts)) WITHOUT ROWID`. `chunk_ts` is the hour start in ms. `data` holds fixed-width
  little-endian sample records with a version byte at offset 0.
- `rollup_chunks` — rollup buckets packed into one row per server per resolution per UTC
  day: `(server_id TEXT, resolution TEXT, chunk_ts INTEGER, n INTEGER, data BLOB, PRIMARY
  KEY (server_id, resolution, chunk_ts)) WITHOUT ROWID`. `resolution` is `5m` or `1h`.
  A `1h` row is temporary: it is deleted once the R2 object for that server-day is
  confirmed.
- `history_state` — one row per server: `(server_id TEXT PRIMARY KEY, checkpoint_ts
  INTEGER, r2_written_through INTEGER, r2_confirmed_through INTEGER) WITHOUT ROWID`.
- `checkpoints` — the Hub's open state, one row per server, rewritten at most every 10
  minutes: `(server_id TEXT PRIMARY KEY, ts INTEGER, data BLOB) WITHOUT ROWID`. `data`
  holds the latest sample, the current hour's raw samples, the reducer states, and the
  open day buckets for `5m` and `1h`. It is the only thing that makes the Hub restartable
  without losing more than the checkpoint interval.
- `settings` — `key TEXT PRIMARY KEY, value TEXT`, with `site_options` JSON as before.
- `webhook_events` — idempotency for the notification webhook.
- `sessions` — optional server-side session store; only if the signed cookie is not
  enough.

D1 limits that shape the code: 100 bound parameters per statement, 100 columns per
table, 50 queries per invocation on the free plan, 500 MB per database on the free plan
(10 GB paid). Use `db.batch()` for multi-statement writes.

R2 layout for long history is in `docs/HISTORY.md`.

## Retention (decided)

| Tier | Resolution | Where | Kept |
|---|---|---|---|
| Raw | as reported, at most one sample per 10 s | D1 `sample_chunks`, one row per server-hour | 48 hours |
| 5-minute rollup | 300 s | D1 `rollup_chunks`, one row per server-day | 1 year |
| 1-hour rollup | 3600 s | R2, daily and monthly objects | 5 years |

The 1-minute rollup is computed in memory as the intermediate step between raw samples
and the 5-minute bucket. It is not stored.

The detail page offers: 10 min, 30 min, 1 h, 6 h, 12 h, 24 h, 7 d, 30 d, 90 d, 1 y, 5 y.
The old theme's `ALLOWED_HISTORY_HOURS` values (`0.167, 0.5, 1, 6, 12, 24, 48, 96, 168`)
must all still work.

## Ingest rules

- The Hub holds the live state for every server in memory, so a browser snapshot never
  touches D1. Agent sockets use the standard WebSocket API (`server.accept()`), not the
  Hibernation API: an object that hibernates loses its memory, and rebuilding it would
  cost one durable write per report, which is the overhead this design removes. Browser
  sockets use `ctx.acceptWebSocket()`. The object is billed for duration while an agent
  is connected, as the old hub was.
- No durable write on the report path. The Hub's alarm (every 30 s) calls the history
  writer's `tick(now)`, which rewrites one `checkpoints` row per server at most every 10
  minutes and writes a closed chunk row when an hour or a day closes.
- A restart of the Hub loses at most the checkpoint interval (10 minutes) of samples.
- A sample is rejected (`400`) only if the body is malformed, `id` is unknown, or the
  secret is wrong (`401`). Missing metric fields default as in the old project.
- Offline detection: a server is offline when `now - last_seen_ts > max(5 min,
  3 × report_interval)`.

## Compatibility

- Installed agents (cfsm-agent 1.1.4, schema 5–7) must keep reporting after cutover
  with no reinstall. The old bash/PowerShell agents must also work.
- `/api/config`, `/api/servers`, `/api/server`, `/api/history/all`, `/api/ws`,
  `/admin/api` keep their old request and response shapes so the iOS Scriptable
  widgets and the old theme keep working.
- The notification webhook keeps posting JSON with `title` and `content` (the Amp
  plugin `cfsm-notifier` depends on it).
- Notification settings keys are unchanged: `notification_webhook_enabled`,
  `notification_webhook_url`, `notification_webhook_method`,
  `notification_webhook_format`, `notification_webhook_body`,
  `notification_webhook_headers`, `notification_template`, `notification_language`,
  `notification_timezone`, `resource_alert_rules`, `traffic_alert_threshold`,
  `expire_reminder`, `expire_notification_time`.

## Code budget

The user asked for at least half the code of the original, with the same features and the
same requirements, and then lifted that cap for the frontend: the theme is ported as it
is, and its size is not a target. The original is 69,856 lines of source: hub `src/`
38,651, theme `src/` 18,949, agent Go 12,256.

| Area | Owner | Cap |
|---|---|---|
| Worker, Hub, ingest, auth, settings, notify, admin, routes | backend | 6,000 |
| History engine `src/storage/`, `src/history.ts`, `scripts/migrate.mjs` | history | 3,500 |
| `src/render/` (the ported theme) | frontend | none |
| `agent/` | agent | 6,000 |
| `scripts/` | performance | 3,000 |
| `test/`, excluding fixtures | all | 4,000 |

Each thread except the frontend reports its count with
`find <dirs> -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.mjs' -o -name '*.css' -o -name '*.go' -o -name '*.sh' \) | xargs wc -l | tail -1`.
The frontend reports its count too, without a cap.

## Frontend port ownership

The port is split so several threads can work at once. A thread edits only the files in
its row, plus nothing outside `src/render/`. `src/render/glyphscape/lib/live.ts`,
`src/shared/types.ts`, `src/index.ts`, `package.json`, and the build config are shared:
a change to one of them is reported, not made.

| Area | Files |
|---|---|
| Shell and data | `App.tsx`, `main.tsx`, `index.css`, `lib/api.ts`, `lib/cfsm*.ts`, `lib/i18n.ts`, `lib/format.ts`, `lib/filter.ts`, `lib/routeType.ts`, `lib/unlock.ts`, `lib/siteLogo.ts`, `lib/cost.ts`, `lib/rates.ts`, `locales/*`, `components/Hero.tsx`, `Toolbar.tsx`, `NodeList.tsx`, `SettingsMenu.tsx`, `ThemeMenu.tsx`, `ChoiceMenu.tsx`, `AuthGates.tsx`, `Regions.tsx`, `EmptyState.tsx`, `Meter.tsx`, `Tip.tsx`, `RouteBadge.tsx`, `UnlockBadges.tsx`, `icons.tsx`, `components/ui/*`, `types/*`, the build config, the Worker wiring |
| Detail page | `components/NodeDetail.tsx`, `components/detail/*` |
| Admin console | `src/render/admin/*` |
| Node cards | `components/NodeCard.tsx`, `NodeTable.tsx`, `CardPing.tsx`, `Flag.tsx`, `lib/osIcon.ts`, `lib/countries.ts`, `public/flags/`, `public/os-icons/` |
| Globe, scenes, font | `components/Globe.tsx`, `Pond.tsx`, `Realm.tsx`, `SceneStage.tsx`, `lib/land.ts`, `lib/pond.ts`, `lib/realm.ts`, `lib/still.ts`, `lib/palette.ts`, `vendor/*`, `public/fonts/*`, `scripts/subset-font.mjs` |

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

## Reporting back

Each thread reports with `send_thread_message` to thread
`T-01a24b8f-931b-71df-91d2-78349b1c050c`: what was built, the validation actually run
with its output, before/after measurements, decisions to vet, and anything blocked.
