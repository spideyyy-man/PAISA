import type { SqlExecutor } from './executor';

export type Migration = { version: number; name: string; sql: string };

export class DatabaseIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseIntegrityError';
  }
}

/** Applies pending forward-only migrations, each in its own transaction, verifying integrity before and after (DATABASE_SCHEMA §8). */
export async function migrate(db: SqlExecutor, migrations: readonly Migration[], now: () => number): Promise<number[]> {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  ordered.forEach((m, i) => {
    if (m.version !== i + 1) throw new DatabaseIntegrityError(`Migration versions must be 1..n without gaps (found ${m.version} at ${i + 1})`);
  });

  const hasTable = await db.get<{ n: number }>(
    "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  );
  const userVer = await schemaVersion(db);
  let current = 0;

  if (hasTable?.n) {
    const appliedRows = await db.all<{ version: number; name: string }>('SELECT version, name FROM schema_migrations ORDER BY version ASC');
    current = appliedRows.length ? appliedRows[appliedRows.length - 1]!.version : 0;
    if (userVer !== current) {
      throw new DatabaseIntegrityError(`Database schema user_version (${userVer}) disagrees with schema_migrations (${current}).`);
    }
    if (appliedRows.length > ordered.length) {
      throw new DatabaseIntegrityError(`Database schema version (${current}) is newer than supported version (${ordered.length}).`);
    }
    appliedRows.forEach((row, i) => {
      const expected = ordered[i]!;
      if (row.version !== expected.version || row.name !== expected.name) {
        throw new DatabaseIntegrityError(`Database migration history mismatch at version ${expected.version} (expected ${expected.name}, found ${row.version}:${row.name}).`);
      }
    });
  } else if (userVer !== 0) {
    throw new DatabaseIntegrityError(`Database has user_version ${userVer} without schema_migrations table.`);
  }

  const applied: number[] = [];
  for (const m of ordered) {
    if (m.version <= current) continue;
    // SQLite ignores PRAGMA foreign_keys = OFF inside a transaction; toggle it outside for table rebuilds.
    await db.exec('PRAGMA foreign_keys = OFF');
    try {
      await db.transaction(async (tx) => {
        await tx.exec(m.sql);
        await tx.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)', [m.version, m.name, now()]);
        await tx.exec(`PRAGMA user_version = ${m.version}`);
      });
    } finally {
      await db.exec('PRAGMA foreign_keys = ON');
    }
    applied.push(m.version);
  }
  if (applied.length) {
    const fk = await db.all('PRAGMA foreign_key_check');
    if (fk.length) throw new DatabaseIntegrityError('Foreign key check failed after migration');
    const qc = await db.get<{ quick_check: string }>('PRAGMA quick_check(1)');
    if (qc && qc.quick_check !== 'ok') throw new DatabaseIntegrityError(`SQLite quick_check failed after migration: ${qc.quick_check}`);
  }
  return applied;
}

export async function schemaVersion(db: SqlExecutor): Promise<number> {
  return (await db.get<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0;
}
