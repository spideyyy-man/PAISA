import { addDays, type LocalDate } from '../../domain/dates/localDate';
import type { BankBalanceType } from '../../domain/accounts/account';
import type { Paise } from '../../domain/money/paise';
import type { TxStatus } from '../../domain/transactions/transaction';
import type {
  Evidence,
  ImportBatch,
  ImportRepository,
  MatchCandidateRow,
  ReconciliationRecord,
  ReconciliationRepository,
} from '../../application/ports/repositories';
import type { SqlExecutor } from '../db/executor';
import { SqlTransactionRepository } from './transactionRepository';

type BatchRow = {
  id: string; account_id: string; file_name: string; file_sha256: string; file_size_bytes: number; column_mapping: string; date_format: string;
  status: ImportBatch['status']; row_count: number; parsed_count: number; error_count: number; duplicate_count: number; linked_count: number;
  created_count: number; review_count: number; statement_period_start: string | null; statement_period_end: string | null;
  statement_closing_balance_paise: number | null; created_at: number; committed_at: number | null;
};

const toBatch = (r: BatchRow): ImportBatch => ({
  id: r.id, accountId: r.account_id, fileName: r.file_name, fileSha256: r.file_sha256, fileSizeBytes: r.file_size_bytes, columnMapping: r.column_mapping,
  dateFormat: r.date_format, status: r.status, rowCount: r.row_count, parsedCount: r.parsed_count, errorCount: r.error_count,
  duplicateCount: r.duplicate_count, linkedCount: r.linked_count, createdCount: r.created_count, reviewCount: r.review_count,
  statementPeriodStart: r.statement_period_start as LocalDate | null, statementPeriodEnd: r.statement_period_end as LocalDate | null,
  statementClosingBalance: r.statement_closing_balance_paise as Paise | null, createdAt: r.created_at, committedAt: r.committed_at,
});

type EvRow = {
  id: string; source: Evidence['source']; dedupe_key: string; external_event_id: string | null; payment_source_id: string | null;
  import_batch_id: string | null; row_number: number | null; raw_text: string; sender: string | null;
  received_at: number; parsed_occurred_at: number | null; parsed_local_date: string | null; parsed_amount_paise: number | null;
  parsed_direction: Evidence['direction']; parsed_status: TxStatus | null; parsed_reference: string | null;
  parsed_account_hint: string | null; parsed_merchant: string | null; parsed_balance_paise: number | null;
  parsed_balance_type: BankBalanceType | null; parse_confidence: number | null; resolved_account_id: string | null;
  state: Evidence['state']; transaction_id: string | null; link_method: Evidence['linkMethod'];
};

const toEvidence = (r: EvRow): Evidence => ({
  id: r.id, source: r.source, dedupeKey: r.dedupe_key, externalEventId: r.external_event_id, paymentSourceId: r.payment_source_id,
  importBatchId: r.import_batch_id, rowNumber: r.row_number, rawText: r.raw_text, sender: r.sender,
  receivedAt: r.received_at, occurredAt: r.parsed_occurred_at, localDate: r.parsed_local_date as LocalDate | null,
  amount: r.parsed_amount_paise as Paise | null, currency: 'INR', direction: r.parsed_direction, parsedStatus: r.parsed_status,
  reference: r.parsed_reference, accountHint: r.parsed_account_hint, merchant: r.parsed_merchant,
  balance: r.parsed_balance_paise as Paise | null, balanceType: r.parsed_balance_type, parseConfidence: r.parse_confidence,
  accountId: r.resolved_account_id, state: r.state, transactionId: r.transaction_id, linkMethod: r.link_method,
});

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(', ');

export class SqlImportRepository implements ImportRepository {
  constructor(private db: SqlExecutor) {}

  async insertBatch(b: ImportBatch, now: number) {
    await this.db.run(
      `INSERT INTO import_batches (id, account_id, file_name, file_sha256, file_size_bytes, format, column_mapping, date_format, status, row_count, parsed_count,
         error_count, duplicate_count, linked_count, created_count, review_count, statement_period_start, statement_period_end, statement_closing_balance_paise,
         error_message, created_at, committed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'csv', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      [b.id, b.accountId, b.fileName, b.fileSha256, b.fileSizeBytes, b.columnMapping, b.dateFormat, b.status, b.rowCount, b.parsedCount, b.errorCount,
        b.duplicateCount, b.linkedCount, b.createdCount, b.reviewCount, b.statementPeriodStart, b.statementPeriodEnd, b.statementClosingBalance,
        b.createdAt, b.committedAt, now],
    );
  }

  async setBatchCounts(id: string, c: { linked: number; created: number; review: number }, now: number) {
    await this.db.run('UPDATE import_batches SET linked_count = ?, created_count = ?, review_count = ?, updated_at = ? WHERE id = ?', [c.linked, c.created, c.review, now, id]);
  }

  async findBatch(id: string) {
    const r = await this.db.get<BatchRow>('SELECT * FROM import_batches WHERE id = ?', [id]);
    return r ? toBatch(r) : null;
  }

  async lastCommittedFor(accountId: string) {
    const r = await this.db.get<BatchRow>("SELECT * FROM import_batches WHERE account_id = ? AND status = 'committed' ORDER BY committed_at DESC LIMIT 1", [accountId]);
    return r ? toBatch(r) : null;
  }

  async committedWithFile(accountId: string, sha256: string) {
    const r = await this.db.get<BatchRow>(
      "SELECT * FROM import_batches WHERE account_id = ? AND file_sha256 = ? AND status = 'committed' ORDER BY committed_at DESC LIMIT 1",
      [accountId, sha256],
    );
    return r ? toBatch(r) : null;
  }

  async existingDedupeKeys(source: Evidence['source'], keys: string[]) {
    const found = new Set<string>();
    // SQLite's default variable limit is 999; stay well under it.
    for (let i = 0; i < keys.length; i += 500) {
      const chunk = keys.slice(i, i + 500);
      const rows = await this.db.all<{ dedupe_key: string }>(
        `SELECT dedupe_key FROM transaction_evidence WHERE source = ? AND dedupe_key IN (${placeholders(chunk.length)})`,
        [source, ...chunk],
      );
      for (const r of rows) found.add(r.dedupe_key);
    }
    return found;
  }

  async hasExternalEventId(source: Evidence['source'], externalEventId: string): Promise<boolean> {
    const r = await this.db.get<{ n: number }>('SELECT count(*) AS n FROM transaction_evidence WHERE source = ? AND external_event_id = ?', [source, externalEventId]);
    return (r?.n ?? 0) > 0;
  }

  async insertEvidence(e: Evidence, now: number) {
    await this.db.run(
      `INSERT INTO transaction_evidence (id, source, dedupe_key, external_event_id, payment_source_id, import_batch_id, row_number, raw_text, sender,
         received_at, parsed_occurred_at, parsed_local_date, parsed_amount_paise, parsed_currency, parsed_direction, parsed_status,
         parsed_reference, parsed_account_hint, parsed_merchant, parsed_balance_paise, parsed_balance_type, parse_confidence,
         resolved_account_id, state, transaction_id, link_method, resolved_at, created_at, updated_at, parser_version, parse_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        e.id, e.source, e.dedupeKey, e.externalEventId ?? null, e.paymentSourceId ?? null, e.importBatchId, e.rowNumber, e.rawText, e.sender ?? null,
        e.receivedAt, e.occurredAt ?? null, e.localDate, e.amount, e.direction, e.parsedStatus ?? null,
        e.reference, e.accountHint ?? null, e.merchant, e.balance, e.balanceType ?? null, e.parseConfidence ?? 100,
        e.accountId, e.state, e.transactionId, e.linkMethod, e.transactionId || e.state === 'ignored' ? now : null, now, now,
        e.parserVersion ?? '1', e.parseError ?? null,
      ],
    );
  }

  async findEvidence(id: string) {
    const r = await this.db.get<EvRow>('SELECT * FROM transaction_evidence WHERE id = ?', [id]);
    return r ? toEvidence(r) : null;
  }

  async evidenceForTransaction(transactionId: string) {
    return (await this.db.all<EvRow>('SELECT * FROM transaction_evidence WHERE transaction_id = ? ORDER BY created_at', [transactionId])).map(toEvidence);
  }

  async pendingEvidence(withCandidates: boolean, limit: number, sources?: Evidence['source'][]) {
    const rows = await this.db.all<EvRow>(
      `SELECT e.* FROM transaction_evidence e
        WHERE e.state IN ('new','needs_review')
          AND ${withCandidates ? '' : 'NOT '}EXISTS (SELECT 1 FROM match_candidates c JOIN transactions t ON t.id = c.transaction_id AND t.deleted_at IS NULL
                                                    WHERE c.evidence_id = e.id AND c.status = 'open')
          ${sources ? `AND e.source IN (${placeholders(sources.length)})` : ''}
        ORDER BY e.parsed_local_date DESC, e.row_number LIMIT ?`,
      [...(sources ?? []), limit],
    );
    return rows.map(toEvidence);
  }

  async recordedFrom(p: { amount: Paise; direction: 'debit' | 'credit'; reference: string }) {
    const rows = await this.db.all<{ id: string }>(
      `SELECT t.id FROM transaction_evidence e JOIN transactions t ON t.id = e.transaction_id
        WHERE t.deleted_at IS NULL AND e.parsed_reference = ? AND e.parsed_amount_paise = ? AND e.parsed_direction = ? LIMIT 1`,
      [p.reference, p.amount, p.direction],
    );
    return rows[0]?.id ?? null;
  }

  async waitingAlerts(p: { amount: Paise; direction: 'debit' | 'credit' }) {
    const rows = await this.db.all<EvRow>(
      `SELECT * FROM transaction_evidence
        WHERE state IN ('new','needs_review') AND source IN ('sms','notification') AND parsed_amount_paise = ? AND parsed_direction = ?`,
      [p.amount, p.direction],
    );
    return rows.map(toEvidence);
  }

  async ignoredEvidence(p: { amount: Paise; localDate: LocalDate }) {
    const rows = await this.db.all<EvRow>(
      `SELECT * FROM transaction_evidence WHERE state = 'ignored' AND parsed_amount_paise = ? AND parsed_local_date = ? LIMIT 30`,
      [p.amount, p.localDate],
    );
    return rows.map(toEvidence);
  }

  async setEvidenceState(id: string, p: { state: Evidence['state']; transactionId: string | null; linkMethod: Evidence['linkMethod'] }, now: number) {
    const resolved = p.state === 'linked' || p.state === 'created_transaction' || p.state === 'ignored';
    await this.db.run('UPDATE transaction_evidence SET state = ?, transaction_id = ?, link_method = ?, resolved_at = ?, updated_at = ? WHERE id = ?', [
      p.state, p.transactionId, p.linkMethod, resolved ? now : null, now, id,
    ]);
  }

  async updateEvidenceAccount(id: string, accountId: string | null, now: number) {
    await this.db.run('UPDATE transaction_evidence SET resolved_account_id = ?, updated_at = ? WHERE id = ?', [accountId, now, id]);
  }

  async insertCandidate(c: MatchCandidateRow, now: number) {
    await this.db.run('INSERT INTO match_candidates (id, evidence_id, transaction_id, score, reasons, status, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)', [
      c.id, c.evidenceId, c.transactionId, c.score, JSON.stringify(c.reasons), c.status, now,
    ]);
  }

  async candidatesFor(evidenceId: string, status?: MatchCandidateRow['status']) {
    const rows = await this.db.all<{ id: string; evidence_id: string; transaction_id: string; score: number; reasons: string; status: MatchCandidateRow['status'] }>(
      `SELECT * FROM match_candidates WHERE evidence_id = ? ${status ? 'AND status = ?' : ''} ORDER BY score DESC`,
      status ? [evidenceId, status] : [evidenceId],
    );
    return rows.map((r) => ({ id: r.id, evidenceId: r.evidence_id, transactionId: r.transaction_id, score: r.score, reasons: JSON.parse(r.reasons) as string[], status: r.status }));
  }

  /** Closes every open candidate of the evidence: the accepted one (if any) becomes 'accepted', the rest 'rejected'. */
  async decideCandidates(evidenceId: string, accepted: string | null, now: number) {
    await this.db.run(
      "UPDATE match_candidates SET status = CASE WHEN transaction_id = ? THEN 'accepted' ELSE 'rejected' END, decided_at = ? WHERE evidence_id = ? AND status = 'open'",
      [accepted ?? '', now, evidenceId],
    );
  }

  /** Undo of a cross: reopens only what the cross itself closed, so call it before the evidence state is reset. */
  async reopenCandidates(evidenceId: string) {
    await this.db.run(
      `UPDATE match_candidates SET status = 'open', decided_at = NULL
        WHERE evidence_id = ? AND status = 'rejected' AND decided_at = (SELECT resolved_at FROM transaction_evidence WHERE id = evidence_id AND state = 'ignored')`,
      [evidenceId],
    );
  }

  async rejectCandidate(id: string, now: number) {
    await this.db.run("UPDATE match_candidates SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'open'", [now, id]);
  }

  async matchPool(p: { accountId: string; amount: Paise; localDate: LocalDate }) {
    const ids = await this.db.all<{ id: string; has_csv: number }>(
      `SELECT t.id, EXISTS (SELECT 1 FROM transaction_evidence e WHERE e.transaction_id = t.id AND e.source = 'csv_import') AS has_csv
         FROM transactions t JOIN ledger_entries le ON le.transaction_id = t.id AND le.account_id = ?
        WHERE t.deleted_at IS NULL AND t.amount_paise = ? AND t.occurred_local_date BETWEEN ? AND ? AND t.status NOT IN ('failed','reversed')
        LIMIT 20`,
      [p.accountId, p.amount, addDays(p.localDate, -3), addDays(p.localDate, 3)],
    );
    const txs = new SqlTransactionRepository(this.db);
    const out = [];
    for (const r of ids) {
      const t = await txs.findById(r.id);
      if (t) out.push({ ...t, hasCsvEvidence: r.has_csv === 1 });
    }
    return out;
  }

  async matchPoolAllAccounts(p: { amount: Paise; localDate: LocalDate }) {
    const ids = await this.db.all<{ id: string }>(
      `SELECT t.id FROM transactions t
        WHERE t.deleted_at IS NULL AND t.amount_paise = ? AND t.occurred_local_date BETWEEN ? AND ? AND t.status NOT IN ('failed','reversed')
        LIMIT 30`,
      [p.amount, addDays(p.localDate, -3), addDays(p.localDate, 3)],
    );
    const txs = new SqlTransactionRepository(this.db);
    const out = [];
    for (const r of ids) {
      const t = await txs.findById(r.id);
      if (!t) continue;
      const evs = await this.evidenceForTransaction(t.id);
      out.push({ ...t, evidenceSources: evs.map((e) => e.source) });
    }
    return out;
  }
}

type ReconRow = {
  id: string; account_id: string; statement_date: string; statement_balance_paise: number; calculated_balance_paise: number; difference_paise: number;
  balance_type: ReconciliationRecord['balanceType']; source: ReconciliationRecord['source'];
  status: ReconciliationRecord['status']; adjustment_transaction_id: string | null; import_batch_id: string | null; note: string | null;
  created_at: number; resolved_at: number | null;
};

const toRecon = (r: ReconRow): ReconciliationRecord => ({
  id: r.id, accountId: r.account_id, statementDate: r.statement_date as LocalDate, statementBalance: r.statement_balance_paise as Paise,
  calculatedBalance: r.calculated_balance_paise as Paise, difference: r.difference_paise as Paise,
  balanceType: r.balance_type ?? 'statement', source: r.source ?? 'manual', status: r.status,
  adjustmentTransactionId: r.adjustment_transaction_id, importBatchId: r.import_batch_id, note: r.note, createdAt: r.created_at, resolvedAt: r.resolved_at,
});

export class SqlReconciliationRepository implements ReconciliationRepository {
  constructor(private db: SqlExecutor) {}

  async insert(r: ReconciliationRecord) {
    await this.db.run(
      `INSERT INTO reconciliation_records (id, account_id, statement_date, statement_balance_paise, calculated_balance_paise, difference_paise,
         balance_type, source, status, adjustment_transaction_id, import_batch_id, note, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.id, r.accountId, r.statementDate, r.statementBalance, r.calculatedBalance, r.difference,
        r.balanceType ?? 'statement', r.source ?? 'manual', r.status, r.adjustmentTransactionId, r.importBatchId,
        r.note, r.createdAt, r.resolvedAt],
    );
  }

  async findById(id: string) {
    const r = await this.db.get<ReconRow>('SELECT * FROM reconciliation_records WHERE id = ?', [id]);
    return r ? toRecon(r) : null;
  }

  async findByAdjustmentTransactionId(transactionId: string) {
    const r = await this.db.get<ReconRow>(
      "SELECT * FROM reconciliation_records WHERE adjustment_transaction_id = ? AND status = 'resolved_with_adjustment' LIMIT 1",
      [transactionId],
    );
    return r ? toRecon(r) : null;
  }

  async resolve(id: string, p: { status: ReconciliationRecord['status']; adjustmentTransactionId: string | null; note: string | null }, now: number) {
    await this.db.run('UPDATE reconciliation_records SET status = ?, adjustment_transaction_id = ?, note = ?, resolved_at = ? WHERE id = ?', [
      p.status, p.adjustmentTransactionId, p.note, now, id,
    ]);
  }

  async history(accountId: string, limit: number) {
    return (await this.db.all<ReconRow>('SELECT * FROM reconciliation_records WHERE account_id = ? ORDER BY statement_date DESC, created_at DESC, rowid DESC LIMIT ?', [accountId, limit])).map(toRecon);
  }
}
