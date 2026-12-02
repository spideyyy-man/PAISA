import type { SqlExecutor, SqlValue } from './executor';
import { migrate, schemaVersion } from './migrate';
import { vaultMigrations } from './migrations/vault';

/** Parent tables before children, so inserts satisfy foreign keys even without deferral. vault_meta is per-owner and never copied. */
export const SNAPSHOT_TABLES = [
  'bank_consents', 'accounts', 'account_aliases', 'account_subscriptions', 'payment_sources', 'payment_source_account_mappings', 'categories', 'import_batches',
  'transactions', 'ledger_entries', 'transaction_evidence', 'match_candidates', 'reconciliation_records', 'collection_health', 'app_settings',
  'backup_metadata', 'audit_events',
] as const;

export type Snapshot = { schemaVersion: number; tables: Record<string, Record<string, SqlValue>[]> };

/** Generated columns (accounts.nature) are derived and cannot be inserted. */
async function storedColumns(db: SqlExecutor, table: string): Promise<string[]> {
  const cols = await db.all<{ name: string; hidden: number }>(`PRAGMA table_xinfo(${table})`);
  return cols.filter((c) => c.hidden === 0).map((c) => c.name);
}

/** Every row of every user table, read inside one transaction so the copy is consistent. */
export async function dumpVault(db: SqlExecutor): Promise<Snapshot> {
  return db.transaction(async (tx) => {
    const tables: Snapshot['tables'] = {};
    for (const t of SNAPSHOT_TABLES) {
      const cols = await storedColumns(tx, t);
      // transactions reference themselves (refunds, fees): originals first.
      const order = t === 'transactions' ? 'ORDER BY (refund_of_transaction_id IS NOT NULL OR parent_transaction_id IS NOT NULL), rowid' : 'ORDER BY rowid';
      tables[t] = await tx.all<Record<string, SqlValue>>(`SELECT ${cols.join(', ')} FROM ${t} ${order}`);
    }
    return { schemaVersion: await schemaVersion(tx), tables };
  });
}

/**
 * Builds a vault from a snapshot in an empty database: schema up to the snapshot's version, rows, then any newer
 * migrations. One transaction for the rows; foreign keys are checked before commit. Throws on any mismatch.
 */
export async function loadVault(db: SqlExecutor, snap: Snapshot, ownerUserId: string, now: number): Promise<void> {
  if (!Number.isInteger(snap.schemaVersion) || snap.schemaVersion < 1 || snap.schemaVersion > vaultMigrations.length)
    throw new Error('This backup was made by a newer version of Paisa. Update Paisa, then restore it.');
  await migrate(db, vaultMigrations.slice(0, snap.schemaVersion), () => now);
  await db.transaction(async (tx) => {
    await tx.exec('PRAGMA defer_foreign_keys = ON');
    await tx.run('INSERT INTO vault_meta (id, user_id, created_at) VALUES (1, ?, ?)', [ownerUserId, now]);
    for (const t of SNAPSHOT_TABLES) {
      const rows = snap.tables[t] ?? [];
      if (!rows.length) continue;
      const allowed = new Set(await storedColumns(tx, t));
      for (const row of rows) {
        const cols = Object.keys(row);
        if (cols.some((c) => !allowed.has(c))) throw new Error(`Backup has an unknown column in ${t}`);
        await tx.run(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map((c) => row[c]!));
      }
    }
    const fk = await tx.all('PRAGMA foreign_key_check');
    if (fk.length) throw new Error('The backup is inconsistent (foreign keys). Nothing was restored.');
  });
  await migrate(db, vaultMigrations, () => now);
}

export const rowCounts = (snap: Snapshot): Record<string, number> => Object.fromEntries(SNAPSHOT_TABLES.map((t) => [t, snap.tables[t]?.length ?? 0]));
