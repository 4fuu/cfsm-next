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
project at the same cadence. That moved the main overhead metric the wrong way, so the
design changed to chunks. The numbers below are the targets the history engine must meet;
the bench in `scripts/bench/storage.mjs` is the proof.

## Tiers

| Tier | Resolution | Store | Kept | Chunk |
|---|---|---|---|---|
| Raw | as reported, at most one sample per 10 s | R2 object + D1 `sample_chunks` index | 48 h | one object and index row per server per UTC hour, up to 360 samples |
| 5-minute | 300 s | R2 object + D1 `rollup_chunks` index, `resolution='5m'` | 1 y | one object and index row per server per UTC day, 288 buckets |
| 1-hour | 3600 s | R2 object + D1 `rollup_chunks` index, `resolution='1h'` | 5 y | one object and index row per server per UTC month, up to 744 buckets |

## Global retention limits

The admin settings expose two global limits, defaulting to 30 days and 500 MB:

- `history_retention_days`: chunks older than this are removed even if their tier would
  keep them longer.
- `history_max_mb`: when the summed chunk bytes exceed this, the oldest chunks across
  both tables are removed until the total is below the limit.

The limits run on the first maintenance tick after each UTC hour changes and on the next
maintenance tick after settings are saved. Tier limits remain the fallback for raw,
5-minute, and hourly data. R2 objects are deleted after their D1 index rows.

Closed chunks are immutable and can be stored in R2 through the optional
`HISTORY_BUCKET` binding. D1 keeps the chunk index, checkpoints, and settings, and is the
fallback when the binding is absent.

The 1-minute rollup is the in-memory intermediate between raw samples and the 5-minute
bucket. It is not stored: a range that needs 1-minute points is inside the raw window, and
a longer range is served at 5 minutes or coarser.

## Capacity check

Targets for six servers reporting every 60 s:

| Measure | Target |
|---|---|
| D1 rows written per day | ≤ 1,100 |
| D1 statements per 5 min tick, all servers | ≤ 12 |
| D1 rows read per server, 5-year query | ≤ 62 |
| Retained 1-hour D1 size, 5 years | ≤ 60 MB |
| Samples lost on a Hub restart | ≤ 10 minutes |

## Who writes what

- **The Hub Durable Object** owns the write path and calls the history engine in
  `src/storage/`:
  - `writer.append(serverId, samples)` on each accepted report. Every sample updates the
    live latest value and the 1-minute reducer, but the open raw hour keeps at most one
    sample per 10 seconds. The open `5m` day and `1h` month buckets still see every
    sample, so peaks are not lost. Nothing is written.
  - `writer.tick(now)` from the Hub's 5-minute alarm. It rewrites a server's
    `checkpoints` row only when that server is dirty and the last checkpoint is older
    than 10 minutes. When an hour, day, or month closes, it uploads the immutable chunk
    to R2 and then writes its D1 index row.
- **No report performs a durable write.** The checkpoint is the only thing that makes the
  Hub restartable; a restart loses at most the checkpoint interval.
- **The retention job** (the first `writer.tick` after each UTC hour changes) applies
  the tier limits and the configured global age/size limits. Size eviction walks the
  oldest chunks across both tables until the summed `bytes` is below the cap, then
  deletes the corresponding R2 objects. Every batch is bounded.

## Reading

`GET /api/history?id=&hours=` picks the tier by range:

| hours | Tier | Points returned |
|---|---|---|
| ≤ 1 | raw, every retained 10 s sample | ≤ 600 |
| ≤ 48 | raw, downsampled by bucket | ≤ 600 |
| ≤ 720 (30 d) | 5-minute rollup, downsampled by bucket | ≤ 1,440 |
| ≤ 2,160 (90 d) | 1-hour from monthly R2 chunks, downsampled by bucket | ≤ 1,200 |
| ≤ 8,760 (1 y) | 1-hour from monthly R2 chunks, downsampled by bucket | ≤ 1,200 |
| > 1 y | 1-hour from monthly R2 chunks, downsampled by bucket | ≤ 1,200 |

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
  writer never has to merge with what D1 already holds. The D1 index row stores the
  chunk byte length in `bytes` for size-based retention.
- At the bench cadence, an hour of raw samples is about 64 KB, a day of `5m` buckets is
  about 66 KB, and a month of `1h` buckets is about 170 KB. The raw tier is decimated to
  10 seconds before checkpointing, so a 2-second live feed no longer creates a
  multi-megabyte checkpoint. R2 stores these bytes; D1 stores only the index row.

## 1-hour chunk layout

- One R2 object and one `rollup_chunks` index row per server per UTC month, with
  `resolution = '1h'` and `chunk_ts` set to the month start.
- The object contains up to 744 hourly buckets and is written once when the month closes.
- The open month stays in the Hub's memory and checkpoint, just like the open `5m` day.
- A 5-year read loads the monthly index rows in range plus the checkpoint's open month:
  about 60 D1 rows per server, regardless of the number of hourly buckets decoded.

## Failure behavior

- If an R2 upload or D1 write fails, the open state stays in the Hub's memory and the
  next tick retries. The checkpoint interval bounds what a second failure can lose.
- Existing D1 chunks remain readable without R2. A row that points to R2 requires the
  `HISTORY_BUCKET` binding and fails loudly if the object is missing.
- A read that spans tiers stitches by timestamp and never returns a gap silently.

## Migration from the old project

`scripts/migrate.mjs` imports an existing source D1 database:

1. `servers` rows are copied as-is; `last_sample_ts` and `last_seen_ts` are seeded from
   the newest `metrics_history` row for that server.
2. `metrics_history` and `metrics_history_old` rows are read in pages of 5,000, grouped
   into hour and day chunks, and written as `sample_chunks` and `rollup_chunks` rows.
3. Rows older than 48 hours are not kept raw; they go into the 5-minute rollup only.
4. The import is idempotent: a chunk key that already exists is left alone.
5. The old tables are left untouched. Dropping them is a separate, manual step the user
   takes after verifying the new site.
