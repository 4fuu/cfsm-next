# Performance method and results

This document defines the reproducible local measurements for `cfsm-next`. The hard
limits come from `docs/DESIGN.md` section 8 and `docs/HISTORY.md`. Write benchmarks must
run against a local Wrangler Worker with a throwaway server ID; they must not target the
live Worker or live D1 database.

## Environment

The current measurements use Node 26, the repository's Go agent, local Wrangler, and
headless Chromium at 1440×900, DPR 2. Page runs start with a fresh browser context and
settle after the lightweight live bootstrap is ready. The full application is
deliberately deferred and is not part of the first-load transfer measurement.

The page harness requires `agent-browser` on `PATH`. The other benches use Node's
built-in `fetch` and `WebSocket` implementations.

## Commands

### Local Worker

```sh
npm run build
npx wrangler dev --local --persist-to .amp/in/orb-backup/wrangler-local --port 8788 --ip 127.0.0.1 --var API_SECRET:local-test-secret --var BENCH_COUNTERS:true
```

### Agent cadence

Build the agent, then run it against the local Worker:

```sh
CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o .amp/in/orb-backup/cfsm-agent ./cmd/cfsm-agent
npm run bench:agent -- http://127.0.0.1:8788 throwaway-local-id local-test-secret --agent .amp/in/orb-backup/cfsm-agent
```

The script measures three cases with the real agent: no browser for 12 seconds, one
subscribed browser for 10 seconds, and a browser opening after the agent is idle. The
idle case reads `/api/bench/counters`; the watched and wake cases count `batchUpdate`
frames from `/api/ws`. The temporary agent config is removed afterwards and the secret
is never printed.

### Page

```sh
node scripts/bench/page.mjs http://127.0.0.1:8788/ --out .amp/in/orb-backup/page-local.json
```

The readable table goes to stderr and JSON goes to stdout. `--out` also writes the JSON
report. Use `--server-name <name>` when the target does not render one of the names in
`test/fixtures.ts`; repeat the option to add names. `--viewport 1440x900x2`,
`--timeout-ms`, and `--settle-ms` are configurable.

### Ingest and Hub load

```sh
throwaway_secret="$(node -e 'console.log(require("node:crypto").randomBytes(16).toString("hex"))')"
node scripts/bench/ingest.mjs http://127.0.0.1:8788 throwaway-local-id "$throwaway_secret" --n 200 --transport both --out .amp/in/orb-backup/ingest.json
node scripts/bench/hub.mjs http://127.0.0.1:8788 throwaway-local-id "$throwaway_secret" --agents 12 --subscribers 4 --interval-ms 1000 --duration-ms 30000 --transport both --out .amp/in/orb-backup/hub.json
```

Use a throwaway ID in a local Worker only. Generate a throwaway secret and pass it
explicitly as shown; never use `CFSM_API_SECRET` or another real credential. The scripts
do not read credentials from the environment and never print the value.

`ingest.mjs --transport http` measures sequential `POST /update` requests after one
excluded warm-up. `--transport ws` connects to `/update`, sends the authenticated first
frame, then sends later frames without repeating the ID or secret. The agent WebSocket
protocol has no required per-report acknowledgement, so the ingest script reports
connection and send latency only; `hub.mjs` measures end-to-end report-to-browser-update
latency.

D1 statements, rows read, rows written, and Durable Object requests are measured only
from the local debug endpoint. The default path is `/api/bench/counters`, configurable
with `--debug-path`. If the endpoint is absent, non-JSON, or exposes no recognized
counters, the result is marked “not measured” with the reason. The harness does not
infer D1 work from timing.

### Storage

```sh
node scripts/bench/storage.mjs
```

This uses an in-memory SQLite database and the real chunk codec to report retained bytes,
rows written per day, the rows the Hub writes to its own storage, and rows read for
long-range queries.

### Budget gate

```sh
node scripts/bench/budget.mjs
node scripts/bench/budget.mjs --browser --url http://127.0.0.1:8788/ --require-all
node scripts/bench/budget.mjs --input measurements.json --require-all
```

The default command is browser-free and is the command used by CI. It runs
`npm run build` when `dist/` is absent, then gzip-compresses the dashboard references in
`dist/assets/manifest.json` at level 9. The build classifies unknown dynamic imports as
dashboard startup work unless they are explicitly deferred or interaction-only, so a
new eager chunk cannot silently bypass the gate. It checks transfer, JS, CSS, font
count, font bytes, and the one-request SSR rule. CLS and long tasks require `--browser`.

`--browser` runs `page.mjs` against the supplied local URL and applies the same limits.
`--require-all` turns missing measurements into failures. To enforce history caps
together with page measurements, supply an input shaped as
`{"page": <page-report>, "history": [{"hours": 1, "points": 600}]}`. The gate reads the
history limits from `docs/HISTORY.md`.

## Metric definitions

| Metric | Definition |
|---|---|
| Compressed transfer | Sum of Resource Timing `encodedBodySize` for the document and all non-`data:` resources. This is compressed body bytes, not headers. Cross-origin responses without `Timing-Allow-Origin` can expose zero; their URLs are listed in `transfer_unmeasured_cross_origin_requests`. |
| Bytes by resource type | The same encoded bytes grouped as document, script, stylesheet, font, image, fetch/XHR, or other. |
| Requests before data | HTML document plus `/api/` fetch/XHR requests started before the first animation frame containing a visible fixture server name. |
| All requests before data | Every Resource Timing request started before that frame, plus the HTML document. |
| DOM nodes | `document.getElementsByTagName('*').length`. |
| TTFB | Document Navigation Timing `responseStart - requestStart`, reported as `ttfb_ms`. |
| Document response end | Document Navigation Timing `responseEnd - requestStart`, reported as `document_response_end_ms`; includes TTFB and document transfer. |
| First paint / FCP | `PerformanceObserver` paint entries. |
| LCP | Final `largest-contentful-paint` entry observed during the settle window. |
| CLS | Maximum layout-shift session window, excluding shifts with `hadRecentInput`. |
| Long tasks | `longtask` entries of at least 50 ms observed through the settle window. |
| Time to first server name | `MutationObserver` time when a configured fixture name becomes visible text. |
| Time to first data paint | The next animation frame after that mutation. |
| Live bootstrap ready | When the client sets `data-cfsm-hydrated` after the lightweight live layer starts. Full application hydration is marked separately by `data-cfsm-full-hydrated`. |
| Ingest percentiles | Nearest-rank percentiles over sequential completed HTTP requests, excluding one warm-up. |
| DO requests / report | Local debug-counter delta divided by attempted reports. |
| D1 statements / report | Local debug-counter delta divided by attempted reports. |
| Browser update latency | Report send time to subscriber `batchUpdate` arrival (or legacy `tick`), per subscriber. |

## Current local results

Measured on 2026-12-07 against a local Wrangler Worker with seeded fixture data and
the real Go agent. No cloud Worker or cloud D1 writes were used.

### First load and realtime

| Metric | Result |
|---|---:|
| Dashboard JS, static build gate | 2.86 KB compressed |
| First-screen JS, including the globe island | 22.58 KB compressed |
| Compressed transfer through the live-bootstrap settle window | 63.24 KB |
| Requests before first data paint | 1 |
| Cumulative layout shift | 0.0001 |
| Long tasks through the settle window | 2, 260 ms total |
| Time to first data paint | 515.5 ms |
| Lightweight live bootstrap ready | 716.5 ms |
| Local Hub report-to-browser-update latency, p50 / p95 | 9.38 / 10.86 ms |
| Firefox initial theme transitions | dark only, before and after full hydration |

The full application hydrates after idle time (at most six seconds) or the first
pointer/keyboard interaction. The globe island starts independently after first paint.

### Backend overhead

| Check | Result |
|---|---|
| Real agent, no browser for 12 s | 1 report, then the server-directed 5-minute idle cadence |
| Real agent, one subscribed browser for 10 s | 5 live updates at the 2 s cadence |
| Hidden browser subscription | server directs a 30-second reporting cadence without closing the socket |
| Browser opens after the agent is idle | first incremental update in 62.83 ms |
| Configuration update | applied once; no repeated config body or MD5 rejection |
| Hibernatable agent socket | authenticated session resumes after a fresh Hub instance restores its attachment |
| Presence | offline transitions are emitted once by a Durable Object alarm, without per-server timers |
| Probe DNS | hostname answers cached for 5 minutes |
| 1,800 samples at 2 s | 360 raw points retained; every sample counted in the minutes |
| Idle notification cron | 2 D1 queries, 0 Hub requests; cron runs every 5 min |
| 1-year history query | 13 monthly rows and 8,760 hourly buckets |
| Concurrent page render check | 20 parallel local requests completed without stream or cross-request errors |
| Isolated R2 binding | put, get, list, and delete passed with byte-for-byte readback |
| Retention defaults | 30 days and 500 MB, configurable in the admin console |
| Size eviction | oldest chunks removed first; deletion stops as soon as the cap is met |

The raw tier decimates to one sample per 10 seconds while live state and rollup
reducers still see every report. An open hour's samples and its closed minutes are each
packed into one row, and a server's open state is written with them. A 2-second
watched server writes about 4,368 rows per day, against 23,040 when every sample and
minute had its own row and its own delete; a 30-second hidden server, whose reports are
written at once, writes about 7,248. A report that follows the previous one by 30
seconds or more is durable before it is acknowledged. Retention runs on the first
maintenance tick after each UTC hour changes and applies the configured age and size
limits. WebSocket batch frames are coalesced for 220 ms.
