import { addDays, type LocalDate, type LocalDateRange } from '../../domain/dates/localDate';
import { DomainInvariantError } from '../../domain/errors';
import { entriesAreValid } from '../../domain/ledger/buildLedger';
import { assertPaise, parsePaise, type Paise } from '../../domain/money/paise';
import type { LedgerEntry, Transaction, TxStatus } from '../../domain/transactions/transaction';
import type { AccountFlow, DuplicateProbe, TransactionQuery, TransactionRepository, TransactionWithEntries, TxCursor } from '../../application/ports/repositories';
import type { SqlExecutor, SqlValue } from '../db/executor';

type TxRow = {
  id: string; type: Transaction['type']; status: TxStatus; amount_paise: number; occurred_at: number; occurred_tz_offset_min: number;
  occurred_local_date: string; description: string; category_id: string | null; notes: string | null; reference: string | null;
  refund_of_transaction_id: string | null; parent_transaction_id: string | null; adjustment_reason: Transaction['adjustmentReason'];
  source: Transaction['source']; import_batch_id: string | null; needs_review: number; deleted_at: number | null; deleted_reason: string | null;
  created_at: number; updated_at: number;
};

const toTx = (r: TxRow): Transaction => ({
  id: r.id, type: r.type, status: r.status, amount: r.amount_paise as Paise, occurredAt: r.occurred_at, tzOffsetMin: r.occurred_tz_offset_min,
  localDate: r.occurred_local_date as LocalDate, description: r.description, categoryId: r.category_id, notes: r.notes, reference: r.reference,
  refundOfId: r.refund_of_transaction_id, parentId: r.parent_transaction_id, adjustmentReason: r.adjustment_reason, source: r.source,
  importBatchId: r.import_batch_id, needsReview: r.needs_review === 1, deletedAt: r.deleted_at, deletedReason: r.deleted_reason,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
/** A refund belongs to its original's category when it has one. */
const CATEGORY_OF = 'COALESCE(t.category_id, (SELECT o.category_id FROM transactions o WHERE o.id = t.refund_of_transaction_id))';
/** How the audit of a merge names a payment: the twin before, the transfer after. */
const MERGE_SIDE = (id: string) => JSON.stringify({ transactionId: id });
const MERGE_SIDE_SQL = (id: string) => `'{"transactionId":"' || ${id} || '"}'`;
/** Deleted by the user: not a fee that went with its transfer, nor a twin folded into a transfer, unless that transfer was deleted too. */
const DELETED = `t.deleted_at IS NOT NULL
  AND (t.deleted_reason IS NOT 'merged_into_transfer'
    OR (SELECT MAX(o.deleted_at IS NULL) FROM audit_events m JOIN transactions o ON m.after_json = ${MERGE_SIDE_SQL('o.id')}
         WHERE m.entity_type = 'evidence' AND m.reason = 'merged_into_transfer' AND m.before_json = ${MERGE_SIDE_SQL('t.id')}) = 0)
  AND COALESCE(t.deleted_reason, '') NOT LIKE '\\_\\_parent%' ESCAPE '\\'`;
const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ');

export class SqlTransactionRepository implements TransactionRepository {
  constructor(private db: SqlExecutor) {}

  private static assertValidLedger(t: Transaction, entries: LedgerEntry[]) {
    if (entries.some((e) => e.transactionId !== t.id)) {
      throw new DomainInvariantError('ledger.transaction_id', `Ledger entry transactionId mismatch for ${t.id}.`);
    }
    if (!entriesAreValid(t.type, assertPaise(t.amount), entries)) {
      throw new DomainInvariantError('ledger.unbalanced', `Ledger entries do not satisfy double-entry/sign rules for ${t.type} (${t.id}).`);
    }
  }

  private async insertRow(txDb: SqlExecutor, t: Transaction) {
    await txDb.run(
      `INSERT INTO transactions (id, type, status, amount_paise, occurred_at, occurred_tz_offset_min, occurred_local_date, description, merchant_normalized,
         category_id, notes, reference, refund_of_transaction_id, parent_transaction_id, adjustment_reason, source, import_batch_id, needs_review,
         deleted_at, deleted_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, lower(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [t.id, t.type, t.status, t.amount, t.occurredAt, t.tzOffsetMin, t.localDate, t.description, t.description, t.categoryId, t.notes, t.reference,
        t.refundOfId, t.parentId, t.adjustmentReason, t.source, t.importBatchId, t.needsReview ? 1 : 0, t.deletedAt, t.deletedReason, t.createdAt, t.updatedAt],
    );
  }

  private async insertEntries(txDb: SqlExecutor, entries: LedgerEntry[], at: number) {
    for (const e of entries) {
      await txDb.run('INSERT INTO ledger_entries (id, transaction_id, account_id, amount_paise, created_at) VALUES (?, ?, ?, ?, ?)', [e.id, e.transactionId, e.accountId, assertPaise(e.amount), at]);
    }
  }

  async insert(t: Transaction, entries: LedgerEntry[]) {
    SqlTransactionRepository.assertValidLedger(t, entries);
    await this.db.transaction(async (txDb) => {
      await this.insertRow(txDb, t);
      await this.insertEntries(txDb, entries, t.createdAt);
    });
  }

  async replace(t: Transaction, entries: LedgerEntry[]) {
    SqlTransactionRepository.assertValidLedger(t, entries);
    await this.db.transaction(async (txDb) => {
      await txDb.run('DELETE FROM ledger_entries WHERE transaction_id = ?', [t.id]);
      await txDb.run(
        `UPDATE transactions SET type = ?, status = ?, amount_paise = ?, occurred_at = ?, occurred_tz_offset_min = ?, occurred_local_date = ?, description = ?,
           merchant_normalized = lower(?), category_id = ?, notes = ?, reference = ?, refund_of_transaction_id = ?, needs_review = ?, updated_at = ? WHERE id = ?`,
        [t.type, t.status, t.amount, t.occurredAt, t.tzOffsetMin, t.localDate, t.description, t.description, t.categoryId, t.notes, t.reference, t.refundOfId,
          t.needsReview ? 1 : 0, t.updatedAt, t.id],
      );
      await this.insertEntries(txDb, entries, t.updatedAt);
    });
  }

  async setStatus(id: string, status: TxStatus, now: number) {
    await this.db.run('UPDATE transactions SET status = ?, updated_at = ? WHERE id = ?', [status, now, id]);
  }

  async softDelete(id: string, reason: string, now: number) {
    await this.db.run('UPDATE transactions SET deleted_at = ?, deleted_reason = ?, updated_at = ? WHERE id = ?', [now, reason, now, id]);
  }

  async restore(id: string, now: number) {
    await this.db.run('UPDATE transactions SET deleted_at = NULL, deleted_reason = NULL, updated_at = ? WHERE id = ?', [now, id]);
    // Evidence its delete released is attached again, or the same payment could be recorded, and counted, twice.
    // Only a row's latest unlink counts: one the user has since linked elsewhere or unlinked by hand stays as it is.
    // The evidence of a twin merged into a transfer was released by that transfer's delete.
    const released = await this.db.all<{ entity_id: string; before_json: string }>(
      `SELECT a.entity_id, a.before_json FROM audit_events a JOIN transaction_evidence e ON e.id = a.entity_id
        WHERE a.entity_type = 'evidence' AND a.action = 'unlink' AND a.reason = 'transaction_deleted'
          AND (instr(a.before_json, ?) > 0
            OR EXISTS (SELECT 1 FROM audit_events m WHERE m.entity_type = 'evidence' AND m.entity_id = a.entity_id AND m.reason = 'merged_into_transfer'
                        AND m.before_json = ? AND instr(a.before_json, trim(m.after_json, '{}')) > 0))
          AND e.state IN ('needs_review','ignored')
          AND NOT EXISTS (SELECT 1 FROM audit_events n WHERE n.entity_type = 'evidence' AND n.entity_id = a.entity_id AND n.action = 'unlink'
                           AND (n.created_at > a.created_at OR (n.created_at = a.created_at AND n.rowid > a.rowid)))`,
      [id, MERGE_SIDE(id)],
    );
    for (const r of released) {
      // Merged, or deleted before the state was kept: assume it was made from the row, which only means it cannot be unlinked.
      const before = JSON.parse(r.before_json) as { method: string | null; state?: string };
      const state = (r.before_json.includes(id) && before.state) || 'created_transaction';
      await this.db.run('UPDATE transaction_evidence SET state = ?, transaction_id = ?, link_method = ?, resolved_at = ?, updated_at = ? WHERE id = ?', [state, id, before.method, now, now, r.entity_id]);
    }
  }

  async otherSides(id: string) {
    const rows = await this.db.all<TxRow>(
      `SELECT DISTINCT o.* FROM audit_events m JOIN transactions o
          ON (m.before_json = ? AND m.after_json = ${MERGE_SIDE_SQL('o.id')}) OR (m.after_json = ? AND m.before_json = ${MERGE_SIDE_SQL('o.id')})
        WHERE m.entity_type = 'evidence' AND m.reason = 'merged_into_transfer'
       UNION
       SELECT o.* FROM audit_events a JOIN transaction_evidence e ON e.id = a.entity_id JOIN transactions o ON o.id = e.transaction_id
        WHERE a.entity_type = 'evidence' AND a.action = 'unlink' AND a.reason = 'transaction_deleted' AND instr(a.before_json, ?) > 0 AND o.id <> ?
          AND NOT EXISTS (SELECT 1 FROM audit_events n WHERE n.entity_type = 'evidence' AND n.entity_id = a.entity_id AND n.action = 'unlink'
                           AND n.reason IS NOT 'transaction_deleted' AND (n.created_at > a.created_at OR (n.created_at = a.created_at AND n.rowid > a.rowid)))`,
      [MERGE_SIDE(id), MERGE_SIDE(id), id, id],
    );
    return rows.map(toTx);
  }

  async deletedChildren(parentId: string, deletedAt: number) {
    const rows = await this.db.all<TxRow>(
      "SELECT * FROM transactions WHERE parent_transaction_id = ? AND deleted_at = ? AND deleted_reason = ?",
      [parentId, deletedAt, "__parent_cascade__:" + parentId],
    );
    return rows.map(toTx);
  }

  private async withEntries(rows: TxRow[]): Promise<TransactionWithEntries[]> {
    if (!rows.length) return [];
    const entries = await this.db.all<{ id: string; transaction_id: string; account_id: string; amount_paise: number }>(
      `SELECT id, transaction_id, account_id, amount_paise FROM ledger_entries WHERE transaction_id IN (${placeholders(rows.length)}) ORDER BY amount_paise`,
      rows.map((r) => r.id),
    );
    const byTx = new Map<string, LedgerEntry[]>();
    for (const e of entries) {
      const list = byTx.get(e.transaction_id) ?? [];
      list.push({ id: e.id, transactionId: e.transaction_id, accountId: e.account_id, amount: e.amount_paise as Paise });
      byTx.set(e.transaction_id, list);
    }
    return rows.map((r) => ({ ...toTx(r), entries: byTx.get(r.id) ?? [] }));
  }

  async findById(id: string) {
    const r = await this.db.get<TxRow>('SELECT * FROM transactions WHERE id = ?', [id]);
    return r ? (await this.withEntries([r]))[0]! : null;
  }

  /** The filters of `q` as SQL over `transactions t`, shared by the list and its totals so they always agree. */
  private filters(q: TransactionQuery) {
    const where = [q.deleted ? DELETED : 't.deleted_at IS NULL'];
    const p: SqlValue[] = [];
    if (q.range) {
      where.push('t.occurred_local_date BETWEEN ? AND ?');
      p.push(q.range.start, q.range.end);
    }
    if (q.needsReview) where.push('t.needs_review = 1');
    if (q.types?.length) {
      where.push(`t.type IN (${placeholders(q.types.length)})`);
      p.push(...q.types);
    }
    if (q.statuses?.length) {
      where.push(`t.status IN (${placeholders(q.statuses.length)})`);
      p.push(...q.statuses);
    }
    if (q.sources?.length) {
      where.push(`t.source IN (${placeholders(q.sources.length)})`);
      p.push(...q.sources);
    }
    if (q.categoryIds?.length) {
      where.push(`${CATEGORY_OF} IN (${placeholders(q.categoryIds.length)})`);
      p.push(...q.categoryIds);
    }
    if (q.payees?.length) {
      where.push(`COALESCE((SELECT o.description FROM transactions o WHERE o.id = t.refund_of_transaction_id), t.description) IN (${placeholders(q.payees.length)})`);
      p.push(...q.payees);
    }
    if (q.accountIds?.length) {
      where.push(`EXISTS (SELECT 1 FROM ledger_entries le WHERE le.transaction_id = t.id AND le.account_id IN (${placeholders(q.accountIds.length)}))`);
      p.push(...q.accountIds);
    }
    if (q.minAmount !== undefined) {
      where.push('t.amount_paise >= ?');
      p.push(q.minAmount);
    }
    if (q.maxAmount !== undefined) {
      where.push('t.amount_paise <= ?');
      p.push(q.maxAmount);
    }
    const text = q.text?.trim();
    if (text) {
      const like = `%${likeEscape(text.toLowerCase())}%`;
      const amount = parsePaise(text);
      where.push(`(lower(t.description) LIKE ? ESCAPE '\\' OR lower(COALESCE(t.notes, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(t.reference, '')) LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM categories c WHERE c.id = ${CATEGORY_OF} AND lower(c.name) LIKE ? ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM ledger_entries le JOIN accounts a ON a.id = le.account_id WHERE le.transaction_id = t.id AND lower(a.name) LIKE ? ESCAPE '\\')${amount.ok ? ' OR t.amount_paise = ?' : ''})`);
      p.push(like, like, like, like, like, ...(amount.ok ? [amount.value] : []));
    }
    return { where, p };
  }

  async search(q: TransactionQuery, cursor: TxCursor | null, limit: number) {
    const { where, p } = this.filters(q);
    if (cursor) {
      where.push('(t.occurred_local_date < ? OR (t.occurred_local_date = ? AND (t.occurred_at < ? OR (t.occurred_at = ? AND t.id < ?))))');
      p.push(cursor.localDate, cursor.localDate, cursor.occurredAt, cursor.occurredAt, cursor.id);
    }
    p.push(limit);
    const rows = await this.db.all<TxRow>(
      `SELECT t.* FROM transactions t WHERE ${where.join(' AND ')} ORDER BY t.occurred_local_date DESC, t.occurred_at DESC, t.id DESC LIMIT ?`,
      p,
    );
    return this.withEntries(rows);
  }

  async refundedTotal(originalId: string, excludeRefundId?: string) {
    const r = await this.db.get<{ s: number }>(
      `SELECT COALESCE(SUM(amount_paise), 0) AS s FROM transactions
        WHERE refund_of_transaction_id = ? AND deleted_at IS NULL AND status IN ('completed','pending') AND id <> ?`,
      [originalId, excludeRefundId ?? ''],
    );
    return assertPaise(r?.s ?? 0);
  }

  async refundsOf(originalId: string) {
    const rows = await this.db.all<TxRow>('SELECT * FROM transactions WHERE refund_of_transaction_id = ? AND deleted_at IS NULL ORDER BY occurred_at', [originalId]);
    return rows.map(toTx);
  }

  async children(parentId: string) {
    const rows = await this.db.all<TxRow>('SELECT * FROM transactions WHERE parent_transaction_id = ? AND deleted_at IS NULL', [parentId]);
    return rows.map(toTx);
  }

  metricRows(range: LocalDateRange, accountId?: string | null) {
    return this.metricRowsFor({ range, accountIds: accountId ? [accountId] : undefined });
  }

  async metricRowsFor(q: TransactionQuery) {
    const { where, p } = this.filters(q);
    const rows = await this.db.all<{ type: Transaction['type']; status: TxStatus; amount_paise: number; category_id: string | null; orig_cat: string | null; occurred_local_date: string; description: string }>(
      `SELECT t.type, t.status, t.amount_paise, t.category_id, o.category_id AS orig_cat, t.occurred_local_date, COALESCE(o.description, t.description) AS description
         FROM transactions t LEFT JOIN transactions o ON o.id = t.refund_of_transaction_id
        WHERE ${where.join(' AND ')}`,
      p,
    );
    return rows.map((r) => ({
      type: r.type, status: r.status, amount: r.amount_paise as Paise, deleted: false, categoryId: r.category_id,
      refundOfCategoryId: r.orig_cat, localDate: r.occurred_local_date as LocalDate, description: r.description,
    }));
  }

  async findDuplicates(p: DuplicateProbe) {
    if (!p.accountIds.length) return [];
    const rows = await this.db.all<TxRow>(
      `SELECT t.* FROM transactions t
        WHERE t.deleted_at IS NULL AND t.type = ? AND t.amount_paise = ? AND t.occurred_local_date BETWEEN ? AND ? AND t.id <> ?
          AND EXISTS (SELECT 1 FROM ledger_entries le WHERE le.transaction_id = t.id AND le.account_id IN (${placeholders(p.accountIds.length)}))
        ORDER BY t.occurred_at DESC LIMIT 5`,
      [p.type, p.amount, addDays(p.localDate, -1), addDays(p.localDate, 1), p.excludeId ?? '', ...p.accountIds],
    );
    return rows.map(toTx);
  }

  async accountFlows(range: LocalDateRange): Promise<AccountFlow[]> {
    const rows = await this.db.all<{ account_id: string; inflow: number; outflow: number; n: number }>(
      `SELECT le.account_id, SUM(CASE WHEN le.amount_paise > 0 THEN le.amount_paise ELSE 0 END) AS inflow,
              SUM(CASE WHEN le.amount_paise < 0 THEN -le.amount_paise ELSE 0 END) AS outflow, count(*) AS n
         FROM ledger_entries le JOIN transactions t ON t.id = le.transaction_id
        WHERE t.deleted_at IS NULL AND t.status = 'completed' AND t.occurred_local_date BETWEEN ? AND ?
        GROUP BY le.account_id`,
      [range.start, range.end],
    );
    return rows.map((r) => ({ accountId: r.account_id, inflow: assertPaise(r.inflow ?? 0), outflow: assertPaise(r.outflow ?? 0), count: r.n }));
  }
}
