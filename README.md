# cfsm-next

A Cloudflare Workers server-monitoring dashboard with a Go reporting agent, live WebSocket updates, and tiered long-term history in D1 and R2.

The frontend is a server-rendered port of the Glyphscape theme. The first response contains the dashboard data; the globe and full application load after first paint.

## What it includes

- Live CPU, memory, disk, network, latency, and loss reporting.
- A public dashboard with optional login-protected detail pages.
- WebSocket updates with hibernatable Durable Object sockets.
- Raw history stored as R2 chunks with D1 indexes, 5-minute and hourly history as D1 chunks.
- Configurable retention defaults of 30 days and 500 MB, evicting the oldest chunks first.
- A static Linux agent with WebSocket and HTTP fallback, systemd/OpenRC installation, and no runtime telemetry.

## Requirements

- Node.js 26 and npm for the Worker and frontend.
- A Cloudflare account with Workers, D1, and R2 for deployment.
- Go 1.27 only when building or changing the agent.

## Local development

```sh
npm ci
npm run build
npx wrangler d1 execute cfsm-next-db --local --file scripts/schema.sql
npx wrangler dev --local --var API_SECRET:local-only-secret
```

Open the local URL printed by Wrangler. The local D1 database starts empty; add a server through `/admin` or seed a row in the local `servers` table before installing an agent.

Run the test suites with:

```sh
npm test
npm run typecheck
cd agent && go test ./...
```

Performance commands and reproducible local benchmarks are documented in [docs/PERF.md](docs/PERF.md). Benchmarks that write data must use a local Wrangler Worker and throwaway IDs, never the production Worker or database.

## Deployment

1. Create a D1 database and an R2 bucket, then update the binding names and IDs in `wrangler.toml`.
2. Apply the schema and configure the ingest secret:

   ```sh
   npx wrangler d1 execute cfsm-next-db --remote --file scripts/schema.sql
   npx wrangler secret put API_SECRET
   ```

3. Build and deploy:

   ```sh
   npm run deploy
   ```

4. Build the agent release binaries and install one on each server. The installer, configuration fields, and service setup are documented in [agent/README.md](agent/README.md).

`API_SECRET` authenticates agent reports and signs admin sessions. Keep it in Wrangler secrets or a local untracked environment file; never commit it. The example `wrangler.toml` contains no secret values.

## Configuration and operations

- [docs/CONTRACT.md](docs/CONTRACT.md): wire protocol, routes, storage contract, and compatibility rules.
- [docs/HISTORY.md](docs/HISTORY.md): history tiers, retention, chunk format, and migration behavior.
- [docs/DESIGN.md](docs/DESIGN.md): frontend ownership, theme-fidelity rules, and performance budgets.
- [docs/PERF.md](docs/PERF.md): local benchmark commands, metric definitions, and current measurements.

The admin console controls site visibility, theme options, server metadata, notification targets, and history retention. Detail pages require an authenticated admin session even when the dashboard is public.

## Agent reporting

The agent keeps a bounded local sample buffer and maintains a WebSocket connection with periodic keepalive. The Hub owns the reporting cadence and sends the next interval with each acknowledgement, so frequency changes do not require an agent deployment:

- **No browser subscription:** batch buffered samples on a five-minute cadence.
- **Connected but hidden page:** report every 30 seconds.
- **Visible page:** report at the configured low-latency cadence.

Opening a detail page or subscribing to a server wakes the agent immediately. The Hub sends cadence hints and watch notifications; the agent remains compatible with HTTP fallback.

## Acknowledgements

This project builds on two open-source projects:

- [CF Server Monitor](https://github.com/huilang-me/CF-Server-Monitor) for the original monitoring protocol, data model, and agent compatibility.
- [Glyphscape](https://github.com/Ethan2258/monitor-theme-Glyphscape) and its [CF Server Monitor port](https://github.com/Sa3ura/cfsm-theme-glyphscape) for the dashboard design and frontend theme.

Their license notices are retained in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [src/render/glyphscape/THIRD_PARTY_NOTICES.md](src/render/glyphscape/THIRD_PARTY_NOTICES.md).
