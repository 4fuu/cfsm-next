// Measures POST /update latency and status codes.
// usage: node scripts/bench/ingest.mjs <base-url> <server-id> <secret> [n]
import { writeFileSync, mkdirSync } from 'node:fs';

const [base, id, secret, nArg] = process.argv.slice(2);
const n = Number(nArg || 200);
if (!base || !id || !secret) {
  console.error('usage: ingest.mjs <base-url> <server-id> <secret> [n]');
  process.exit(2);
}

const metrics = {
  cpu: '12.34', ram_total: '8192', ram_used: '3700', swap_total: '2048', swap_used: '100',
  disk_total: '102400', disk_used: '32000',
  disk: { read_bps: 4096, write_bps: 2048, read_iops: 12, write_iops: 8, await_ms: 1.5, util: 3.2 },
  load_avg: '0.10 0.20 0.30', boot_time: '1700000000000',
  net_rx: '12345678', net_tx: '87654321', net_rx_monthly: '1073741824', net_tx_monthly: '536870912',
  net_in_speed: '1024', net_out_speed: '512', os: 'Ubuntu 22.04', arch: 'x86_64',
  kernel_version: '6.8.0-36-generic', cpu_info: 'Intel(R) Xeon(R) CPU', cpu_cores: '4',
  processes: '256', tcp_conn: '32', udp_conn: '4', ip_v4: '203.0.113.10', ip_v6: '2001:db8::10',
  ping_ct: '23', ping_cu: '25', ping_cm: '30', ping_bd: '40',
  loss_ct: '0', loss_cu: '0', loss_cm: '0', loss_bd: '0',
};
const body = JSON.stringify({ id, secret, metrics });

async function once(headers = {}) {
  const t0 = performance.now();
  const res = await fetch(`${base}/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  });
  await res.arrayBuffer();
  return { code: res.status, ms: performance.now() - t0 };
}

await once();
const codes = new Map();
const times = [];
for (let i = 0; i < n; i++) {
  const r = await once({ 'X-Agent-Version': '1.1.4', 'X-Agent-Config-Schema': '5', 'X-Agent-Config-Md5': 'none' });
  codes.set(r.code, (codes.get(r.code) || 0) + 1);
  times.push(r.ms);
}
times.sort((a, b) => a - b);
const pct = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))];
const report = {
  base, n,
  codes: Object.fromEntries(codes),
  mean_ms: +(times.reduce((a, b) => a + b, 0) / times.length).toFixed(2),
  p50_ms: +pct(0.5).toFixed(2),
  p95_ms: +pct(0.95).toFixed(2),
  p99_ms: +pct(0.99).toFixed(2),
  min_ms: +times[0].toFixed(2),
  max_ms: +times[times.length - 1].toFixed(2),
  request_bytes: body.length,
};
console.log(JSON.stringify(report, null, 2));
if (process.env.BENCH_OUT) {
  mkdirSync(new URL('../../docs/bench/', import.meta.url), { recursive: true });
  writeFileSync(process.env.BENCH_OUT, JSON.stringify(report, null, 2) + '\n');
}
