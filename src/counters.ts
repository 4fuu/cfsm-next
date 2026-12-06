export interface D1Counters {
  statements: number;
  rowsRead: number;
  rowsWritten: number;
}

function trackResult(result: unknown, counters: D1Counters): void {
  if (result === null || typeof result !== 'object' || !('meta' in result)) return;
  const meta = (result as { meta?: Record<string, unknown> }).meta;
  if (!meta) return;
  counters.rowsRead += Number(meta.rows_read ?? 0);
  counters.rowsWritten += Number(meta.rows_written ?? meta.changes ?? 0);
}

function wrapStatement(statement: D1PreparedStatement, counters: D1Counters): D1PreparedStatement {
  return new Proxy(statement, {
    get(target, property) {
      if (property === 'bind') {
        return (...values: unknown[]) => wrapStatement(target.bind(...values), counters);
      }
      if (property === 'run' || property === 'all' || property === 'first' || property === 'raw') {
        return (...args: unknown[]) => {
          counters.statements += 1;
          const result = Reflect.apply(target[property], target, args) as Promise<unknown>;
          return result.then(value => {
            trackResult(value, counters);
            return value;
          });
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function withD1Counters(db: D1Database): { db: D1Database; counters: D1Counters } {
  const counters: D1Counters = { statements: 0, rowsRead: 0, rowsWritten: 0 };
  const counted = new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') {
        return (query: string) => wrapStatement(target.prepare(query), counters);
      }
      if (property === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          counters.statements += statements.length;
          const results = await target.batch(statements);
          for (const result of results) trackResult(result, counters);
          return results;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: counted, counters };
}
