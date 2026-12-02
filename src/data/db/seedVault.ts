import type { SqlExecutor } from './executor';

type Seed = [name: string, icon: string, system?: boolean];

export const EXPENSE_CATEGORIES: Seed[] = [
  ['Food & Dining', 'utensils'], ['Groceries', 'shopping-cart'], ['Transport', 'car'], ['Fuel', 'fuel'], ['Shopping', 'shopping-bag'],
  ['Bills & Utilities', 'receipt'], ['Rent', 'home'], ['Health', 'heart-pulse'], ['Education', 'graduation-cap'], ['Entertainment', 'clapperboard'],
  ['Travel', 'plane'], ['Personal Care', 'sparkles'], ['Gifts & Donations', 'gift'], ['Bank charges', 'landmark', true], ['Uncategorised', 'circle-help', true],
];

export const INCOME_CATEGORIES: Seed[] = [
  ['Salary', 'briefcase'], ['Business', 'building-2'], ['Interest', 'percent'], ['Gifts received', 'hand-coins'], ['Other income', 'wallet'],
  ['Uncategorised income', 'circle-help', true],
];

/** DATABASE_SCHEMA §9. No sample accounts or transactions, ever. */
export async function seedVault(db: SqlExecutor, userId: string, uuid: () => string, now: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.run('INSERT INTO vault_meta (id, user_id, created_at) VALUES (1, ?, ?)', [userId, now]);
    const insert = async (kind: 'expense' | 'income', list: Seed[]) => {
      let order = 0;
      for (const [name, icon, system] of list) {
        await tx.run(
          'INSERT INTO categories (id, name, kind, icon, is_system, display_order, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)',
          [uuid(), name, kind, icon, system ? 1 : 0, order++, now, now],
        );
      }
    };
    await insert('expense', EXPENSE_CATEGORIES);
    await insert('income', INCOME_CATEGORIES);
    const health: [string, number, string][] = [
      ['manual', 1, 'not_applicable'],
      ['csv_import', 1, 'not_applicable'],
      ['account_aggregator', 0, 'unavailable'],
      ['sms', 0, 'unavailable'],
      ['notification', 0, 'unavailable'],
    ];
    for (const [source, enabled, state] of health) {
      await tx.run(
        'INSERT OR IGNORE INTO collection_health (source, enabled, permission_state, events_total, events_failed, updated_at) VALUES (?, ?, ?, 0, 0, ?)',
        [source, enabled, state, now],
      );
    }
  });
}

export class VaultOwnershipError extends Error {
  constructor() {
    super('Vault does not belong to this user');
    this.name = 'VaultOwnershipError';
  }
}

/** Opens a vault: migrations, then the ownership check (SECURITY_MODEL §9.3). */
export async function assertVaultOwner(db: SqlExecutor, userId: string): Promise<void> {
  const meta = await db.get<{ user_id: string }>('SELECT user_id FROM vault_meta WHERE id = 1');
  if (!meta || meta.user_id !== userId) throw new VaultOwnershipError();
}
