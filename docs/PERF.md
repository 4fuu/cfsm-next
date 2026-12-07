# Performance method and results

This document defines the reproducible measurements for `cfsm-next`. The before numbers come from `docs/BASELINE.md`; the hard limits come from `docs/DESIGN.md` section 8 and `docs/HISTORY.md`. The commands documented here do not deploy resources or write to the live Worker or live D1 database; the write benchmarks must be pointed only at a local Worker with a throwaway server ID.

## Environment

Measured on 2026-12-06 in the Amp orb with Node 26.13.1, `agent-browser` 0.38.1, and headless Chromium 158.0.0.0. Page runs use a fresh `agent-browser` session with no restored cookies or storage, a 1440×900 viewport at DPR 2, and a 1,000 ms settle period after hydration completes or timeout. Waiting for hydration prevents a slow module load from being measured as a page with no JavaScript. The viewport is set before navigation. CI pins Node 26 because the repository's existing `node --test test/` command works there; Node 22 can run the typecheck but rejects that directory-style test invocation.

The page harness requires `agent-browser` on `PATH`. It does not add an npm browser dependency. The other benches use Node's built-in `fetch` and `WebSocket` implementations.

## Commands

### Page

```sh
node scripts/bench/page.mjs https://status.4fwu.com/ --out .amp/in/orb-backup/page-live.json
node scripts/bench/page.mjs http://127.0.0.1:8788/ --out .amp/in/orb-backup/page-local.json
```

The readable table goes to stderr and JSON goes to stdout. `--out` also writes the JSON report. Use `--server-name <name>` when the target does not render one of the names in `test/fixtures.ts`; repeat the option to add names. `--viewport 1440x900x2`, `--timeout-ms`, and `--settle-ms` are configurable.

For a local Worker, build first when the branch provides `scripts/build.mjs`, then run `npx wrangler dev --local --port 8788 --ip 127.0.0.1`. The `main` skeleton has no build script and no dashboard, so its `wrangler.toml` assets requirement was satisfied with an empty ignored `dist/` directory solely to start the Worker.

### Ingest

```sh
throwaway_secret="$(node -e 'console.log(require("node:crypto").randomBytes(16).toString("hex"))')"
node scripts/bench/ingest.mjs http://127.0.0.1:8788 throwaway-local-id "$throwaway_secret" --n 200 --transport both --out .amp/in/orb-backup/ingest.json
```

Use a throwaway ID in a local Worker only. Do not point this write benchmark at a real server ID. Generate a throwaway secret and pass it explicitly as shown; never use `CFSM_API_SECRET` or another real credential. The script does not read credentials from the environment and never prints the value.

`--transport http` measures sequential `POST /update` requests after one excluded warm-up. `--transport ws` connects to `/update`, sends the authenticated first frame, then sends later frames without repeating the ID or secret. The agent WebSocket protocol has no required per-report acknowledgement, so the ingest script reports connection and send latency only; `hub.mjs` measures end-to-end report-to-tick latency.

D1 statements, rows read, rows written, and Durable Object requests are measured only from a local debug endpoint. The default path is `/api/bench/counters`, configurable with `--debug-path`. The endpoint may return flat or nested JSON, for example:

```json
{"d1":{"statements":100,"rows_read":20,"rows_written":10},"durableObjects":{"requests":30}}
```

The harness snapshots the counters before and after the measured reports and divides the delta by the report count. If the endpoint is absent, non-JSON, or exposes no recognized counters, the result is marked “not measured” with the reason. The harness does not infer D1 work from timing.

### Hub load

```sh
throwaway_secret="$(node -e 'console.log(require("node:crypto").randomBytes(16).toString("hex"))')"
node scripts/bench/hub.mjs http://127.0.0.1:8788 throwaway-local-id "$throwaway_secret" --agents 12 --subscribers 4 --interval-ms 1000 --duration-ms 30000 --transport both --out .amp/in/orb-backup/hub.json
```

`--transport both` alternates simulated agents between HTTP and WebSocket. Each report carries a unique `net_in_speed` marker. Browser subscribers connect to `/api/ws`, send `{type:"subscribe",scope:"all"}`, and record arrival time when a `tick` contains the marker. Tick latency is measured once per subscriber that observes the report. HTTP latency is measured through response-body completion. WebSocket acknowledgement latency is reported separately when the server sends a frame after a report; it is not assumed by the protocol.

### Budget gate

```sh
node scripts/bench/budget.mjs
node scripts/bench/budget.mjs --browser --url http://127.0.0.1:8788/ --require-all
node scripts/bench/budget.mjs --input measurements.json --require-all
```

The default command is browser-free and is the command used by CI. It runs `npm run build` when a build script exists and `dist/` is absent, then gzip-compresses the dashboard references in `dist/assets/manifest.json` at level 9. The build classifies unknown dynamic imports as dashboard startup work unless they are explicitly deferred or interaction-only, so a new eager chunk cannot silently bypass the gate. Decorative globe and scene assets start after the first-load window and are reported separately as deferred; detail, settings, table, alternate ping layouts, locale, and alternate scene engines remain on-demand. It checks transfer, JS, CSS, font count, and font bytes. If fixture server data is present in the HTML outside script tags, it also checks the one-request SSR rule. CLS and long tasks require `--browser` and are skipped in the default mode.

`--browser` runs `page.mjs` against the supplied local URL and applies the same section 8 limits. `--require-all` turns missing measurements into failures. To enforce history caps together with page measurements, supply an input shaped as `{"page": <page-report>, "history": [{"hours": 1, "points": 600}]}`. The gate reads the history limits from `docs/HISTORY.md` and uses the narrowest documented range that covers the requested hours.

## Metric definitions

| Metric | Definition |
|---|---|
| Compressed transfer | Sum of Resource Timing `encodedBodySize` for the document and all non-`data:` resources. This is compressed body bytes, not headers. Cross-origin responses without `Timing-Allow-Origin` can expose zero; their URLs are listed in `transfer_unmeasured_cross_origin_requests`. |
| Bytes by resource type | The same encoded bytes grouped as document, script, stylesheet, font, image, fetch/XHR, or other. |
| Requests before data | HTML document plus `/api/` fetch/XHR requests started before the first animation frame containing a visible fixture server name. This reproduces the baseline's three-request data chain. |
| All requests before data | Every Resource Timing request started before that frame, plus the HTML document. This is reported separately because the baseline's “3 requests” does not describe all network activity. |
| DOM nodes | `document.getElementsByTagName('*').length`. |
| TTFB | Document Navigation Timing `responseStart - requestStart`, reported as `ttfb_ms`. |
| Document response end | Document Navigation Timing `responseEnd - requestStart`, reported as `document_response_end_ms`; includes TTFB and document transfer. |
| First paint / FCP | `PerformanceObserver` paint entries. |
| LCP | Final `largest-contentful-paint` entry observed during the settle window. |
| CLS | Maximum layout-shift session window, excluding shifts with `hadRecentInput`. |
| Long tasks | `longtask` entries of at least 50 ms observed through the settle window. |
| Time to first server name | `MutationObserver` time when a configured fixture name becomes visible text. |
| Time to first data paint | The next animation frame after that mutation. |
| Hydration complete | When the client sets `data-cfsm-hydrated` after `hydrate()` returns. |
| Ingest percentiles | Nearest-rank percentiles over sequential completed HTTP requests, excluding one warm-up. |
| DO requests / report | Local debug-counter delta divided by attempted reports. |
| D1 statements / report | Local debug-counter delta divided by attempted reports. |
| Browser tick latency | Report send time to subscriber `tick` arrival, per subscriber. |

## Before numbers

From `docs/BASELINE.md` as updated by the coordinating thread:

| Metric | Before |
|---|---:|
| First paint | 220 ms |
| First contentful paint | 548 ms |
| DOM interactive | 126 ms |
| HTML compressed | 556 B |
| Main JS compressed | 134.5 KB |
| Main CSS compressed | 12.5 KB |
| Lazy JS listed | Globe 8.0 KB, pond 17.6 KB, scene 16.7 KB, NodeDetail 15.6 KB |
| Fonts | 23.4 KB, one file |
| Data-chain requests | 3: HTML → `/api/config` → `/api/servers` |
| DOM nodes | 1,147 |
| Estimated request completion for server data | about 930 ms |
| Authenticated ingest status | 200 for all 200 reports |
| Authenticated ingest mean | 54.76 ms |
| Authenticated ingest p50 | 50.38 ms |
| Authenticated ingest p95 | 71.10 ms |
| Authenticated ingest p99 | 91.58 ms |
| Authenticated ingest min / max | 43.75 ms / 239.42 ms |

The listed JS components sum to 192.4 KB. Adding the listed HTML, CSS, font, and compressed `/api/servers` response reaches about 236 KB before `/api/config`, images, and the favicon. `BASELINE.md` does not contain a measured total-transfer row, so the coordinating brief's “about 230 KB” is not treated as a directly reproducible total.

## Measured results

Live values are medians of six sequential cold runs; ranges show the observed minimum and maximum. The JSON reports are written by the commands above to `.amp/in/orb-backup/`.

| Metric | Before | Live median (range) | Local `main` skeleton | Section 8 limit |
|---|---:|---:|---:|---:|
| Compressed transfer | about 230 KB in brief; listed components about 236 KB | 245.33 KB (245.00–248.34) | 58 B | ≤ 60 KB |
| All JS compressed | 192.4 KB from listed components | 199.99 KB | 0 B | ≤ 15 KB |
| Main JS compressed | 134.5 KB | 140.67 KB | 0 B | — |
| CSS compressed | 12.5 KB | 13.32 KB | 0 B | ≤ 8 KB |
| HTML compressed | 556 B | 556 B | 29 B | — |
| Font files | 1 | 1 | 0 | ≤ 2 |
| Font bytes compressed | 23.4 KB | 23.13 KB | 0 B | ≤ 40 KB |
| Data-chain requests before data | 3 | 3 | not measured: no server data | ≤ 1 |
| All requests started before data | not measured | 20 | not measured: no server data | — |
| DOM nodes | 1,147 | 1,146 | 5 | — |
| First paint | 220 ms | 310 ms (236–504) | 152 ms | — |
| First contentful paint | 548 ms | 604 ms (568–656) | 152 ms | — |
| DOM interactive | 126 ms | 230.85 ms | 75.4 ms | — |
| Largest contentful paint | not measured | 1,256 ms | 152 ms | — |
| Cumulative layout shift | not measured | 0.1738 | 0 | < 0.05 |
| Long tasks on load | not measured | 7.5 tasks, 606 ms total (7–8 tasks) | 0 | 0 |
| Time to first server name | not measured with this definition | 1,082.10 ms | not measured: no server name | — |
| Time to first data paint | about 930 ms was request completion, not DOM paint | 1,131.20 ms (1,078.50–1,222.40) | not measured: no server data | — |
| `/api/config` decoded / duration | 979 B / 191 ms | 979 B / 26 ms | not measured: route absent | — |
| `/api/servers` decoded / compressed / duration | 66 KB / 7.1 KB / 124 ms | 36.39 KB / 3.63 KB / 97.2 ms | not measured: route absent | — |

The live transfer figure excludes three cross-origin response bodies that did not expose an encoded size through Resource Timing. The true live total is therefore higher than 245.33 KB.

## After numbers

Measured on 2026-12-07 against the live deployment after the cutover, one cold
run at 1440×900, DPR 2, with `node scripts/bench/page.mjs https://status.4fwu.com/`
and `node scripts/bench/budget.mjs --input <that report>`. The before column is
the live median from the table above.

| Metric | Before | After | Section 8 limit | Status |
|---|---:|---:|---:|---|
| Compressed transfer | 245.33 KB | 102.29 KB | ≤ 90 KB | over by 12.29 KB |
| All JS compressed | 199.99 KB | 62.73 KB | ≤ 50 KB | over by 12.73 KB |
| CSS compressed | 13.32 KB | 0 KB (inlined in the document) | ≤ 15 KB | pass |
| Font bytes compressed | 23.13 KB | 15.91 KB | ≤ 40 KB | pass |
| Data-chain requests before data | 3 | 1 | ≤ 1 | pass |
| All requests started before data | 20 | 5 | — | — |
| DOM nodes | 1,146 | 1,127 | — | — |
| First contentful paint | 604 ms | 712 ms | — | — |
| Largest contentful paint | 1,256 ms | 712 ms | — | — |
| Cumulative layout shift | 0.1738 | 0 | < 0.05 | pass |
| Long tasks on load | 7.5 tasks, 606 ms | 3 tasks, 316 ms | ≤ 2 | over by 1 |
| Time to first server name | 1,082.10 ms | 503.1 ms | — | — |
| Time to first data paint | 1,131.20 ms | 527 ms | — | — |

The static gate on the build reports 59.56 KB of dashboard JS and 87.76 KB of
dashboard transfer; the browser sees more because the page also fetches the
chunks the static graph lists as deferred once the scene starts, and because
the document carries the state and the stylesheet inline.

Ingest and storage were measured on the live Worker on 2026-12-07, after the
cutover, from the same machine as the baseline.

| Metric | Old project | New project | Note |
|---|---:|---:|---|
| `POST /update`, 200 reports, p50 | 50.38 ms | 57.6–58.2 ms | 927-byte payload; the report is forwarded to the Hub and the reply waits for it |
| `POST /update`, p95 / p99 | 71.10 / 91.58 ms | 77.0–83.2 / 92.3–98.0 ms | |
| WebSocket frame to ack, p50 / p95 / p99 | not measured | 40.9 / 43.7 / 45.5 ms | 201 frames; about 40 ms is the round trip from the measuring machine |
| D1 rows written per day | 6,025 on 2026-12-06 (3,649 in `BASELINE.md`) | about 960 | checkpoint writes measured at 718 per day, plus 120 raw chunks, 120 server flushes, 5 rollups |
| D1 rows read per day | 133,270 on 2026-12-06 | about 10,000 | the per-minute notification check reads 7 rows; 1,720 rows were read in the first 1.6 h of 2026-12-07 including the cutover tests |
| Durable Object requests per day | 551 on 2026-12-06 | about 1,870 | 13 requests in a 602 s window; the per-minute notification check reads live state from the Hub |
| Worker requests per day | 2,889 on 2026-12-06 | about 2,300 | 16 requests in the same window, 10 of them one-off fallback reports after a Hub reset |
| Worker and Hub CPU | not measured | 504 ms in 602 s | 29 events |
| Database size | 2.99 MB | 37.9 MB | 48 h of raw samples at up to one per 2 s while a browser was open; the 5-minute tier is 0.5 MB |

### Ingest and Hub

| Metric | Before | Measured | Reason |
|---|---:|---:|---|
| Authenticated HTTP ingest p50 | 50.38 ms | not measured on an implementation | `feat/backend` is not published; the `main` skeleton returns static text for `/update`. |
| Authenticated HTTP ingest p95 | 71.10 ms | not measured on an implementation | Same. |
| Authenticated HTTP ingest p99 | 91.58 ms | not measured on an implementation | Same. |
| Skeleton HTTP harness p50 / p95 / p99 | — | 14.40 / 18.50 / 18.50 ms, 3× `200` | Throwaway-secret harness run; the skeleton does not validate or store a report. |
| WebSocket ingest | not measured | not measured | `/update` on the skeleton does not upgrade to WebSocket. |
| D1 statements / report | not measured | not measured | `/api/bench/counters` is absent; the skeleton returns `text/plain`. |
| D1 rows read / report | not measured | not measured | Same. |
| D1 rows written / report | not measured | not measured | Same. |
| Hub HTTP report p50 / p95 / p99 | — | 15.34 / 18.79 / 18.79 ms, 3 reports | Throwaway-secret skeleton harness run; not an ingest implementation. |
| Hub browser tick latency | not measured | not measured | The skeleton Hub sends `hello` and answers `ping`, but has no subscribe/snapshot/tick data path. |
| Hub DO requests / report | not measured | not measured | Debug counters are absent. |

## Budget verification

The gate was exercised in both directions with the same parser and thresholds:

```sh
node scripts/bench/budget.mjs --input .amp/in/orb-backup/budget-within.json
node scripts/bench/budget.mjs --input .amp/in/orb-backup/budget-over.json
```

The within-budget fixture exited 0 with every supplied page and history check passing. The oversized fixture exited 1 with nine failures: transfer, JS, CSS, requests before data, font files, font bytes, CLS, long tasks, and history points. A real live capture also exited 1 with six failures: transfer, JS, CSS, requests before data, CLS, and long tasks. Font count and font bytes passed.

The default browser-free command exits 0 on the current skeleton because `dist/index.html` is absent; unavailable checks are printed as `SKIP`, not treated as passes. Once a frontend build exists, the same command enforces the static byte budgets in CI.

## Baseline discrepancies

- DOM nodes reproduce within noise: 1,147 before versus 1,146 measured. HTML compressed bytes and `/api/config` decoded bytes also match exactly.
- The main JS bundle is 140.67 KB versus 134.5 KB before, CSS is 13.32 KB versus 12.5 KB, and all JS is 199.99 KB versus 192.4 KB from the listed components. The brief's “about 230 KB” total is not reproduced; the measured known-body total is 245.33 KB and excludes three cross-origin bodies.
- FCP is 604 ms versus 548 ms before. First paint is 310 ms versus 220 ms, and DOM interactive is 230.85 ms versus 126 ms. These are outside the corresponding before numbers in this environment.
- The three-request baseline reproduces only for the HTML/API data chain. Twenty total requests start before the first data paint, so the unqualified wording “requests before any server data is shown” is unsupported unless it explicitly means the data-chain requests.
- The baseline's “about 930 ms” is calculated from `/api/servers` request start plus duration. It is not a DOM measurement. The first visible server name appears at a median 1,082.10 ms and its first data paint at 1,131.20 ms.
- `/api/servers` is now 36.39 KB decoded / 3.63 KB compressed versus 66 KB / 7.1 KB in the baseline, so that payload-size claim is not stable across captures.
- `DESIGN.md` section 8 contains targets, not before measurements. The live legacy page fails six of the eight page-budget checks in the captured run; font file count and font bytes pass. No `DESIGN.md` before-number claim was found to validate.
