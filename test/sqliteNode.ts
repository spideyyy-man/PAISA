/// <reference types="node" />
import Database from 'better-sqlite3';
import { createExecutor, type SqlExecutor, type SqlValue } from '../src/data/db/executor';
import type { DatabaseOpener } from '../src/application/ports/platform';

const bind = (params: readonly SqlValue[]) => params.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : p));

/** Plain SQLite for tests: same SQL, no encryption (encryption is covered on device). */
export function nodeExecutor(file = ':memory:'): SqlExecutor {
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  return createExecutor({
    exec: async (sql) => {
      db.exec(sql);
    },
    run: async (sql, params) => ({ changes: db.prepare(sql).run(...bind(params)).changes }),
    all: async <T,>(sql: string, params: readonly SqlValue[]) => {
      const stmt = db.prepare(sql);
      return (stmt.reader ? stmt.all(...bind(params)) : (stmt.run(...bind(params)), [])) as T[];
    },
    close: async () => {
      db.close();
    },
  });
}

/** In-memory databases keyed by file name; the key must match on reopen, mimicking SQLCipher. */
export function memoryOpener(): DatabaseOpener & { files: Map<string, { key: string; db: SqlExecutor }> } {
  const files = new Map<string, { key: string; db: SqlExecutor }>();
  return {
    files,
    async open(fileName, keyHex) {
      const existing = files.get(fileName);
      if (existing) {
        if (existing.key !== keyHex) throw new Error('file is not a database');
        return { ...existing.db, close: async () => undefined };
      }
      const db = nodeExecutor();
      files.set(fileName, { key: keyHex, db });
      return { ...db, close: async () => undefined };
    },
    async remove(fileName) {
      files.delete(fileName);
    },
  };
}
