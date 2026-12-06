// The seam between the Hub/router and the history engine.
//
// The exported signatures are fixed by the contract. The history thread fills in the
// bodies (it owns src/storage/ from here) and must not change a signature; if one has to
// change, it reports that instead. Until the implementation lands these are no-ops, so
// the backend compiles and runs locally with an empty history.
import type { HistoryPoint, HistoryResponse, Sample } from '../shared/types.ts';

export interface HistoryEnv {
  DB: D1Database;
  HISTORY: R2Bucket;
}

export interface HistoryWriter {
  /** Load every server's checkpoint into memory. Call once when the Hub starts. */
  restore(): Promise<void>;
  /** Accept samples for a server. In memory only: no D1 write on this path. */
  append(serverId: string, samples: Sample[]): void;
  /**
   * Called from the Hub's 30-second alarm. Rewrites a server's checkpoint row when the
   * last one is older than 10 minutes, writes closed chunk rows at hour and day
   * boundaries, writes R2 objects for closed days and months, and runs retention.
   * Never throws for a transient D1 or R2 failure: it leaves the state in memory and
   * retries on the next tick.
   */
  tick(now: number): Promise<void>;
  /** Points for one server from the open state (the current hour), newest last. */
  openPoints(serverId: string, from: number, to: number): HistoryPoint[];
}

export function createHistoryWriter(_env: HistoryEnv): HistoryWriter {
  return {
    async restore() {},
    append() {},
    async tick() {},
    openPoints() {
      return [];
    },
  };
}

export interface HistoryQuery {
  id: string;
  hours: number;
  now: number;
  /** Open-state points from the Hub, newest last. Omit when the caller has none. */
  open?: HistoryPoint[];
}

/**
 * Reads history for a range, choosing the tier by `hours` as `docs/HISTORY.md` describes,
 * stitching tiers by timestamp, downsampling by bucket aggregation, and reporting
 * `resolution`, `step`, and `gaps`. `query.open` is merged in for the current hour.
 */
export async function queryHistory(_env: HistoryEnv, query: HistoryQuery): Promise<HistoryResponse> {
  const from = query.now - query.hours * 3_600_000;
  return {
    id: query.id,
    hours: query.hours,
    resolution: 'raw',
    step: 60_000,
    points: [],
    gaps: [{ from, to: query.now }],
  };
}

/** Creates the history tables if they are missing. Safe to call on every start. */
export async function ensureHistorySchema(_db: D1Database): Promise<void> {}
