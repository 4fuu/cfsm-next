# History storage — cfsm-next

The old project keeps one D1 table (`metrics_history`, 53 columns) and rotates it weekly:
`metrics_history` is renamed to `metrics_history_old`, a new table is created, and the
next week drops the old one. A query can therefore only see about two weeks, and the
"long history" points setting only controls how many points are sampled from that
window. There is nowhere for history to live.

This project stores history in three tiers with explicit retention, so a 5-year chart is
possible at a bounded cost.

## Tiers

| Tier | Resolution | Store | Kept | Row/object size |
|---|---|---|---|---|
| Raw | as reported (1–60 s) | D1 `samples` | 48 h | ~1 row per sample |
| 1-minute | 60 s | D1 `rollups` | 30 d | 1 row per server per minute |
| 5-minute | 300 s | D1 `rollups` | 1 y | 1 row per server per 5 min |
| 1-hour | 3600 s | R2 chunk objects | 5 y | 1 object per server per day of hourly buckets |

Capacity check for the current fleet (6 servers, 60 s reporting) on the free plan:

- Raw: 6 × 1,440 = 8,640 rows/day, 48 h → ~17k rows. D1 free limit is 100k rows
  written/day, so raw writes use about 9% of it. If reporting moves to 5 s, raw writes
  rise to 103,680 rows/day, which exceeds the free limit: the Hub then writes raw samples
  at most once per 10 s per server and keeps every sample in its own store for the live
  window. The rollup tiers are unaffected.
- 1-minute: 8,640 rows/day, 30 d → 259k rows.
- 5-minute: 1,728 rows/day, 1 y → 631k rows.
- 1-hour: 144 buckets/day for the fleet → R2 objects of one server-day each, 5 y →
  about 11k objects, a few MB.

## Who writes what

- **The Hub Durable Object** owns the write path. On each accepted sample it updates
  in-memory state, appends to its own SQLite store, and marks the server dirty. Its alarm
  (every 30 s, or sooner when a batch is full) does, in one `db.batch()` per server
  group:
  1. insert the raw samples accumulated since the last tick;
  2. upsert the 1-minute rollup bucket for each dirty server;
  3. upsert the 5-minute rollup bucket when a bucket closes;
  4. every hour, write the closed hour's bucket to the R2 chunk for that server-day and
     delete rows older than each tier's retention, in bounded batches.
- **Nothing writes history on the request path** beyond the Hub's own store.

## Reading

`GET /api/history?id=&hours=` picks the tier by range:

| hours | Tier | Points returned |
|---|---|---|
| ≤ 1 | raw | every sample, capped at 600 |
| ≤ 48 | raw, downsampled | ≤ 600 |
| ≤ 24 | 1-minute rollup | ≤ 1,440 |
| ≤ 720 (30 d) | 1-minute, downsampled to 5-minute | ≤ 8,640 |
| ≤ 8,760 (1 y) | 5-minute rollup | ≤ 105k → downsampled to ≤ 1,200 |
| > 1 y | 1-hour from R2 | ≤ 1,200 |

Every response says which tier it came from (`resolution`) and the bucket step (`step`),
so the UI can label the chart honestly ("5-minute averages").

Downsampling is by bucket aggregation (avg, max, min as appropriate per field), not by
picking every Nth point, so spikes survive: `cpu_max`, `net_in_max`, `ping_*_max` are
kept alongside the averages.

## R2 chunk format

Key: `hist/{server_id}/{yyyy-mm-dd}.bin` — one object per server per UTC day, containing
24 hourly buckets.

Format: a small header followed by fixed-width little-endian records. The exact layout
is the history thread's choice, but it must satisfy:

- Version byte at offset 0, so the format can change.
- A record is fixed width and self-describing by the header's field list, so adding a
  field is a version bump, not a rewrite.
- The object is written once per hour with `put()` (a Class A operation). 6 servers ×
  24 puts/day = 144 Class A operations/day, 4,320/month, well inside R2's 1 million free
  Class A operations.
- Reads use `get()` with an `Range` header where possible. Cache chunk objects in the
  Workers Cache API for 1 hour; they are immutable once their hour has closed.

## Failure behavior

- If an R2 write fails, the hourly buckets stay in D1 `rollups` under a `1h` resolution
  and the chunk is retried on the next hour. Nothing is lost.
- If D1 is unavailable, the Hub keeps samples in its own store (bounded to 10 minutes of
  samples per server) and flushes when D1 returns.
- A read that spans tiers stitches by timestamp and never returns a gap silently: the
  response includes `gaps: [{from, to}]` when a tier has no data for a span.

## Migration from the old project

`scripts/migrate.mjs` (owned by the history thread) imports an existing
`cf-server-monitor-4fu-db`:

1. `servers` rows are copied as-is; `last_sample_ts` and `last_seen_ts` are seeded from
   the newest `metrics_history` row for that server.
2. `metrics_history` and `metrics_history_old` rows are read in pages of 5,000 and
   written into `samples`, then rolled up into the 1-minute and 5-minute tiers.
3. Rows older than 48 hours are not kept raw; they go into the rollups only.
4. The import is idempotent: re-running it inserts nothing new (`INSERT OR IGNORE` on
   `(server_id, ts)`).
5. The old tables are left untouched. Dropping them is a separate, manual step the user
   takes after verifying the new site.
