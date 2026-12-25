import Papa from 'papaparse';
import { z } from 'zod';
import { openingBalanceFromInput, type Account } from '../../domain/accounts/account';
import type { LocalDate } from '../../domain/dates/localDate';
import { invariant, notFound, validationError, type AppError } from '../../domain/errors';
import { DATE_FORMATS, dedupeMaterial, detectDateFormat, guessColumns, headerIndex, isRowError, parseRow, type ColumnGuess, type ColumnMapping, type DateFormat, type ParsedRow } from '../../domain/import/statement';
import { buildLedgerEntries } from '../../domain/ledger/buildLedger';
import { decideMatch, type MatchSignal } from '../../domain/matching/matchScore';
import { assertPaise, type Paise } from '../../domain/money/paise';
import { guessCategoryName, looksLikeOwnMoney } from '../../domain/transactions/autoFile';
import { FITS, merchantKeyOf, payeeOf } from '../../domain/transactions/merchantMemory';
import type { Transaction } from '../../domain/transactions/transaction';
import { sha256Hex } from '../../shared/sha256';
import { err, ok, type Result } from '../../shared/result';
import type { Evidence, ImportBatch, VaultRepositories } from '../ports/repositories';
import { id, localDate, signedPaise } from '../schemas';
import { parseInput } from '../validate';
import { makeMerchantMemory } from './catalog';
import type { VaultContext } from './context';
import { noonOf, recordReconciliation } from './reconciliation';

const MAX_FILE_CHARS = 5_000_000;
const MAX_ROWS = 20_000;

const col = z.number().int().min(0).max(199);
export const columnMappingSchema = z.object({
  hasHeader: z.boolean(),
  date: col,
  description: col,
  amount: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('signed'), column: col, invert: z.boolean() }),
    z.object({ kind: z.literal('split'), debit: col, credit: col }),
    z.object({ kind: z.literal('dr_cr'), column: col, typeColumn: col }),
  ]),
  reference: col.nullable(),
  balance: col.nullable(),
  columns: z.array(z.string()).optional(),
});

const importInput = z.object({
  accountId: id,
  fileName: z.string().trim().min(1).max(200),
  fileText: z.string().min(1, 'The file is empty.').max(MAX_FILE_CHARS, 'The file is too large (limit 5 MB). Export a shorter period.'),
  mapping: columnMappingSchema,
  dateFormat: z.enum(DATE_FORMATS),
  statement: z
    .object({
      periodStart: localDate.nullish(),
      periodEnd: localDate.nullish(),
      /** As printed: card outstanding entered as a positive number. */
      closingBalance: signedPaise.nullish(),
    })
    .nullish(),
});

export type RowAction = 'create' | 'review' | 'skip';
const commitInput = importInput.extend({ actions: z.record(z.string(), z.enum(['create', 'review', 'skip'])).default({}) });

export type PreviewRow = {
  rowNumber: number;
  kind: 'error' | 'already_imported' | 'auto_link' | 'duplicate' | 'new';
  defaultAction: RowAction | null;
  localDate: LocalDate | null;
  amount: Paise | null;
  direction: 'debit' | 'credit' | null;
  description: string;
  reference: string | null;
  error: string | null;
  match: { transactionId: string; description: string; localDate: LocalDate; score: number; signals: MatchSignal[] } | null;
};

export type ImportPreview = {
  accountName: string;
  fileSha256: string;
  alreadyImportedAt: number | null;
  rows: PreviewRow[];
  counts: Record<PreviewRow['kind'], number> & { total: number };
  period: { start: LocalDate; end: LocalDate } | null;
};

/** `uncategorisedCount`: created rows that neither the user's earlier choices nor a known name could file. */
export type ImportOutcome = ImportBatch & { uncategorisedCount: number };

export type FileInspection = {
  columns: string[];
  sample: string[][];
  rowCount: number;
  /** What the mapping step starts from. */
  guess: ColumnGuess;
  /** The format read from the guessed date column; null when no format fits. */
  dates: { format: DateFormat; ambiguous: boolean } | null;
};

/** papaparse handles quoted commas/newlines; a UTF-8 BOM is stripped first. */
function readCsv(text: string): string[][] {
  const res = Papa.parse<string[]>(text.replace(/^﻿/, ''), { skipEmptyLines: 'greedy' });
  return res.data.map((r) => r.map((c) => String(c ?? '')));
}

/** Thrown inside a unit of work to roll it back and return an expected error. */
class Abort extends Error {
  constructor(public readonly error: AppError) {
    super(error.message);
  }
}

type Analysed = { parsed: ParsedRow; key: string; preview: PreviewRow; candidates: { transactionId: string; score: number; signals: MatchSignal[] }[] };

export function importUseCases(ctx: VaultContext) {
  const { repos, uow, clock, ids, events } = ctx;

  /** Step 1: show the columns so the user can map them. Nothing is stored. */
  function inspect(fileText: string, hasHeader = true): Result<FileInspection, AppError> {
    if (!fileText.trim()) return err(validationError({ file: 'The file is empty.' }, 'The file is empty.'));
    if (fileText.length > MAX_FILE_CHARS) return err(validationError({ file: 'The file is too large (limit 5 MB).' }, 'The file is too large (limit 5 MB).'));
    const rows = readCsv(fileText);
    const start = hasHeader ? headerIndex(rows) : 0;
    const width = Math.max(0, ...rows.slice(start, start + 50).map((r) => r.length));
    if (width < 2) return err(validationError({ file: 'This does not look like a CSV statement.' }, 'This does not look like a CSV statement. Export your statement as CSV and try again.'));
    const head = hasHeader ? rows[start] ?? [] : [];
    const columns = Array.from({ length: width }, (_, i) => (head[i]?.trim() ? head[i]!.trim() : `Column ${i + 1}`));
    const data = hasHeader ? rows.slice(start + 1) : rows;
    const guess = guessColumns(columns, data.slice(0, 20));
    return ok({ columns, sample: data.slice(0, 5), rowCount: data.length, guess, dates: detectDateFormat(data.slice(0, 500).map((r) => r[guess.date] ?? '')) });
  }

  /** The mapping used last time for this account, so the next import is one tap. */
  async function savedMapping(accountId: string): Promise<{ mapping: ColumnMapping; dateFormat: DateFormat } | null> {
    const b = await repos.imports.lastCommittedFor(accountId);
    if (!b) return null;
    const m = columnMappingSchema.safeParse(JSON.parse(b.columnMapping));
    const f = z.enum(DATE_FORMATS).safeParse(b.dateFormat);
    return m.success && f.success ? { mapping: m.data, dateFormat: f.data } : null;
  }

  async function analyse(r: VaultRepositories, v: z.output<typeof importInput>): Promise<Result<{ account: Account; sha: string; rows: Analysed[]; errors: PreviewRow[]; alreadyImportedAt: number | null }, AppError>> {
    const account = await r.accounts.findById(v.accountId);
    if (!account) return err(notFound('account'));
    if (account.archivedAt) return err(invariant('account.archived', `${account.name} is archived. Unarchive it to import.`));
    const all = readCsv(v.fileText);
    const start = v.mapping.hasHeader ? headerIndex(all) : 0;
    const data = v.mapping.hasHeader ? all.slice(start + 1) : all;
    if (!data.length) return err(validationError({ file: 'The file has no rows.' }, 'The file has no rows.'));
    if (data.length > MAX_ROWS) return err(validationError({ file: `The file has more than ${MAX_ROWS} rows.` }, `The file has more than ${MAX_ROWS} rows. Export a shorter period.`));
    const width = Math.max(...all.slice(start, start + 50).map((row) => row.length));
    const m = v.mapping;
    const used = [m.date, m.description, m.reference, m.balance, ...(m.amount.kind === 'split' ? [m.amount.debit, m.amount.credit] : m.amount.kind === 'dr_cr' ? [m.amount.column, m.amount.typeColumn] : [m.amount.column])];
    if (used.some((c) => c !== null && c >= width)) return err(validationError({ mapping: 'A mapped column does not exist in this file.' }, 'A mapped column does not exist in this file. Check the column mapping.'));

    const sha = sha256Hex(v.fileText);
    const previous = await r.imports.committedWithFile(account.id, sha);
    const offset = m.hasHeader ? start + 2 : 1;
    const parsed = data.map((cells, i) => parseRow(cells, i + offset, m, v.dateFormat as DateFormat));
    const errors: PreviewRow[] = [];
    const good: { row: ParsedRow; key: string }[] = [];
    const seen = new Map<string, number>();
    for (const p of parsed) {
      if (isRowError(p)) {
        errors.push({ rowNumber: p.rowNumber, kind: 'error', defaultAction: null, localDate: null, amount: null, direction: null, description: (JSON.parse(p.raw) as string[]).map((c) => c.trim()).filter(Boolean).join(' · ').slice(0, 120), reference: null, error: p.error, match: null });
        continue;
      }
      const base = dedupeMaterial(account.id, p, 0);
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      good.push({ row: p, key: sha256Hex(dedupeMaterial(account.id, p, occurrence)) });
    }
    const existing = await r.imports.existingDedupeKeys('csv_import', good.map((g) => g.key));
    const claimed = new Set<string>();
    const rows: Analysed[] = [];
    for (const { row, key } of good) {
      const base: PreviewRow = { rowNumber: row.rowNumber, kind: 'new', defaultAction: 'create', localDate: row.localDate, amount: row.amount, direction: row.direction, description: row.description, reference: row.reference, error: null, match: null };
      if (existing.has(key)) {
        rows.push({ parsed: row, key, preview: { ...base, kind: 'already_imported', defaultAction: null }, candidates: [] });
        continue;
      }
      const pool = (await r.imports.matchPool({ accountId: account.id, amount: row.amount, localDate: row.localDate })).filter((t) => !claimed.has(t.id));
      const decision = decideMatch(
        { amount: row.amount, direction: row.direction, localDate: row.localDate, reference: row.reference, accountId: account.id, merchant: row.description },
        pool.map((t) => ({ id: t.id, type: t.type, amount: t.amount, localDate: t.localDate, reference: t.reference, accountIds: t.entries.map((e) => e.accountId), description: t.description, hasEvidenceFromSameSource: t.hasCsvEvidence })),
      );
      const describe = (txId: string, score: number, signals: MatchSignal[]) => {
        const t = pool.find((x) => x.id === txId)!;
        return { transactionId: txId, description: t.description, localDate: t.localDate, score, signals };
      };
      if (decision.kind === 'auto_link') {
        claimed.add(decision.transactionId);
        rows.push({ parsed: row, key, preview: { ...base, kind: 'auto_link', defaultAction: null, match: describe(decision.transactionId, 100, ['reference', 'account']) }, candidates: [] });
      } else if (decision.kind === 'review') {
        const top = decision.candidates[0]!;
        const candidates = decision.candidates.map((c) => ({ transactionId: c.transactionId, score: c.score.score, signals: c.score.signals }));
        rows.push({ parsed: row, key, preview: { ...base, kind: 'duplicate', defaultAction: 'review', match: describe(top.transactionId, top.score.score, top.score.signals) }, candidates });
      } else {
        // A card credit is usually a bill payment (a transfer you may already have); let the user decide instead of creating income.
        const action: RowAction = account.kind === 'credit_card' && row.direction === 'credit' ? 'review' : 'create';
        rows.push({ parsed: row, key, preview: { ...base, defaultAction: action }, candidates: [] });
      }
    }
    return ok({ account, sha, rows, errors, alreadyImportedAt: previous?.committedAt ?? null });
  }

  function summarise(a: { account: Account; sha: string; rows: Analysed[]; errors: PreviewRow[]; alreadyImportedAt: number | null }): ImportPreview {
    const rows = [...a.errors, ...a.rows.map((x) => x.preview)].sort((x, y) => x.rowNumber - y.rowNumber);
    const counts = { total: rows.length, error: 0, already_imported: 0, auto_link: 0, duplicate: 0, new: 0 };
    for (const r of rows) counts[r.kind]++;
    const dates = a.rows.map((x) => x.parsed.localDate).sort();
    return { accountName: a.account.name, fileSha256: a.sha, alreadyImportedAt: a.alreadyImportedAt, rows, counts, period: dates.length ? { start: dates[0]!, end: dates[dates.length - 1]! } : null };
  }

  /** Step 2: parse, find duplicates and candidates. Read-only: cancelling leaves nothing behind. */
  async function preview(input: unknown): Promise<Result<ImportPreview, AppError>> {
    const parsed = parseInput(importInput, input);
    if (!parsed.ok) return parsed;
    const a = await analyse(repos, parsed.value);
    return a.ok ? ok(summarise(a.value)) : a;
  }

  /**
   * Step 3: one unit of work. Every parsed row the user did not skip becomes evidence; transactions are created only for rows the user
   * left on "create" (D-012) and existing ones are linked only by the exact rule. Re-importing the same rows is a no-op.
   */
  async function commit(input: unknown): Promise<Result<ImportOutcome, AppError>> {
    const parsed = parseInput(commitInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const createdTxIds: string[] = [];
    let result: Result<ImportOutcome, AppError>;
    try {
      result = await uow.run(async (r): Promise<Result<ImportOutcome, AppError>> => {
        const a = await analyse(r, v);
        if (!a.ok) return a;
        const { account } = a.value;
        const now = clock.now();
        const tz = clock.tzOffsetMin();
        const [uncategorised, uncategorisedIncome] = await Promise.all([r.categories.findSystem('expense', 'Uncategorised'), r.categories.findSystem('income', 'Uncategorised income')]);
        if (!uncategorised || !uncategorisedIncome) throw new Error('System categories missing');
        const categories = await r.categories.list({});
        const memory = await makeMerchantMemory(r, clock).merchantMemoryForMany(a.value.rows.map((x) => x.parsed.description));
        let uncategorisedCount = 0;
        const s = v.statement ?? null;
        const closing = s?.closingBalance != null ? openingBalanceFromInput(account.kind, assertPaise(s.closingBalance)) : null;
        const summary = summarise(a.value);
        const batch: ImportBatch = {
          id: ids.uuid(), accountId: account.id, fileName: v.fileName, fileSha256: a.value.sha, fileSizeBytes: Math.max(1, v.fileText.length), columnMapping: JSON.stringify(v.mapping),
          dateFormat: v.dateFormat, status: 'committed', rowCount: summary.counts.total, parsedCount: a.value.rows.length, errorCount: summary.counts.error,
          duplicateCount: summary.counts.already_imported, linkedCount: 0, createdCount: 0, reviewCount: 0,
          statementPeriodStart: (s?.periodStart as LocalDate | null | undefined) ?? summary.period?.start ?? null,
          statementPeriodEnd: (s?.periodEnd as LocalDate | null | undefined) ?? summary.period?.end ?? null,
          statementClosingBalance: closing, createdAt: now, committedAt: now,
        };
        await r.imports.insertBatch(batch, now);

        for (const x of a.value.rows) {
          const p = x.parsed;
          if (x.preview.kind === 'already_imported') continue;
          const action = v.actions[String(p.rowNumber)] ?? x.preview.defaultAction ?? 'review';
          // Nothing is kept of a skipped row, so importing the file again offers it again.
          if (x.preview.kind !== 'auto_link' && action === 'skip') continue;
          const evidence: Evidence = {
            id: ids.uuid(), source: 'csv_import', dedupeKey: x.key, importBatchId: batch.id, rowNumber: p.rowNumber, rawText: p.raw, receivedAt: now,
            localDate: p.localDate, amount: p.amount, direction: p.direction, reference: p.reference, merchant: p.description, balance: p.balance,
            accountId: account.id, state: 'needs_review', transactionId: null, linkMethod: null,
          };
          if (x.preview.kind === 'auto_link') {
            await r.imports.insertEvidence({ ...evidence, state: 'linked', transactionId: x.preview.match!.transactionId, linkMethod: 'auto_exact' }, now);
            await r.audit.record({ id: ids.uuid(), entityType: 'evidence', entityId: evidence.id, action: 'link', reason: 'auto_exact', after: { transactionId: x.preview.match!.transactionId }, at: now });
            batch.linkedCount++;
            continue;
          }
          if (action === 'create') {
            // Card bills, cash and refunds are not spending or income (FINANCIAL_RULES §5.1): they move the balance and wait to be sorted.
            // So does a merchant remembered as something else; the user's last choice, then a known name, files the rest.
            const incoming = p.direction === 'credit';
            const kind = incoming ? 'income' : 'expense';
            const found = memory[merchantKeyOf(p.description) ?? ''];
            const known = found && (incoming || FITS.debit.includes(found.targetType)) ? found : null;
            const own = looksLikeOwnMoney(p.description, account.kind, p.direction) || (!!known && known.targetType !== kind);
            const type = !own ? kind : incoming ? 'unclassified_incoming' : 'unclassified_outgoing';
            const guess = guessCategoryName(payeeOf(p.description), incoming);
            const filedAs = own ? null : known?.categoryId ?? categories.find((c) => c.kind === kind && c.name === guess)?.id ?? (incoming ? uncategorisedIncome : uncategorised).id;
            if (filedAs === uncategorised.id || filedAs === uncategorisedIncome.id) uncategorisedCount++;
            const built = buildLedgerEntries({ type, amount: p.amount, account });
            if (!built.ok) throw new Abort(built.error); // returning would commit the rows written so far
            const tx: Transaction = {
              id: ids.uuid(), type, status: 'completed', amount: p.amount, occurredAt: noonOf(p.localDate, tz), tzOffsetMin: tz, localDate: p.localDate,
              description: p.description, categoryId: filedAs, notes: null, reference: p.reference,
              refundOfId: null, parentId: null, adjustmentReason: null, source: 'csv_import', importBatchId: batch.id, needsReview: own, deletedAt: null,
              deletedReason: null, createdAt: now, updatedAt: now,
            };
            await r.transactions.insert(tx, built.value.map((e) => ({ ...e, id: ids.uuid(), transactionId: tx.id })));
            await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: tx.id, action: 'create', reason: 'csv_import', after: tx, at: now });
            await r.imports.insertEvidence({ ...evidence, state: 'created_transaction', transactionId: tx.id, linkMethod: 'user_created' }, now);
            batch.createdCount++;
            createdTxIds.push(tx.id);
          } else {
            await r.imports.insertEvidence(evidence, now);
            for (const c of x.candidates) await r.imports.insertCandidate({ id: ids.uuid(), evidenceId: evidence.id, transactionId: c.transactionId, score: c.score, reasons: c.signals, status: 'open' }, now);
            batch.reviewCount++;
          }
        }
        await r.imports.setBatchCounts(batch.id, { linked: batch.linkedCount, created: batch.createdCount, review: batch.reviewCount }, now);
        // Import-driven reconciliation: the statement's closing balance is checked against Paisa's balance on the period end.
        if (closing !== null && batch.statementPeriodEnd && batch.statementPeriodEnd >= account.openingBalanceDate)
          await recordReconciliation(r, ctx, { account, statementDate: batch.statementPeriodEnd, statementBalance: closing, importBatchId: batch.id, note: `Statement ${batch.fileName}` });
        await r.collection.recordEvent('csv_import', { ok: true }, now);
        return ok({ ...batch, uncategorisedCount });
      });
    } catch (e) {
      if (e instanceof Abort) return err(e.error);
      // The unit of work rolled back; record the failure for Collection health, then surface the error.
      await repos.collection.recordEvent('csv_import', { ok: false, message: 'A statement import failed. Nothing was saved.' }, clock.now()).catch(() => undefined);
      throw e;
    }
    if (result.ok) {
      events.emit('transactions', 'accounts', 'collection');
      // One chip per row would bury the tray, so a multi-row statement stays quiet: the import
      // summary screen is the confirmation for a batch. A single row still gets its notification.
      if (ctx.tracker && createdTxIds.length === 1) {
        const accountName = ctx.resolveAccountLabel ? await ctx.resolveAccountLabel(result.value.accountId) : null;
        for (const txId of createdTxIds) {
          const tx = await repos.transactions.findById(txId);
          if (!tx) continue;
          await ctx.tracker
            .showTransactionTracked({
              transactionId: tx.id,
              type: tx.type,
              status: tx.status,
              amount: tx.amount,
              description: tx.description,
              accountName,
              source: 'csv_import',
              needsAttention: tx.needsReview || tx.status === 'unknown',
            })
            .catch(() => undefined);
        }
      }
    }
    return result;
  }

  return { inspect, savedMapping, preview, commit };
}
