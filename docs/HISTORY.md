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
| Raw | as reported, at most one sample per 10 s | R2 object + D1 `sample_chunks` index row | 48 h | one chunk per server per UTC hour, up to 360 samples |
| 5-minute | 300 s | D1 `rollup_chunks` row, `resolution='5m'` | 1 y | one chunk per server per UTC day, 288 buckets |
| 1-hour | 3600 s | D1 `rollup_chunks` row, `resolution='1h'` | 5 y | one chunk per server per UTC month, up to 744 buckets |

## Where each tier lives

The two stores do what each is good at, and both are in use:

- **R2 holds the raw tier.** It is the bulky one and lives for two days: an hour of
  samples is about 64 KB, and a fleet writes one object per server per hour.
- **D1 holds the two rollup tiers.** They are small and are read for as long as they are
  kept: a day of 5-minute buckets is about 66 KB and a month of hourly buckets about
  170 KB. Long-range charts read whole days and months from D1 in one query, without a
  round trip to R2 for each.
- **D1 holds the index of every chunk**: its server, period, sample count and byte
  length. A raw chunk's row points to its R2 object and carries no bytes.

A deployment without an `HISTORY_BUCKET` binding keeps all three tiers in D1. A rollup
chunk that an earlier version of the Hub stored in R2 is brought into D1 the next time it
is rewritten.

## Global retention limits

The admin settings expose two global limits, defaulting to 30 days and 500 MB:

- `history_retention_days`: a chunk is removed once its day or month ended more than
  this many days ago, even if its tier would keep it longer.
- `history_max_mb`: when the summed chunk bytes exceed this, chunks are removed until the
  total is below the limit.

The size limit gives up what has a coarser copy first, so every span stays readable at
some resolution: the raw chunks, which the 5-minute chunks summarise; then the 5-minute
chunks of months that have their hourly chunk; and only then the rest, oldest first.

The limits run on the first maintenance tick after each UTC hour changes and on the next
maintenance tick after settings are saved. Tier limits remain the fallback for raw,
5-minute, and hourly data. R2 objects are deleted after their D1 index rows.

## Rebuilding a lost day

Once a day the Hub compares each closed day of the last two days with its raw hours. A day
whose 5-minute chunk has fewer buckets than one hour holds, which is what a Hub that lost
its open state left behind, is built again from the raw chunks of the same day, while
those are still stored. One day is rebuilt per tick, oldest first. The raw tier is kept
for two days, so a day can be rebuilt only within two days of its last hour.

## Capacity check

Targets for six servers:

| Measure | Target |
|---|---|
| D1 rows written per day, chunks | ≤ 200 |
| D1 statements per hourly tick, all servers | ≤ 40 |
| D1 rows read per server, 5-year query | ≤ 62 |
| Retained 1-hour D1 size, 5 years | ≤ 60 MiB |
| Hub rows written per day, per server, 2 s watched | ≤ 4,400 |
| Hub rows written per day, per server, 30 s hidden | ≤ 7,300 |
| Samples lost on a Hub restart | at most the last minute of a server reporting faster than once every 30 seconds |

The Workers Free plan allows 100,000 rows written per day per account. Five servers
watched at two seconds write about 22,000 rows per day, so the packing leaves room for
more servers without moving to a paid plan.

## What the Hub keeps while a period is still open

Samples only become chunks once their hour, day or month is over. Until then they are the
Hub's open state, and it lives in the Durable Object's own storage, which is synchronous
and survives the Hub being evicted from memory or redeployed:

| Table | Holds | Until |
|---|---|---|
| `history_open_hours` | every raw-tier sample of an open UTC hour, packed into one row per server-hour | its hour closes |
| `history_open_minute_hours` | every closed minute of an open UTC hour, with its counts, sums and peaks, in one row per server-hour | its day closes |
| `history_open_state` | one row per server: the latest sample, the raw thinning mark and the minute in progress | rewritten with the next write |

A report is accepted into memory. A report that follows the previous one by 30 seconds
or more is written, together with its closed minutes and the server state, before the Hub
acknowledges it, which keeps the idle and hidden cadences durable. Faster reports keep
the Hub awake, so they share the open hour rows and are written at most a minute apart;
a Hub that is evicted in between can lose at most the last minute of their raw tier and
of the minute in progress, and the browser already has the live data it was sent. A
report for a period that has already closed is written at once instead of waiting for
the interval.

The minute buckets see every sample, so a peak between two stored raw samples still
counts toward the 5-minute and hourly maxima.

## Who writes what

- **The Hub Durable Object** owns the write path and calls the history engine in
  `src/storage/`:
  - A report is accepted into memory. A slow report writes at once; faster reports write
    the samples and closed minutes of each open hour and the server's state, at most once
    a minute. No report touches D1 or R2.
  - Its alarm closes what is due. In quiet operation the alarm is set for the next UTC
    hour; it comes sooner when a report is due for its next write, when a server is
    about to turn offline, and for the hourly write of the servers' last-seen times.
  - `writer.tick(now)` from that alarm writes a closed hour's samples to R2 and their D1
    index row, sums a closed day's minutes into its 5-minute chunk, and sums a closed
    month's 5-minute chunks into its hourly chunk. It then applies the retention limits.
- **Samples that arrive after their period closed are added to the closed chunk**, not
  written over it: an agent that could not reach the Hub for a while sends everything it
  sampled since, some of it from hours and days that have closed meanwhile.
- **A report that is sent again is stored once.** An agent keeps its samples until the
  Hub acknowledges the report, so a report whose acknowledgement was lost is sent again
  with newer samples ahead of it; the Hub leaves out the samples it already has.
- **A server deleted in the admin console is forgotten**, with its open rows.

## Reading

`GET /api/history?id=&hours=` picks the tier by range:

| hours | Tier | Points returned |
|---|---|---|
| ≤ 1 | raw, every retained 10 s sample | ≤ 600 |
| ≤ 48 | raw, downsampled by bucket | ≤ 600 |
| ≤ 720 (30 d) | 5-minute rollup, downsampled by bucket | ≤ 1,440 |
| ≤ 2,160 (90 d) | 1-hour rollup, downsampled by bucket | ≤ 1,200 |
| ≤ 8,760 (1 y) | 1-hour rollup, downsampled by bucket | ≤ 1,200 |
| > 1 y | 1-hour rollup, downsampled by bucket | ≤ 1,200 |

The Worker asks the Hub for what it still holds open in the requested range, so the
newest samples appear without waiting for the hour to close, and the current day is read
at five minutes without waiting for the day to close. A month that has no hourly chunk
yet, the current month above all, is summed up from its 5-minute chunks.

Every response says which tier it came from (`resolution`) and the bucket width (`step`),
so the UI can label the chart honestly ("5-minute averages"). Down-sampling is by bucket
aggregation (average and maximum per field), never by picking every Nth point, so spikes
survive. A response includes `gaps: [{from, to}]` when a tier has no data for a span.

The detail page opens on the last 24 hours, `DEFAULT_HISTORY_HOURS`, so it shows the
history that was stored rather than the last few minutes.

## Chunk record format

Applies to `sample_chunks.data` and `rollup_chunks.data`, so one codec serves both:

- Version byte at offset 0, then a header that lists the fields and their offsets and
  widths. A reader that does not know the version refuses the chunk.
- Records are fixed width and little-endian, with a presence bitmap for optional fields.
- Numeric fields are `f32` unless a value needs more range (cumulative counters, sample
  counts, timestamps), in which case `f64` or an unsigned integer. Every one of the eight
  latency probes and their loss values is carried; nothing is dropped for lack of a
  column.
- A chunk is written whole. There is no partial update and no per-bucket upsert, so the
  writer never has to merge with what D1 already holds, except when samples arrive for a
  period that has closed; then the stored chunk is read, merged, and written back once.
  The D1 index row stores the chunk byte length in `bytes` for size-based retention.
- At the bench cadence, an hour of raw samples is about 64 KB, a day of `5m` buckets is
  about 66 KB, and a month of `1h` buckets is about 170 KB.

## 1-hour chunk layout

- One `rollup_chunks` row per server per UTC month, with `resolution = '1h'` and
  `chunk_ts` set to the month start.
- The object contains up to 744 hourly buckets and is written once when the month closes.
- A 5-year read loads the monthly rows in range plus the 5-minute days of the month that
  is still open: about 60 D1 rows per server, regardless of the number of hourly buckets
  decoded.

## Failure behavior

- If an R2 upload or D1 write fails, the open rows stay in the Hub's storage and the next
  tick tries again. Nothing is removed before the chunk that replaces it is written.
- Existing chunks remain readable without R2 only while they live in D1. A row that
  points to R2 requires the `HISTORY_BUCKET` binding; a chunk whose object is missing is
  skipped, so the span it covered reads as a gap instead of failing the whole query.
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

A Hub that still wrote D1 `checkpoints` rows brings over, once, the samples and latest
sample they held for its current servers. Nothing writes that table afterwards.
