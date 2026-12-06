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
| 1-hour | 3600 s | R2 objects | 5 y | daily object with 24 buckets, monthly object with up to 744 |

The 1-minute rollup is the in-memory intermediate between raw samples and the 5-minute
bucket. It is not stored: a range that needs 1-minute points is inside the raw window, and
a longer range is served at 5 minutes or coarser.

## Capacity check

Targets for six servers reporting every 60 s:

| Measure | Target |
|---|---|
| D1 rows written per day | ≤ 1,100 |
| D1 statements per 30 s tick, all servers | ≤ 12 |
| R2 Class A operations per day | ≤ 200 |
| Retained D1 size | ≤ 160 MB |
| Retained R2 size, 5 years | ≤ 150 MB |
| Samples lost on a Hub restart | ≤ 10 minutes |

## Who writes what

- **The Hub Durable Object** owns the write path and calls the history engine in
  `src/storage/`:
  - `writer.append(serverId, samples)` on each accepted report. It updates the open raw
    hour, the 1-minute reducer, and the open `5m` and `1h` day buckets, all in memory.
    Nothing is written.
  - `writer.tick(now)` from the Hub's 30-second alarm. It rewrites the server's
    `checkpoints` row when the last one is older than 10 minutes, writes a closed
    `sample_chunks` row when an hour closes, writes closed `rollup_chunks` rows when a
    day closes, and writes the R2 objects for a closed day and month.
- **No report performs a durable write.** The checkpoint is the only thing that makes the
  Hub restartable; a restart loses at most the checkpoint interval.
- **The retention job** (`writer.tick` at the top of an hour) deletes `sample_chunks`
  rows older than 48 hours, `rollup_chunks` rows with `5m` older than 1 year, R2 objects
  older than 5 years, and each temporary `1h` row once its R2 object is confirmed. Every
  delete is bounded by `chunk_ts` and touches few rows.

## Reading

`GET /api/history?id=&hours=` picks the tier by range:

| hours | Tier | Points returned |
|---|---|---|
| ≤ 1 | raw, every sample | ≤ 600 |
| ≤ 48 | raw, downsampled by bucket | ≤ 600 |
| ≤ 720 (30 d) | 5-minute rollup, downsampled by bucket | ≤ 1,440 |
| ≤ 8,760 (1 y) | 5-minute rollup, downsampled by bucket | ≤ 1,200 |
| > 1 y | 1-hour from R2 | ≤ 1,200 |

A range inside the current hour also reads the Hub's open state, so the newest samples
appear without waiting for the hour to close.

Every response says which tier it came from (`resolution`) and the bucket width (`step`),
so the UI can label the chart honestly ("5-minute averages"). Down-sampling is by bucket
aggregation (average and maximum per field), never by picking every Nth point, so spikes
survive. A response includes `gaps: [{from, to}]` when a tier has no data for a span.

## Chunk record format

Applies to `sample_chunks.data`, `rollup_chunks.data`, `checkpoints.data`, and the R2
objects, so one codec serves all of them:

- Version byte at offset 0, then a header that lists the fields and their offsets and
  widths. A reader that does not know the version refuses the chunk.
- Records are fixed width and little-endian, with a presence bitmap for optional fields.
- Numeric fields are `f32` unless a value needs more range (cumulative counters, sample
  counts, timestamps), in which case `f64` or an unsigned integer. Every one of the eight
  latency probes and their loss values is carried; nothing is dropped for lack of a
  column.
- A chunk is written whole. There is no partial update and no per-bucket upsert, so the
  writer never has to merge with what D1 already holds.
- D1 limits: 2 MB per row. An hour of raw samples at the 10 s cap is about 45 KB; a day
  of `5m` buckets is about 60 KB; a month of `1h` buckets is about 150 KB.

## R2 layout

- `hist/{server_id}/{yyyy-mm-dd}.bin` — 24 hourly buckets for one UTC day, written once
  when the day closes.
- `hist/{server_id}/{yyyy-mm}.bin` — the same records for one UTC month, written once
  when the month closes.
- A read for more than a year prefers the monthly object and falls back to daily objects.
- Objects are immutable once written. Cache them in the Workers Cache API for an hour.
- R2 operations: six servers write 6 daily and 6 monthly objects on the days they close,
  well inside 1 million free Class A operations per month.

## Failure behavior

- If a D1 write fails, the open state stays in the Hub's memory and the next tick retries.
  The checkpoint interval bounds what a second failure can lose.
- If an R2 write fails, the `1h` row stays in `rollup_chunks` and is retried on the next
  hour. It is deleted only after the R2 object is confirmed, which `history_state` tracks
  per server.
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
