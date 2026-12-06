# Baseline — measured before the rewrite

Captured on 2026-12-06 against the live deployment `https://status.4fwu.com/`
(CF-Server-Monitor 2.8.8 Beta2 with the Glyphscape theme, 5 servers reporting).
Reproduce with `scripts/bench/*.mjs`.

## Page load (headless Chromium 158, 1440×900, DPR 2, cold cache)

Median of six sequential cold runs on 2026-12-06, measured by `scripts/bench/page.mjs`.
Method, metric definitions, and ranges: `docs/PERF.md`.

| Metric | Value |
|---|---|
| Compressed transfer | 245.33 KB (245.00–248.34), excluding three cross-origin bodies that expose no size |
| All JavaScript, compressed | 199.99 KB |
| Main JavaScript, compressed | 140.67 KB |
| CSS, compressed | 13.32 KB |
| Fonts | 1 file, 23.13 KB (Geist Mono) |
| Data-chain requests before data | 3: HTML → `/api/config` → `/api/servers` |
| All requests started before data | 20 |
| DOM nodes | 1,146 |
| First paint | 310 ms (236–504) |
| First contentful paint | 604 ms (568–656) |
| DOM interactive | 230.85 ms |
| Largest contentful paint | 1,256 ms |
| Cumulative layout shift | 0.1738 |
| Long tasks on load | 7.5 tasks, 606 ms total |
| First visible server name | 1,082.10 ms |
| First data paint | 1,131.20 ms (1,078.50–1,222.40) |

The page is an empty `<div id="root">` until about 140 KB of compressed JavaScript has
downloaded, parsed, and executed, and then it needs two more round trips. That is the
thing to beat: the new page should deliver real data in the first HTML response.

An earlier single-run capture of the same page gave first paint 220 ms, FCP 548 ms, DOM
interactive 126 ms, 1,147 DOM nodes, and about 230 KB from listed components. The
six-run medians above replace it. Single runs of this page vary by 100–270 ms, and
`/api/servers` measured between 36 KB and 66 KB decoded on different captures, so that
payload size is not stable.

## Report ingest (`POST /update`)

`scripts/bench/ingest.mjs` sent a full 40-field payload (894 B) 200 times to the live
worker with a valid `API_SECRET`. Result in `docs/bench/ingest-before.json`:

| Metric | Value |
|---|---|
| Status | 200 for all 200 requests |
| Mean | 54.76 ms |
| p50 | 50.38 ms |
| p95 | 71.10 ms |
| p99 | 91.58 ms |
| Min / max | 43.75 ms / 239.42 ms |

Measured from the coordinating orb, so it includes about 40 ms of round-trip latency to
the Cloudflare edge; the worker's own CPU time is a part of the remainder. An earlier
run returned 401 for every request because the stored secret was stale; the run above
used the secret the installed agents hold.

The script now refuses any non-local URL, so this measurement cannot be repeated
against the live worker. After numbers come from a local `wrangler dev` instance with a
throwaway server id.

Per report, the old code path does:

1. `loadSiteSettings` (D1 read, cached 120 s in the isolate)
2. `getServerDetail` (D1 read, cached)
3. `saveMetricsHistory` — one 53-column `INSERT` into `metrics_history`
4. a broadcast queue flush to the Durable Object (every 5 s)
5. a traffic-alert evaluation in `waitUntil`

On the account's own numbers (Cloudflare GraphQL API, 2026-12-05 and 12-06):

| Metric | 12-05 | 12-06 |
|---|---|---|
| Worker requests | 1,865 | 1,938 |
| Durable Object requests | 263 | 288 |
| D1 rows read | 27,433 | 32,274 |
| D1 rows written | 2,710 | 3,649 |

All of it is inside the free tier (100k Worker requests/day, 100k DO requests/day, 5M D1
rows read/day, 100k D1 rows written/day). The current monthly cost is $0. So "100x
cheaper" cannot mean a smaller bill; it means 100x less work per report and per page
view, measured in D1 rows, DO requests, and bytes. The old project's own documentation
warns that the free tier is the binding constraint, which is why the new design keeps raw
writes under about 9% of the daily row-write limit.

## Live update path

The agent's WebSocket uses `server.accept()` (not the Hibernation API), so the Durable
Object cannot hibernate while any agent is connected and is billed for duration
continuously. The new Hub uses `state.acceptWebSocket()` so it hibernates between
messages.

## History

`metrics_history` is rotated weekly by the hourly cron: the current table is renamed to
`metrics_history_old`, a new one is created, and the previous `_old` table is dropped the
next week. A query can see at most about two weeks. The D1 database is 2.5 MB with 0
tables reported by the API after the last rotation.

## Design (see `docs/screenshots/before-*.jpg`)

- The koi pond scene renders behind the summary numbers and the throughput chart, so
  text sits on moving ASCII art.
- The globe floats at the right with no relation to the column grid.
- The node grid is four columns wide; the fifth card sits alone on a second row.
- The detail page has two summary tables side by side with duplicated labels ("到期"
  appears twice), five charts of equal weight, and no primary reading.
- The main content is 1,320 px wide inside a 1,425 px body: 105 px of unaligned space.
