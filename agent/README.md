# cfsm-agent

Go 1.27 reporting agent for `cfsm-next`. The Linux binary is static, has no cgo, and uses only the Go standard library.

## Build and test

```sh
go build ./...
go vet ./...
go test ./...
CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o bin/cfsm-agent ./cmd/cfsm-agent
```

The release binary must stay below 8 MiB. The installer expects release assets named `cfsm-agent-linux-<arch>`.

## Run

```sh
cfsm-agent run -config=/etc/cfsm-agent/config.conf
```

Minimum configuration:

```text
SERVER_ID="server-uuid"
SECRET="server-secret"
WORKER_URL="https://status.example/update"
CONNECTION_MODE="auto"
COLLECT_INTERVAL="2"
REPORT_INTERVAL="60"
WSS_REPORT_INTERVAL="2"
RESET_DAY="1"
CONFIG_MD5="none"
```

The agent reads Linux metrics directly from `/proc` and `/sys`. It does not run `uname`, `ping`, `nvidia-smi`, or other metric commands. RAM and disk capacity are MiB; traffic and rates are bytes and bytes/s; boot time is Unix milliseconds.

Public IPv4/IPv6 discovery uses only the configured worker origin at `/cdn-cgi/trace`. There are no external IP-lookup fallbacks, telemetry, or update checks. TCP probes are the default; ICMP requires `CAP_NET_RAW` and reports a timeout when the socket cannot be opened. Probe rounds run concurrently with a three-second hard deadline and never block reporting.

`auto` connects to `/update` with WebSocket and falls back to POST. The first WebSocket frame carries `id` and `secret`; later frames omit them. Every transport sends `X-Agent-Version`, `X-Agent-Config-Schema`, and `X-Agent-Config-Md5`. A `200` form body is range-checked, its MD5 is verified against the body, and the accepted MD5 is persisted. `401`, `403`, and `404` pause both transports for 120 seconds.

Samples are CPU, memory, network and probe points: each one carries the latency and loss measured at its moment, so a report that backfills a quiet period keeps the latency history too. The in-memory ring keeps at most 3,600 samples and drops them only once the Worker has accepted a report, so a report that fails, or a pause after `401`/`403`/`404`, leaves its samples for the next accepted one. That covers ten hours of failed reporting at the ten-second collect interval the Hub asks for by default, two hours at two seconds and one hour at one second. If reporting keeps failing for longer, the ring evicts its oldest samples to keep the newest, and logs how many were dropped when a report is finally accepted. The Hub takes all 3,600 in one report, stores them before it acknowledges, and sends a browser only the newest samples of such a report.

## Install

One-line form:

```sh
curl -fsSL https://raw.githubusercontent.com/4fuu/cfsm-next/main/agent/install.sh | sh -s -- install -id=SERVER_ID -secret=SECRET -url=WORKER_URL
```

For a private repository, authenticate the script download as well as the release download with `GITHUB_TOKEN`.

The installer supports systemd, OpenRC, and a detached no-init fallback. Common upstream flags are accepted, including `-instance`, `-interval`, `-collect_interval`, `-wss_report_interval`, `-ct`, `-cu`, `-cm`, `-bd`/`-bgp`, `-node_1` through `-node_4`, `-interface`, `-reset_day`, `-connection_mode`, `-ping_mode`, `-ping_source`, `-ua`, `-rx_correction`, and `-tx_correction`. Automatic updates are intentionally rejected because runtime network access is limited to the worker and probe targets.

In auto WebSocket mode the Hub owns the reporting cadence. Each acknowledgement carries an absolute `nextWssReportAt` server timestamp; the agent calibrates clock offset and RTT from `serverTime`, converts that timestamp to local time, wakes at it, and lets the newest schedule overwrite any older waiting instruction. A separate `report_now` frame requests one immediate report without changing the cadence; the acknowledgement for that report schedules the next aligned slot. The Hub staggers agents by measured latency and a stable per-server phase, then batches nearby updates before broadcasting them to active browsers. The agent sends a lightweight heartbeat every 30 seconds; the Hub replies with `pong`, so neither side needs a fixed reporting frequency to keep the connection alive. Every report carries `config_schema` and `config_md5`, so a successful configuration update is not repeated on the next frame. Probe hostnames are cached for 5 minutes to avoid repeating DNS lookups on every 5-second round.

```sh
cfsm-agent install -id=SERVER_ID -secret=SECRET -url=WORKER_URL -instance=eth1
cfsm-agent uninstall -instance=eth1
```
