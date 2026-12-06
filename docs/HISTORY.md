# History storage — cfsm-next

The old project keeps one D1 table (`metrics_history`, 53 columns) and rotates it weekly:
`metrics_history` is renamed to `metrics_history_old`, a new table is created, and the
next week drops the old one. A query can therefore only see about two weeks, and the
"long history" points setting only controls how many points are sampled from that
window. There is nowhere for history to live.

This project stores history in three tiers with explicit retention, so a 5-year chart is
possible at a bounded cost, and it packs each tier into chunk rows so the number of D1
rows written does not grow with the number of samples.

A first design stored one D1 row per sample and one row per rollup bucket. Its own bench
measured 19,152 D1 rows written per day for six servers, against about 8,640 for the old
project at the same cadence and 2,710–3,649 measured on the account. That moved the main
overhead metric the wrong way, so the design changed to chunks. The numbers below are the
targets the history engine must meet; the bench in `scripts/bench/storage.mjs` is the
proof.

## Tiers

| Tier | Resolution | Store | Kept | Chunk |
|---|---|---|---|---|
| Raw | as reported, at most one sample per 10 s | D1 `sample_chunks` | 48 h | one row per server per UTC hour, up to 360 samples |
| 5-minute | 300 s | D1 `rollup_chunks`, `resolution='5m'` | 1 y | one row per server per UTC day, 288 buckets |
| 1-hour | 3600 s | D1 `rollup_chunks`, `resolution='1h'` | 5 y | one row per server per UTC month, up to 744 buckets |

The 1-hour tier lives in D1 because the deployment account has R2 disabled: the R2 API
returns 403 code 10042 ("Please enable R2 through the Cloudflare Dashboard"), and there
is no API route to enable it. A Worker that declares an R2 binding therefore cannot be
deployed to that account. Monthly D1 chunks keep the same bounded row and read costs
without requiring a second storage product.

The 1-minute rollup is the in-memory intermediate between raw samples and the 5-minute
bucket. It is not stored: a range that needs 1-minute points is inside the raw window, and
a longer range is served at 5 minutes or coarser.

## Capacity check

Targets for six servers reporting every 60 s:

| Measure | Target |
|---|---|
| D1 rows written per day | ≤ 1,100 |
| D1 statements per 30 s tick, all servers | ≤ 12 |
| D1 rows read per server, 5-year query | ≤ 62 |
| Retained 1-hour D1 size, 5 years | ≤ 60 MB |
| Samples lost on a Hub restart | ≤ 10 minutes |

## Who writes what

- **The Hub Durable Object** owns the write path and calls the history engine in
  `src/storage/`:
  - `writer.append(serverId, samples)` on each accepted report. It updates the open raw
    hour, the 1-minute reducer, the open `5m` day buckets, and the open `1h` month
    buckets, all in memory. Nothing is written.
  - `writer.tick(now)` from the Hub's 30-second alarm. It rewrites the server's
    `checkpoints` row when the last one is older than 10 minutes, writes a closed
    `sample_chunks` row when an hour closes, writes a closed `5m` row when a day closes,
    and writes one `1h` row when a UTC month closes.
- **No report performs a durable write.** The checkpoint is the only thing that makes the
  Hub restartable; a restart loses at most the checkpoint interval.
- **The retention job** (`writer.tick` at the top of an hour) deletes `sample_chunks`
  rows older than 48 hours, `rollup_chunks` rows with `5m` older than 1 year, and
  `rollup_chunks` rows with `1h` older than 5 years. Every delete is bounded by
  `chunk_ts` and touches few rows.

## Reading

`GET /api/history?id=&hours=` picks the tier by range:

| hours | Tier | Points returned |
|---|---|---|
| ≤ 1 | raw, every sample | ≤ 600 |
| ≤ 48 | raw, downsampled by bucket | ≤ 600 |
| ≤ 720 (30 d) | 5-minute rollup, downsampled by bucket | ≤ 1,440 |
| ≤ 8,760 (1 y) | 5-minute rollup, downsampled by bucket | ≤ 1,200 |
| > 1 y | 1-hour from monthly D1 rows | ≤ 1,200 |

A range inside the current hour also reads the Hub's open state, so the newest samples
appear without waiting for the hour to close.

Every response says which tier it came from (`resolution`) and the bucket width (`step`),
so the UI can label the chart honestly ("5-minute averages"). Down-sampling is by bucket
aggregation (average and maximum per field), never by picking every Nth point, so spikes
survive. A response includes `gaps: [{from, to}]` when a tier has no data for a span.

## Chunk record format

Applies to `sample_chunks.data`, `rollup_chunks.data`, and `checkpoints.data`, so one
codec serves all of them:

- Version byte at offset 0, then a header that lists the fields and their offsets and
  widths. A reader that does not know the version refuses the chunk.
- Records are fixed width and little-endian, with a presence bitmap for optional fields.
- Numeric fields are `f32` unless a value needs more range (cumulative counters, sample
  counts, timestamps), in which case `f64` or an unsigned integer. Every one of the eight
  latency probes and their loss values is carried; nothing is dropped for lack of a
  column.
- A chunk is written whole. There is no partial update and no per-bucket upsert, so the
  writer never has to merge with what D1 already holds.
- D1 limits: 2 MB per row. At the bench cadence, an hour of raw samples is about 14 KB,
  a day of `5m` buckets is about 66 KB, and a month of `1h` buckets is about 170 KB.

## 1-hour D1 layout

- One `rollup_chunks` row per server per UTC month, with `resolution = '1h'` and
  `chunk_ts` set to the month start.
- The row contains up to 744 hourly buckets and is written once when the month closes.
- The open month stays in the Hub's memory and checkpoint, just like the open `5m` day.
- A 5-year read loads the monthly rows in range plus the checkpoint's open month: about
  60 D1 rows per server, regardless of the number of hourly buckets decoded.

## Failure behavior

- If a D1 write fails, the open state stays in the Hub's memory and the next tick retries.
  The checkpoint interval bounds what a second failure can lose.
- A read that spans tiers stitches by timestamp and never returns a gap silently.

## Migration from the old project

`scripts/migrate.mjs` imports an existing `cf-server-monitor-4fu-db`:

1. `servers` rows are copied as-is; `last_sample_ts` and `last_seen_ts` are seeded from
   the newest `metrics_history` row for that server.
2. `metrics_history` and `metrics_history_old` rows are read in pages of 5,000, grouped
   into hour and day chunks, and written as `sample_chunks` and `rollup_chunks` rows.
3. Rows older than 48 hours are not kept raw; they go into the 5-minute rollup only.
4. The import is idempotent: a chunk key that already exists is left alone.
5. The old tables are left untouched. Dropping them is a separate, manual step the user
   takes after verifying the new site.
