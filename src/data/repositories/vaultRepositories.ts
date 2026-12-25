import type { Account, AccountBalance, AccountKind, BankBalanceType, ConnectionState } from '../../domain/accounts/account';
import type { EpochMs, LocalDate } from '../../domain/dates/localDate';
import { assertPaise, type Paise } from '../../domain/money/paise';
import type {
  AccountRepository,
  AuditRepository,
  BankConsent,
  BankConsentRepository,
  Category,
  CategoryKind,
  CategoryRepository,
  CollectionHealth,
  CollectionRepository,
  CollectionSource,
  PaymentSource,
  PaymentSourceMapping,
  PaymentSourceRepository,
  ReviewRepository,
  SettingsRepository,
  UnitOfWork,
  VaultRepositories,
} from '../../application/ports/repositories';
import type { AccountBankBalancePatch, AccountConnectionPatch, ConsentStatus } from '../../application/ports/connectivity';
import type { SqlExecutor } from '../db/executor';
import { SqlImportRepository, SqlReconciliationRepository } from './importRepositories';
import { SqlTransactionRepository } from './transactionRepository';

type AccountRow = {
  id: string; name: string; institution: string | null; kind: AccountKind; last4: string | null;
  opening_balance_paise: number; opening_balance_date: string; display_order: number;
  connection_state: ConnectionState; connection_provider: string | null; connection_consent_id: string | null;
  connection_external_account_id: string | null; connection_last_sync_at: number | null; connection_error: string | null;
  bank_balance_paise: number | null; bank_balance_type: BankBalanceType | null; bank_balance_source: string | null;
  bank_balance_at: number | null; available_credit_paise: number | null;
  archived_at: number | null; created_at: number; updated_at: number;
};

const toAccount = (r: AccountRow): Account => ({
  id: r.id,
  name: r.name,
  institution: r.institution,
  kind: r.kind,
  last4: r.last4,
  currency: 'INR',
  openingBalance: r.opening_balance_paise as Paise,
  openingBalanceDate: r.opening_balance_date as LocalDate,
  connectionState: r.connection_state ?? 'manually_tracked',
  connectionProvider: r.connection_provider ?? null,
  connectionConsentId: r.connection_consent_id ?? null,
  connectionExternalAccountId: r.connection_external_account_id ?? null,
  connectionLastSyncAt: r.connection_last_sync_at ?? null,
  connectionError: r.connection_error ?? null,
  bankBalance: r.bank_balance_paise as Paise | null,
  bankBalanceType: r.bank_balance_type ?? null,
  bankBalanceSource: r.bank_balance_source ?? null,
  bankBalanceAt: r.bank_balance_at ?? null,
  availableCredit: r.available_credit_paise as Paise | null,
  displayOrder: r.display_order,
  archivedAt: r.archived_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export class SqlAccountRepository implements AccountRepository {
  constructor(private db: SqlExecutor) {}

  async list(opts: { includeArchived?: boolean } = {}) {
    const rows = await this.db.all<AccountRow>(
      `SELECT * FROM accounts ${opts.includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY archived_at IS NOT NULL, display_order, created_at`,
    );
    return rows.map(toAccount);
  }

  async findById(id: string) {
    const r = await this.db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', [id]);
    return r ? toAccount(r) : null;
  }

  /** `last4` may be only the last 3 digits: some banks print no more than that. */
  async findByLast4(last4: string) {
    const rows = await this.db.all<AccountRow>('SELECT * FROM accounts WHERE substr(last4, -?) = ? AND archived_at IS NULL', [last4.length, last4]);
    return rows.map(toAccount);
  }

  async findByAlias(aliasType: 'masked_number' | 'vpa' | 'sender_id' | 'statement_name' | 'other', valueNormalized: string) {
    const r = await this.db.get<AccountRow>(
      'SELECT a.* FROM accounts a JOIN account_aliases al ON al.account_id = a.id WHERE al.alias_type = ? AND al.value_normalized = ? AND a.archived_at IS NULL',
      [aliasType, valueNormalized.trim().toLowerCase()],
    );
    return r ? toAccount(r) : null;
  }

  async addAlias(accountId: string, aliasType: 'masked_number' | 'vpa' | 'sender_id' | 'statement_name' | 'other', valueNormalized: string, id: string, now: EpochMs) {
    await this.db.run(
      'INSERT OR IGNORE INTO account_aliases (id, account_id, alias_type, value_normalized, created_at) VALUES (?, ?, ?, ?, ?)',
      [id, accountId, aliasType, valueNormalized.trim().toLowerCase(), now],
    );
  }

  async insert(a: Account) {
    await this.db.run(
      `INSERT INTO accounts (id, name, institution, kind, last4, currency, opening_balance_paise, opening_balance_date,
         connection_state, connection_provider, connection_consent_id, connection_external_account_id, connection_last_sync_at, connection_error,
         bank_balance_paise, bank_balance_type, bank_balance_source, bank_balance_at, available_credit_paise,
         display_order, archived_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [
        a.id, a.name, a.institution, a.kind, a.last4, a.openingBalance, a.openingBalanceDate,
        a.connectionState, a.connectionProvider, a.connectionConsentId, a.connectionExternalAccountId, a.connectionLastSyncAt, a.connectionError,
        a.bankBalance, a.bankBalanceType, a.bankBalanceSource, a.bankBalanceAt, a.availableCredit,
        a.displayOrder, a.createdAt, a.updatedAt,
      ],
    );
  }

  async update(id: string, p: Pick<Account, 'name' | 'institution' | 'last4' | 'updatedAt'>) {
    await this.db.run('UPDATE accounts SET name = ?, institution = ?, last4 = ?, updated_at = ? WHERE id = ?', [p.name, p.institution, p.last4, p.updatedAt, id]);
  }

  async updateConnection(id: string, p: AccountConnectionPatch, now: EpochMs) {
    await this.db.run(
      `UPDATE accounts SET connection_state = ?, connection_provider = ?, connection_consent_id = ?, connection_external_account_id = ?,
         connection_last_sync_at = ?, connection_error = ?, updated_at = ? WHERE id = ?`,
      [p.connectionState, p.connectionProvider, p.connectionConsentId, p.connectionExternalAccountId, p.connectionLastSyncAt, p.connectionError, now, id],
    );
  }

  async updateBankBalance(id: string, p: AccountBankBalancePatch, now: EpochMs) {
    await this.db.run(
      `UPDATE accounts SET bank_balance_paise = ?, bank_balance_type = ?, bank_balance_source = ?, bank_balance_at = ?,
         available_credit_paise = COALESCE(?, available_credit_paise), updated_at = ? WHERE id = ?`,
      [p.bankBalance, p.bankBalanceType, p.bankBalanceSource, p.bankBalanceAt, p.availableCredit ?? null, now, id],
    );
  }

  async setArchived(id: string, archivedAt: EpochMs | null, now: EpochMs) {
    await this.db.run('UPDATE accounts SET archived_at = ?, updated_at = ? WHERE id = ?', [archivedAt, now, id]);
  }

  async nameTaken(name: string, exceptId?: string) {
    const r = await this.db.get<{ n: number }>(
      'SELECT count(*) AS n FROM accounts WHERE lower(name) = lower(?) AND archived_at IS NULL AND id <> ?',
      [name.trim(), exceptId ?? ''],
    );
    return (r?.n ?? 0) > 0;
  }

  async openingCorrections(accountId: string): Promise<Paise> {
    const r = await this.db.get<{ n: number }>(
      `SELECT COALESCE(SUM(le.amount_paise), 0) AS n FROM ledger_entries le JOIN transactions t ON t.id = le.transaction_id
        WHERE le.account_id = ? AND t.adjustment_reason = 'opening_balance_correction' AND t.status = 'completed' AND t.deleted_at IS NULL`,
      [accountId],
    );
    return (r?.n ?? 0) as Paise;
  }

  /** FINANCIAL_RULES §2.1, computed in SQL. `asOf` limits postings to that local date (reconciliation). */
  async balances(asOf?: LocalDate): Promise<AccountBalance[]> {
    const rows = await this.db.all<{ id: string; calculated: number; pending: number }>(
      `SELECT a.id,
              a.opening_balance_paise + COALESCE(SUM(CASE WHEN t.status = 'completed' AND t.occurred_local_date >= a.opening_balance_date THEN le.amount_paise END), 0) AS calculated,
              COALESCE(SUM(CASE WHEN t.status = 'pending' THEN le.amount_paise END), 0) AS pending
         FROM accounts a
         LEFT JOIN ledger_entries le ON le.account_id = a.id
         LEFT JOIN transactions t ON t.id = le.transaction_id AND t.deleted_at IS NULL ${asOf ? 'AND t.occurred_local_date <= ?' : ''}
        GROUP BY a.id`,
      asOf ? [asOf] : [],
    );
    return rows.map((r) => ({ accountId: r.id, calculated: assertPaise(r.calculated), pending: assertPaise(r.pending) }));
  }
}

type CategoryRow = { id: string; name: string; kind: CategoryKind; icon: string; is_system: number; display_order: number; archived_at: number | null };
const toCategory = (r: CategoryRow): Category => ({
  id: r.id, name: r.name, kind: r.kind, icon: r.icon, isSystem: r.is_system === 1, displayOrder: r.display_order, archivedAt: r.archived_at,
});

export class SqlCategoryRepository implements CategoryRepository {
  constructor(private db: SqlExecutor) {}

  async list(opts: { kind?: CategoryKind; includeArchived?: boolean } = {}) {
    const where: string[] = [];
    const params: string[] = [];
    if (!opts.includeArchived) where.push('archived_at IS NULL');
    if (opts.kind) {
      where.push('kind = ?');
      params.push(opts.kind);
    }
    const rows = await this.db.all<CategoryRow>(
      `SELECT * FROM categories ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY kind, is_system, display_order, name`,
      params,
    );
    return rows.map(toCategory);
  }

  async findById(id: string) {
    const r = await this.db.get<CategoryRow>('SELECT * FROM categories WHERE id = ?', [id]);
    return r ? toCategory(r) : null;
  }

  async insert(c: Category, now: EpochMs) {
    await this.db.run(
      'INSERT INTO categories (id, name, kind, icon, is_system, display_order, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)',
      [c.id, c.name, c.kind, c.icon, c.isSystem ? 1 : 0, c.displayOrder, now, now],
    );
  }

  async update(id: string, p: Pick<Category, 'name' | 'icon'>, now: EpochMs) {
    await this.db.run('UPDATE categories SET name = ?, icon = ?, updated_at = ? WHERE id = ?', [p.name, p.icon, now, id]);
  }

  async setArchived(id: string, archivedAt: EpochMs | null, now: EpochMs) {
    await this.db.run('UPDATE categories SET archived_at = ?, updated_at = ? WHERE id = ?', [archivedAt, now, id]);
  }

  async nameTaken(kind: CategoryKind, name: string, exceptId?: string) {
    const r = await this.db.get<{ n: number }>(
      'SELECT count(*) AS n FROM categories WHERE kind = ? AND lower(name) = lower(?) AND archived_at IS NULL AND id <> ?',
      [kind, name.trim(), exceptId ?? ''],
    );
    return (r?.n ?? 0) > 0;
  }

  async findSystem(kind: CategoryKind, name: string) {
    // Older versions let people rename built-in rows; their seeded order still tells them apart (Bank charges comes before Uncategorised).
    const r = await this.db.get<CategoryRow>(
      `SELECT * FROM categories WHERE kind = ? AND is_system = 1
        ORDER BY (name = ?) DESC, CASE WHEN ? = 'Bank charges' THEN display_order ELSE -display_order END LIMIT 1`,
      [kind, name, name],
    );
    return r ? toCategory(r) : null;
  }
}

export class SqlPaymentSourceRepository implements PaymentSourceRepository {
  constructor(private db: SqlExecutor) {}

  async list(): Promise<PaymentSource[]> {
    const sources = await this.db.all<{ id: string; name: string; kind: PaymentSource['kind']; package_name: string | null; last_used_at: number | null; archived_at: number | null }>(
      'SELECT id, name, kind, package_name, last_used_at, archived_at FROM payment_sources WHERE archived_at IS NULL ORDER BY created_at',
    );
    const maps = await this.db.all<{ payment_source_id: string; account_id: string; is_default: number; vpa: string | null; confidence: number; learned_from_evidence: number; confirmed_by_user_at: number | null }>(
      'SELECT payment_source_id, account_id, is_default, vpa, confidence, learned_from_evidence, confirmed_by_user_at FROM payment_source_account_mappings WHERE removed_at IS NULL ORDER BY created_at',
    );
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      packageName: s.package_name,
      lastUsedAt: s.last_used_at,
      archivedAt: s.archived_at,
      mappings: maps
        .filter((m) => m.payment_source_id === s.id)
        .map((m) => ({
          accountId: m.account_id,
          isDefault: m.is_default === 1,
          vpa: m.vpa,
          confidence: m.confidence,
          learnedFromEvidence: m.learned_from_evidence === 1,
          confirmedByUserAt: m.confirmed_by_user_at,
        })),
    }));
  }

  async findByNameOrPackage(name: string, packageName?: string | null): Promise<PaymentSource | null> {
    const all = await this.list();
    const pkg = packageName?.trim().toLowerCase();
    if (pkg) {
      const byPkg = all.find((s) => s.packageName?.toLowerCase() === pkg);
      if (byPkg) return byPkg;
    }
    const nm = name.trim().toLowerCase();
    return all.find((s) => s.name.toLowerCase() === nm) ?? null;
  }

  async insert(s: Omit<PaymentSource, 'mappings'>, now: EpochMs) {
    await this.db.run(
      'INSERT INTO payment_sources (id, name, kind, package_name, last_used_at, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
      [s.id, s.name, s.kind, s.packageName ?? null, s.lastUsedAt ?? null, now, now],
    );
  }

  async update(id: string, patch: Pick<PaymentSource, 'name' | 'kind'>, now: EpochMs) {
    await this.db.run('UPDATE payment_sources SET name = ?, kind = ?, updated_at = ? WHERE id = ?', [patch.name, patch.kind, now, id]);
  }

  async setMappings(sourceId: string, mappings: PaymentSource['mappings'], ids: () => string, now: EpochMs) {
    await this.db.run('UPDATE payment_source_account_mappings SET removed_at = ? WHERE payment_source_id = ? AND removed_at IS NULL', [now, sourceId]);
    for (const m of mappings) {
      await this.db.run(
        `INSERT INTO payment_source_account_mappings (id, payment_source_id, account_id, vpa, is_default, confidence, learned_from_evidence, confirmed_by_user_at, removed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        [ids(), sourceId, m.accountId, m.vpa, m.isDefault ? 1 : 0, m.confidence ?? 100, m.learnedFromEvidence ? 1 : 0, m.confirmedByUserAt ?? now, now],
      );
    }
  }

  async upsertMapping(sourceId: string, m: PaymentSourceMapping, id: string, now: EpochMs) {
    const existing = await this.db.get<{ id: string }>(
      'SELECT id FROM payment_source_account_mappings WHERE payment_source_id = ? AND account_id = ? AND removed_at IS NULL',
      [sourceId, m.accountId],
    );
    if (existing) {
      await this.db.run(
        'UPDATE payment_source_account_mappings SET vpa = COALESCE(?, vpa), confidence = MAX(confidence, ?), confirmed_by_user_at = COALESCE(?, confirmed_by_user_at) WHERE id = ?',
        [m.vpa, m.confidence ?? 80, m.confirmedByUserAt ?? null, existing.id],
      );
    } else {
      await this.db.run(
        `INSERT INTO payment_source_account_mappings (id, payment_source_id, account_id, vpa, is_default, confidence, learned_from_evidence, confirmed_by_user_at, removed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        [id, sourceId, m.accountId, m.vpa, m.isDefault ? 1 : 0, m.confidence ?? 80, m.learnedFromEvidence ? 1 : 0, m.confirmedByUserAt ?? null, now],
      );
    }
    await this.db.run('UPDATE payment_sources SET last_used_at = ?, updated_at = ? WHERE id = ?', [now, now, sourceId]);
  }

  async setArchived(id: string, archivedAt: EpochMs | null, now: EpochMs) {
    await this.db.run('UPDATE payment_sources SET archived_at = ?, updated_at = ? WHERE id = ?', [archivedAt, now, id]);
  }
}

export class SqlAuditRepository implements AuditRepository {
  constructor(private db: SqlExecutor) {}

  async record(e: Parameters<AuditRepository['record']>[0]) {
    await this.db.run(
      'INSERT INTO audit_events (id, entity_type, entity_id, action, before_json, after_json, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [e.id, e.entityType, e.entityId, e.action, e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after), e.reason ?? null, e.at],
    );
  }

  async forEntity(entityType: string, entityId: string) {
    const rows = await this.db.all<{ action: never; reason: string | null; created_at: number; before_json: string | null; after_json: string | null }>(
      'SELECT action, reason, created_at, before_json, after_json FROM audit_events WHERE entity_type = ? AND entity_id = ? ORDER BY created_at, rowid',
      [entityType, entityId],
    );
    return rows.map((r) => ({
      action: r.action, reason: r.reason, at: r.created_at,
      before: r.before_json ? JSON.parse(r.before_json) : null, after: r.after_json ? JSON.parse(r.after_json) : null,
    }));
  }
}

export class SqlSettingsRepository implements SettingsRepository {
  constructor(private db: SqlExecutor, private table: 'app_settings' | 'device_settings' = 'app_settings') {}

  async get<T>(key: string): Promise<T | null> {
    const r = await this.db.get<{ value: string }>(`SELECT value FROM ${this.table} WHERE key = ?`, [key]);
    return r ? (JSON.parse(r.value) as T) : null;
  }

  async set(key: string, value: unknown, now: EpochMs) {
    await this.db.run(
      `INSERT INTO ${this.table} (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), now],
    );
  }
}

type HealthRow = {
  source: CollectionSource; enabled: number; permission_state: CollectionHealth['permissionState']; last_event_at: number | null;
  last_success_at: number | null; last_error_at: number | null; last_error_message: string | null; events_total: number; events_failed: number;
};

export class SqlCollectionRepository implements CollectionRepository {
  constructor(private db: SqlExecutor) {}

  async list(): Promise<CollectionHealth[]> {
    const rows = await this.db.all<HealthRow>(
      "SELECT * FROM collection_health ORDER BY CASE source WHEN 'manual' THEN 0 WHEN 'csv_import' THEN 1 WHEN 'sms' THEN 2 ELSE 3 END",
    );
    return rows.map((r) => ({
      source: r.source, enabled: r.enabled === 1, permissionState: r.permission_state, lastEventAt: r.last_event_at, lastSuccessAt: r.last_success_at,
      lastErrorAt: r.last_error_at, lastErrorMessage: r.last_error_message, eventsTotal: r.events_total, eventsFailed: r.events_failed,
    }));
  }

  async setEnabled(source: CollectionSource, enabled: boolean, now: EpochMs) {
    await this.db.run('UPDATE collection_health SET enabled = ?, updated_at = ? WHERE source = ?', [enabled ? 1 : 0, now, source]);
  }

  async recordEvent(source: CollectionSource, outcome: { ok: true } | { ok: false; message: string }, now: EpochMs) {
    await this.db.run(
      outcome.ok
        ? 'UPDATE collection_health SET last_event_at = ?, last_success_at = ?, events_total = events_total + 1, updated_at = ? WHERE source = ?'
        : 'UPDATE collection_health SET last_event_at = ?, last_error_at = ?, last_error_message = ?, events_total = events_total + 1, events_failed = events_failed + 1, updated_at = ? WHERE source = ?',
      outcome.ok ? [now, now, now, source] : [now, now, outcome.message, now, source],
    );
  }
}

/**
 * FINANCIAL_RULES §2.1 as of the statement date, against the balance that once matched (r = record, a = account).
 * A payment made and recorded after a same-day check does not undo it.
 */
const RECONCILIATION_STALE = `(r.status IN ('matched','resolved_with_adjustment') AND r.statement_balance_paise <> a.opening_balance_paise + COALESCE((
  SELECT SUM(le.amount_paise) FROM ledger_entries le JOIN transactions t ON t.id = le.transaction_id
   WHERE le.account_id = a.id AND t.status = 'completed' AND t.deleted_at IS NULL
     AND t.occurred_local_date BETWEEN a.opening_balance_date AND r.statement_date
     AND NOT (t.occurred_at > COALESCE(r.resolved_at, r.created_at) AND t.created_at > COALESCE(r.resolved_at, r.created_at))), 0))`;

export class SqlReviewRepository implements ReviewRepository {
  constructor(private db: SqlExecutor) {}

  async counts() {
    const r = await this.db.get<{ a: number; b: number; c: number; d: number; e: number }>(
      `SELECT (SELECT count(*) FROM transaction_evidence e WHERE e.state IN ('new','needs_review')
                  AND NOT EXISTS (SELECT 1 FROM match_candidates c JOIN transactions t ON t.id = c.transaction_id AND t.deleted_at IS NULL
                                   WHERE c.evidence_id = e.id AND c.status = 'open')) AS a,
              (SELECT count(DISTINCT c.evidence_id) FROM match_candidates c JOIN transaction_evidence e ON e.id = c.evidence_id
                  JOIN transactions t ON t.id = c.transaction_id AND t.deleted_at IS NULL
                  WHERE c.status = 'open' AND e.state IN ('new','needs_review')) AS b,
              (SELECT count(*) FROM transactions WHERE needs_review = 1 AND deleted_at IS NULL) +
              (SELECT count(*) FROM transactions WHERE status = 'unknown' AND deleted_at IS NULL AND needs_review = 0) AS c,
              (SELECT count(*) FROM reconciliation_records r WHERE status = 'difference_open'
                  AND r.account_id IN (SELECT id FROM accounts WHERE archived_at IS NULL)
                  AND r.rowid = (SELECT x.rowid FROM reconciliation_records x WHERE x.account_id = r.account_id ORDER BY x.statement_date DESC, x.created_at DESC, x.rowid DESC LIMIT 1)) AS d,
              (SELECT count(*) FROM transactions WHERE type IN ('unclassified_incoming','unclassified_outgoing') AND deleted_at IS NULL) AS e`,
    );
    return { unmatchedEvidence: r?.a ?? 0, openDuplicates: r?.b ?? 0, transactionsNeedingReview: r?.c ?? 0, reconciliationDifferences: r?.d ?? 0, unclassified: r?.e ?? 0 };
  }

  async importBatches(limit: number) {
    const rows = await this.db.all<{ id: string; account_id: string; file_name: string; status: never; row_count: number; created_count: number; linked_count: number; review_count: number; created_at: number }>(
      'SELECT id, account_id, file_name, status, row_count, created_count, linked_count, review_count, created_at FROM import_batches ORDER BY created_at DESC LIMIT ?',
      [limit],
    );
    return rows.map((r) => ({
      id: r.id, accountId: r.account_id, fileName: r.file_name, status: r.status, rowCount: r.row_count,
      createdCount: r.created_count, linkedCount: r.linked_count, reviewCount: r.review_count, createdAt: r.created_at,
    }));
  }

  async latestReconciliations() {
    const rows = await this.db.all<{ account_id: string; statement_date: string; statement_balance_paise: number; difference_paise: number; status: never; stale: number }>(
      `SELECT r.account_id, r.statement_date, r.statement_balance_paise, r.difference_paise, r.status, ${RECONCILIATION_STALE} AS stale
         FROM reconciliation_records r JOIN accounts a ON a.id = r.account_id
        WHERE r.rowid = (SELECT x.rowid FROM reconciliation_records x WHERE x.account_id = r.account_id ORDER BY x.statement_date DESC, x.created_at DESC, x.rowid DESC LIMIT 1)`,
    );
    return rows.map((r) => ({
      accountId: r.account_id, statementDate: r.statement_date as LocalDate, statementBalance: r.statement_balance_paise as Paise,
      difference: r.difference_paise as Paise, status: r.status, stale: r.stale === 1,
    }));
  }

  async isReconciliationStale(id: string) {
    const r = await this.db.get<{ stale: number }>(
      `SELECT ${RECONCILIATION_STALE} AS stale FROM reconciliation_records r JOIN accounts a ON a.id = r.account_id WHERE r.id = ?`,
      [id],
    );
    return r?.stale === 1;
  }

  async backups(limit: number) {
    const rows = await this.db.all<{ id: string; kind: 'export' | 'restore'; status: string; file_name: string; created_at: number }>(
      'SELECT id, kind, status, file_name, created_at FROM backup_metadata ORDER BY created_at DESC LIMIT ?',
      [limit],
    );
    return rows.map((r) => ({ id: r.id, kind: r.kind, status: r.status, fileName: r.file_name, createdAt: r.created_at }));
  }

  async recordBackup(b: Parameters<ReviewRepository['recordBackup']>[0], now: EpochMs) {
    await this.db.run(
      `INSERT INTO backup_metadata (id, kind, status, file_name, size_bytes, sha256, schema_version, app_version, error_message, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [b.id, b.kind, b.status, b.fileName, b.sizeBytes, b.sha256, b.schemaVersion, b.appVersion, b.createdAt, b.status === 'completed' ? now : null],
    );
  }
}

export class SqlBankConsentRepository implements BankConsentRepository {
  constructor(private db: SqlExecutor) {}

  private static toConsent(r: {
    id: string; provider: string; institution_id: string; institution_name: string; consent_handle: string | null;
    consent_id: string | null; status: ConsentStatus; last_sync_at: number | null; last_error: string | null;
    created_at: number; updated_at: number;
  }): BankConsent {
    return {
      id: r.id, provider: r.provider, institutionId: r.institution_id, institutionName: r.institution_name,
      consentHandle: r.consent_handle, consentId: r.consent_id, status: r.status,
      lastSyncAt: r.last_sync_at, lastError: r.last_error, createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  async insert(c: BankConsent) {
    await this.db.run(
      `INSERT INTO bank_consents (id, provider, institution_id, institution_name, consent_handle, consent_id, status, last_sync_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [c.id, c.provider, c.institutionId, c.institutionName, c.consentHandle, c.consentId, c.status, c.lastSyncAt, c.lastError, c.createdAt, c.updatedAt],
    );
  }

  async findById(id: string) {
    const r = await this.db.get<Parameters<typeof SqlBankConsentRepository.toConsent>[0]>('SELECT * FROM bank_consents WHERE id = ?', [id]);
    return r ? SqlBankConsentRepository.toConsent(r) : null;
  }

  async findByConsentId(consentId: string) {
    const r = await this.db.get<Parameters<typeof SqlBankConsentRepository.toConsent>[0]>('SELECT * FROM bank_consents WHERE consent_id = ?', [consentId]);
    return r ? SqlBankConsentRepository.toConsent(r) : null;
  }

  async list() {
    const rows = await this.db.all<Parameters<typeof SqlBankConsentRepository.toConsent>[0]>('SELECT * FROM bank_consents ORDER BY created_at DESC');
    return rows.map(SqlBankConsentRepository.toConsent);
  }

  async updateStatus(id: string, patch: { status: ConsentStatus; lastSyncAt?: EpochMs | null; lastError?: string | null }, now: EpochMs) {
    await this.db.run(
      'UPDATE bank_consents SET status = ?, last_sync_at = COALESCE(?, last_sync_at), last_error = ?, updated_at = ? WHERE id = ?',
      [patch.status, patch.lastSyncAt ?? null, patch.lastError ?? null, now, id],
    );
  }
}

export function vaultRepositories(db: SqlExecutor): VaultRepositories {
  return {
    accounts: new SqlAccountRepository(db),
    categories: new SqlCategoryRepository(db),
    paymentSources: new SqlPaymentSourceRepository(db),
    transactions: new SqlTransactionRepository(db),
    audit: new SqlAuditRepository(db),
    settings: new SqlSettingsRepository(db),
    collection: new SqlCollectionRepository(db),
    review: new SqlReviewRepository(db),
    imports: new SqlImportRepository(db),
    reconciliations: new SqlReconciliationRepository(db),
    consents: new SqlBankConsentRepository(db),
  };
}

export function vaultUnitOfWork(db: SqlExecutor): UnitOfWork {
  return { run: (fn) => db.transaction((tx) => fn(vaultRepositories(tx))) };
}
