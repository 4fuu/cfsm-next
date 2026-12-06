# Baseline — measured before the rewrite

Captured on 2026-12-06 against the live deployment `https://status.4fwu.com/`
(CF-Server-Monitor 2.8.8 Beta2 with the Glyphscape theme, 5 servers reporting).
Reproduce with `scripts/bench/*.mjs`.

## Page load (headless Chromium 158, 1440×900, DPR 2, cold cache)

| Metric | Value |
|---|---|
| First paint | 220 ms |
| First contentful paint | 548 ms |
| DOM interactive | 126 ms |
| HTML | 453 B (556 B compressed) |
| Main JS (React app, compressed) | 134.5 KB |
| Main CSS (compressed) | 12.5 KB |
| Lazy chunks loaded on the dashboard | Globe 8.0 KB, pond 17.6 KB, ghost scene 16.7 KB, NodeDetail 15.6 KB |
| Fonts | 23.4 KB (Geist Mono, one subset loaded) |
| Requests before any server data is shown | 3 sequential: HTML → `/api/config` (979 B, 191 ms) → `/api/servers` (66 KB uncompressed / 7.1 KB compressed, 124 ms) |
| DOM nodes | 1,147 |
| Time to first server data | about 930 ms (809 ms request start + 124 ms) |

The page is an empty `<div id="root">` until 134 KB of JavaScript has downloaded,
parsed, and executed, and then it needs two more round trips. That is the thing to
beat: the new page should deliver real data in the first HTML response.

## Report ingest (`POST /update`)

`scripts/bench/ingest.mjs` sends a full 40-field payload (922 B) 200 times. Against the
live worker it currently returns `401` for every request, because the stored
`CFSM_API_SECRET` in this environment is the temporary secret the user replaced with
their own. The unauthenticated path still costs a round trip: p50 16 ms, p95 42 ms,
p99 103 ms (`docs/bench/ingest-before.json`).

**Not measured: authenticated ingest latency.** It needs the user's real `API_SECRET`.
Run `node scripts/bench/ingest.mjs https://status.4fwu.com <server-id> <API_SECRET> 200`
to fill this in.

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
