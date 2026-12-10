import { DatabaseSync } from 'node:sqlite';
import type { OpenStore } from '../src/storage/open.ts';

/** The Hub's own SQLite storage, as workerd provides it, over an in-memory database. */
export class ObjectStorage implements OpenStore {
  readonly db = new DatabaseSync(':memory:');

  rows(sql: string, ...params: (string | number | null | Uint8Array)[]): Record<string, unknown>[] {
    const statement = this.db.prepare(sql);
    if (/^\s*(CREATE|INSERT|UPDATE|DELETE|DROP)/i.test(sql)) {
      statement.run(...params);
      return [];
    }
    return statement.all(...params) as Record<string, unknown>[];
  }

  transaction<T>(closure: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = closure();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
