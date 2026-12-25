import { z } from 'zod';
import { daysBetween, isLocalDate, toLocalDate, type EpochMs, type LocalDate } from '../../domain/dates/localDate';
import { invariant, notFound, type AppError } from '../../domain/errors';
import { buildLedgerEntries } from '../../domain/ledger/buildLedger';
import { decideMatch, refKey, scoreMatch, type CandidateTx, type EvidenceProbe, type MatchScore } from '../../domain/matching/matchScore';
import { subtractPaise, type Paise } from '../../domain/money/paise';
import {
  isUnclassified,
  normalizeReference,
  resolveObservedStatus,
  type Transaction,
  type TxStatus,
} from '../../domain/transactions/transaction';
import {
  NOTIFICATION_PARSER_VERSION,
  parseBankSmsObservation,
  parseNotificationObservation,
  SMS_PARSER_VERSION,
} from '../../domain/connectivity/observationParsers';
import { parseReceiptText, RECEIPT_PARSER_VERSION } from '../../domain/connectivity/receiptParser';
import { findPaymentAppByName, findPaymentAppByPackage, INDIAN_BANKS } from '../../domain/connectivity/bankRegistry';
import { AUTO_FILE_KEY, awaitsSorting, canClassify, guessCategoryName, isCapturedSource, isUnattendedSource, looksLikeOwnMoney } from '../../domain/transactions/autoFile';
import { FITS, merchantKeyOf } from '../../domain/transactions/merchantMemory';
import type { Account } from '../../domain/accounts/account';
import { sha256Hex } from '../../shared/sha256';
import { err, ok, type Result } from '../../shared/result';
import type { TrackerSource } from '../ports/platform';
import type { Evidence, PaymentSource, TransactionWithEntries, VaultRepositories } from '../ports/repositories';
import { id, optionalId } from '../schemas';
import { parseInput } from '../validate';
import type { VaultContext } from './context';
import { makeMerchantMemory } from './catalog';
import { noonOf } from './reconciliation';

export type ObservationInput = {
  source: 'notification' | 'sms' | 'account_aggregator' | 'share_intent';
  externalEventId?: string | null;
  packageName?: string | null;
  paymentAppName?: string | null;
  sender?: string | null;
  title?: string | null;
  rawText: string;
  occurredAt?: EpochMs;
  localDate?: LocalDate | null;
  parserVersion?: string;
  /** Explicit accountId when known from an authorized bank provider (AA) or user-confirmed share. */
  accountId?: string | null;
  /** The user has already said this is not the payment it looks like. The same reference still links. */
  notDuplicate?: boolean;
  /** Structured fields when supplied by AA provider (overrides regex parsing). */
  structured?: {
    amountPaise: Paise;
    direction: 'debit' | 'credit';
    status: TxStatus;
    reference?: string | null;
    merchant?: string | null;
    balancePaise?: Paise | null;
    balanceType?: 'available' | 'ledger' | null;
    availableCreditPaise?: Paise | null;
    accountHintLast4?: string | null;
  };
};

/** Same reference and amount, compatible direction (or a reversal of the original). */
const sameEvent = (s: MatchScore | null, isReversal: boolean) => Boolean(s?.signals.includes('reference') && (isReversal || s.signals.includes('direction')));

/**
 * A bank message about money coming back, with no original it belongs to, is an ordinary credit: a `reversed` row counts as zero
 * and would lose it. Shared receipts and provider rows keep the status their screen or bank gave.
 */
const postedStatus = (status: TxStatus, direction: Evidence['direction'], source: Evidence['source']): TxStatus =>
  status === 'reversed' && direction === 'credit' && (source === 'sms' || source === 'notification') ? 'completed' : status;

const isMoneyIn = (t: Pick<Transaction, 'type'>) => t.type === 'income' || t.type === 'refund' || t.type === 'unclassified_incoming';

export type IngestionOutcome =
  | { kind: 'duplicate_ignored'; evidenceId: string | null }
  | { kind: 'parse_failed_needs_review'; evidenceId: string }
  | { kind: 'matched_existing'; evidenceId: string; transactionId: string; statusUpdated: boolean }
  | { kind: 'needs_review_candidates'; evidenceId: string; candidateCount: number }
  | { kind: 'needs_review_ambiguous_account'; evidenceId: string; paymentSourceName: string | null }
  | { kind: 'created_unclassified'; evidenceId: string; transactionId: string; accountId: string };

/**
 * Evidence-driven ingestion pipeline (§4, §6, §7, §11).
 * Adapters never write directly to the ledger; every incoming record is persisted as
 * transaction_evidence first, deduplicated idempotently, matched deterministically,
 * and posted only as `unclassified_incoming` or `unclassified_outgoing` when new.
 */
export function ingestionUseCases(ctx: VaultContext) {
  const { repos, uow, clock, ids, events } = ctx;

  /** Applies a later observation's status to the transaction it was linked to; stale regressions are ignored. */
  async function applyObservedStatus(r: VaultRepositories, tx: TransactionWithEntries, observed: TxStatus, reason: string, now: EpochMs, rawText: string): Promise<boolean> {
    const resolution = resolveObservedStatus(tx.status, observed);
    if (!resolution.changed) return false;
    await r.transactions.setStatus(tx.id, resolution.nextStatus, now);
    await r.audit.record({
      id: ids.uuid(),
      entityType: 'transaction',
      entityId: tx.id,
      action: 'status_change',
      before: { status: tx.status },
      after: { status: resolution.nextStatus },
      reason,
      at: now,
    });
    if (resolution.nextStatus === 'completed' && isUnclassified(tx.type) && tx.entries[0]) {
      const account = await r.accounts.findById(tx.entries[0].accountId);
      const { entries, ...plain } = tx;
      const filed = account && (await autoFile(r, { ...plain, status: 'completed' }, account, rawText));
      if (filed) await r.transactions.replace({ ...plain, ...filed, status: 'completed', updatedAt: now }, entries);
    }
    return true;
  }

  const autoFiling = async (r: VaultRepositories) => (await r.settings.get<boolean>(AUTO_FILE_KEY)) !== false;

  const uncategorised = (r: VaultRepositories, type: 'income' | 'expense') => r.categories.findSystem(type, type === 'income' ? 'Uncategorised income' : 'Uncategorised');

  /**
   * Files a captured payment as spending or income so reports include it with no typing: the user's last choice
   * for this merchant, then a known merchant name, then "Uncategorised" (flagged for review).
   * Returns null when it must stay unclassified.
   */
  async function autoFile(r: VaultRepositories, tx: Transaction, account: Account, rawText: string) {
    if (tx.status !== 'completed' || !isCapturedSource(tx.source) || !(await autoFiling(r))) return null;
    const incoming = tx.type === 'unclassified_incoming';
    if (looksLikeOwnMoney(rawText, account.kind, incoming ? 'credit' : 'debit')) return null;
    const type = incoming ? ('income' as const) : ('expense' as const);
    const found = await makeMerchantMemory(r, clock).merchantMemoryFor(tx.description);
    // A remembered refund says nothing about the next purchase. Money back from a shop the user buys from is likely a refund, so that still waits.
    const memory = found && (incoming || FITS.debit.includes(found.targetType)) ? found : null;
    if (memory && memory.targetType !== type) return null; // a remembered transfer or refund stays one tap in the queue
    const cats = await r.categories.list({ kind: type });
    // A salary alert often names the employer only in the message body, never in the merchant.
    const guess = memory ? null : guessCategoryName(incoming ? `${tx.description} ${rawText}` : tx.description, incoming);
    const known = cats.find((c) => (memory ? c.id === memory.categoryId : c.name === guess));
    const category = known ?? (await uncategorised(r, type));
    if (!category) return null;
    // Filed so reports count it at once, and left in Pending until the user ticks it.
    return { type, categoryId: category.id, needsReview: true };
  }

  /** What to file a payment as now that it has a name; null when it already has a real category or nothing better is known. */
  async function refile(r: VaultRepositories, tx: TransactionWithEntries, description: string, rawText: string) {
    const account = tx.entries[0] && (await r.accounts.findById(tx.entries[0].accountId));
    if (!account || !awaitsSorting(tx)) return null;
    const type = isMoneyIn(tx) ? ('income' as const) : ('expense' as const);
    if (!isUnclassified(tx.type) && tx.categoryId !== (await uncategorised(r, type))?.id) return null;
    // Every message counts: the first may have said "cash" or "refund" where this one does not.
    const texts = [...(await r.imports.evidenceForTransaction(tx.id)).map((e) => e.rawText ?? ''), rawText].join('\n');
    return autoFile(r, { ...tx, description, type: type === 'income' ? 'unclassified_incoming' : 'unclassified_outgoing' }, account, texts);
  }

  /** The bank's SMS often has no payee; the app's alert for the same payment does. */
  async function nameFrom(r: VaultRepositories, tx: TransactionWithEntries, seen: Pick<Evidence, 'merchant' | 'rawText' | 'source'>, now: EpochMs): Promise<TransactionWithEntries> {
    if (!tx.needsReview || !seen.merchant || merchantKeyOf(tx.description) !== null) return tx;
    const { entries, ...plain } = tx;
    const named = { description: seen.merchant, ...(await refile(r, tx, seen.merchant, seen.rawText)) };
    await r.transactions.replace({ ...plain, ...named, updatedAt: now }, entries);
    await r.audit.record({
      id: ids.uuid(), entityType: 'transaction', entityId: tx.id, action: 'update', reason: `named:${seen.source}`,
      before: { description: plain.description, type: plain.type, categoryId: plain.categoryId }, after: named, at: now,
    });
    return { ...tx, ...named, updatedAt: now };
  }

  /** Alerts of this same payment that came first and waited for an account: the shared reference now says which account, and teaches it to their app. */
  async function linkWaitingAlerts(r: VaultRepositories, txId: string, seen: { amount: Paise; direction: 'debit' | 'credit'; reference: string | null; accountId: string }, now: EpochMs) {
    const ref = refKey(seen.reference);
    if (!ref) return;
    for (const e of await r.imports.waitingAlerts(seen)) {
      if (refKey(e.reference) !== ref || (e.accountId && e.accountId !== seen.accountId) || e.parsedStatus === 'failed' || e.parsedStatus === 'reversed') continue;
      const tx = await r.transactions.findById(txId);
      if (!tx || tx.status === 'failed' || tx.status === 'reversed') return;
      const named = await nameFrom(r, tx, e, now);
      await r.imports.updateEvidenceAccount(e.id, seen.accountId, now);
      await r.imports.setEvidenceState(e.id, { state: 'linked', transactionId: txId, linkMethod: 'auto_exact' }, now);
      await r.imports.decideCandidates(e.id, txId, now);
      if (e.parsedStatus) await applyObservedStatus(r, named, e.parsedStatus, `evidence:${e.source}`, now, e.rawText);
      if (e.paymentSourceId) {
        await r.paymentSources.upsertMapping(
          e.paymentSourceId,
          { accountId: seen.accountId, isDefault: false, vpa: null, confidence: 85, learnedFromEvidence: true, confirmedByUserAt: null },
          ids.uuid(),
          now,
        );
      }
    }
  }

  /** A UPI reference seen leaving one of the user's accounts and arriving in another is one transfer. */
  async function mergeSelfTransfer(r: VaultRepositories, account: Account, seen: { amount: Paise; localDate: LocalDate; reference: string | null; direction: 'debit' | 'credit'; status: TxStatus }) {
    if (!seen.reference || seen.status !== 'completed' || !(await autoFiling(r))) return null;
    const incoming = seen.direction === 'credit';
    const opposite: Transaction['type'][] = incoming ? ['expense', 'unclassified_outgoing'] : ['income', 'unclassified_incoming'];
    const other = (await r.imports.matchPoolAllAccounts({ amount: seen.amount, localDate: seen.localDate })).find(
      (t) => refKey(t.reference) === refKey(seen.reference) && t.status === 'completed' && isUnattendedSource(t.source) && opposite.includes(t.type) && t.entries[0]?.accountId !== account.id,
    );
    if (!other) return null;
    const theirs = await r.accounts.findById(other.entries[0]!.accountId);
    if (!theirs) return null;
    const built = buildLedgerEntries({ type: 'transfer', amount: seen.amount, from: incoming ? theirs : account, to: incoming ? account : theirs });
    if (!built.ok) return null;
    const { entries: _old, evidenceSources: _sources, ...before } = other;
    const after: Transaction = { ...before, type: 'transfer', categoryId: null, needsReview: false, updatedAt: clock.now() };
    await r.transactions.replace(after, built.value.map((e) => ({ ...e, id: ids.uuid(), transactionId: after.id })));
    await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: after.id, action: 'update', reason: 'auto_self_transfer', before, after, at: after.updatedAt });
    return after.id;
  }

  async function ensurePaymentSource(
    r: VaultRepositories,
    appName: string | null,
    packageName: string | null,
    now: EpochMs,
  ): Promise<PaymentSource | null> {
    if (!appName && !packageName) return null;
    const known = findPaymentAppByPackage(packageName) ?? findPaymentAppByName(appName);
    const resolvedName = known?.name ?? appName;
    if (!resolvedName) return null;
    const existing = await r.paymentSources.findByNameOrPackage(resolvedName, known?.packageName ?? packageName);
    if (existing) return existing;
    const created: Omit<PaymentSource, 'mappings'> = {
      id: ids.uuid(),
      name: resolvedName,
      kind: known?.kind ?? 'upi_app',
      packageName: known?.packageName ?? packageName ?? null,
      lastUsedAt: now,
      archivedAt: null,
    };
    await r.paymentSources.insert(created, now);
    return { ...created, mappings: [] };
  }

  /**
   * Resolves the underlying financial account ONLY when unambiguous evidence exists:
   * 1. Explicit accountId (e.g. from Account Aggregator).
   * 2. Stored-value wallet event (e.g. FamApp wallet) -> matches wallet account, never a bank account.
   * 3. Explicit last4 match (unique non-archived account with those digits, or the only one of them at the sender's bank).
   * 4. Explicit VPA alias in account_aliases, when no account number is shown (it is usually the other party's).
   * 5. Payment source has exactly 1 non-archived mapped account (never guesses if > 1), unless the message
   *    shows digits that are not that account's.
   */
  async function resolveAccountId(
    r: VaultRepositories,
    opts: {
      explicitAccountId?: string | null;
      last4: string | null;
      vpa: string | null;
      sender: string | null;
      isStoredValueWalletEvent: boolean;
      paymentSource: PaymentSource | null;
    },
  ): Promise<string | null> {
    if (opts.explicitAccountId) {
      const a = await r.accounts.findById(opts.explicitAccountId);
      if (a && !a.archivedAt) return a.id;
    }
    if (opts.isStoredValueWalletEvent && opts.paymentSource) {
      const all = await r.accounts.list();
      const wallet = all.find(
        (a) => a.kind === 'wallet' && (a.institution?.toLowerCase().includes(opts.paymentSource!.name.toLowerCase()) || a.name.toLowerCase().includes(opts.paymentSource!.name.toLowerCase())),
      );
      if (wallet) return wallet.id;
      return null;
    }
    if (opts.last4) {
      const byLast4 = await r.accounts.findByLast4(opts.last4);
      if (byLast4.length === 1) return byLast4[0]!.id;
      const bank = INDIAN_BANKS.find((b) => opts.sender?.toLowerCase().includes(b.id));
      const atBank = bank ? byLast4.filter((a) => a.institution === bank.name || a.institution?.toLowerCase().includes(bank.id)) : [];
      if (atBank.length === 1) return atBank[0]!.id;
    } else if (opts.vpa) {
      const byVpa = await r.accounts.findByAlias('vpa', opts.vpa);
      if (byVpa) return byVpa.id;
    }
    const mappings = opts.paymentSource?.mappings ?? [];
    if (mappings.length) {
      const [mapped, ...others] = (await r.accounts.list()).filter((a) => mappings.some((m) => m.accountId === a.id));
      const otherAccount = opts.last4 && mapped?.last4 && !mapped.last4.endsWith(opts.last4);
      if (mapped && !others.length && !otherAccount) return mapped.id;
    }
    return null;
  }

  async function ingestObservation(input: ObservationInput): Promise<Result<IngestionOutcome, AppError>> {
    const now = clock.now();
    const tz = clock.tzOffsetMin();
    const explicitLocalDate = input.localDate && isLocalDate(input.localDate) ? input.localDate : null;
    const occurredAt = input.occurredAt ?? (explicitLocalDate && explicitLocalDate !== toLocalDate(now, tz) ? noonOf(explicitLocalDate, tz) : now);
    const localDate = explicitLocalDate ?? toLocalDate(occurredAt, tz);

    const parsed = input.structured
      ? {
          amountPaise: input.structured.amountPaise,
          currency: 'INR' as const,
          direction: input.structured.direction,
          status: input.structured.status,
          reference: normalizeReference(input.structured.reference),
          accountHintLast4: input.structured.accountHintLast4 ?? null,
          vpaHint: null,
          merchant: input.structured.merchant ?? null,
          balancePaise: input.structured.balancePaise ?? null,
          balanceType: input.structured.balanceType ?? null,
          paymentApp: null,
          isStoredValueWalletEvent: false,
          confidence: 100,
          parseError: null,
        }
      : input.source === 'notification'
        ? parseNotificationObservation({ packageName: input.packageName, title: input.title, body: input.rawText })
        : input.source === 'share_intent'
          ? (() => {
              const r = parseReceiptText(input.rawText);
              return {
                amountPaise: r.amountPaise,
                currency: 'INR' as const,
                direction: r.direction,
                status: r.status,
                reference: r.reference,
                accountHintLast4: r.accountHintLast4,
                vpaHint: null,
                merchant: r.merchant,
                balancePaise: null,
                balanceType: null,
                paymentApp: null,
                isStoredValueWalletEvent: false,
                confidence: r.confidence,
                parseError: !r.amountPaise ? 'Could not extract amount from receipt.' : !r.direction ? 'Could not determine debit or credit.' : null,
              };
            })()
          : parseBankSmsObservation({ sender: input.sender, body: input.rawText });

    const parserVersion =
      input.source === 'share_intent'
        ? RECEIPT_PARSER_VERSION
        : input.structured
          ? (input.parserVersion ?? 'provider')
          : input.source === 'notification'
            ? NOTIFICATION_PARSER_VERSION
            : SMS_PARSER_VERSION;

    const dedupeBase = [
      input.source,
      input.externalEventId ?? '',
      input.accountId ?? '',
      localDate,
      String(parsed.amountPaise ?? ''),
      parsed.reference ?? '',
      input.rawText.trim(),
    ].join('|');
    let dedupeKey = sha256Hex(dedupeBase);

    const result = await uow.run(async (r): Promise<IngestionOutcome> => {
      // "Last captured" on Home/Collection comes from here: a real event reached the vault from this source.
      if (input.source === 'sms' || input.source === 'notification') await r.collection.recordEvent(input.source, { ok: true }, now);
      if (input.externalEventId && (await r.imports.hasExternalEventId(input.source, input.externalEventId))) {
        return { kind: 'duplicate_ignored', evidenceId: null };
      }
      for (let again = 1; (await r.imports.existingDedupeKeys(input.source, [dedupeKey])).has(dedupeKey); again++) {
        // Sharing is a deliberate act, so a receipt that was crossed can be added again, and so can one with no reference
        // that the user says is a different payment. Messages that repeat on their own cannot.
        const different = input.notDuplicate && !parsed.reference;
        const crossed =
          input.source === 'share_intent' && parsed.amountPaise && (await r.imports.ignoredEvidence({ amount: parsed.amountPaise, localDate })).some((e) => e.dedupeKey === dedupeKey);
        if (!different && !crossed) return { kind: 'duplicate_ignored', evidenceId: null };
        dedupeKey = sha256Hex(`${dedupeBase}|${again}`);
      }

      const paymentSource =
        input.source === 'notification' || input.source === 'share_intent'
          ? await ensurePaymentSource(r, input.paymentAppName ?? parsed.paymentApp?.name ?? null, input.packageName ?? null, now)
          : null;

      const resolvedAccountId = await resolveAccountId(r, {
        explicitAccountId: input.accountId,
        last4: parsed.accountHintLast4,
        vpa: parsed.vpaHint,
        sender: input.sender ?? null,
        isStoredValueWalletEvent: parsed.isStoredValueWalletEvent,
        paymentSource,
      });

      const evidenceId = ids.uuid();
      const baseEvidence: Evidence = {
        id: evidenceId,
        source: input.source,
        dedupeKey,
        externalEventId: input.externalEventId ?? null,
        paymentSourceId: paymentSource?.id ?? null,
        importBatchId: null,
        rowNumber: null,
        rawText: input.rawText,
        sender: input.sender ?? null,
        receivedAt: now,
        occurredAt,
        localDate,
        amount: parsed.amountPaise,
        currency: 'INR',
        direction: parsed.direction,
        parsedStatus: parsed.status,
        reference: parsed.reference,
        accountHint: parsed.accountHintLast4 ?? parsed.vpaHint ?? null,
        merchant: parsed.merchant,
        balance: parsed.balancePaise,
        balanceType: parsed.balanceType,
        parseConfidence: parsed.confidence,
        parserVersion,
        parseError: parsed.parseError,
        accountId: resolvedAccountId,
        state: 'needs_review',
        transactionId: null,
        linkMethod: null,
      };

      if (!parsed.amountPaise || !parsed.direction) {
        await r.imports.insertEvidence(baseEvidence, now);
        return { kind: 'parse_failed_needs_review', evidenceId };
      }

      // The bank's own balance is news whether the payment is new or already known from its app.
      const named = resolvedAccountId && parsed.balancePaise !== null && parsed.balanceType ? await r.accounts.findById(resolvedAccountId) : null;
      if (named && (named.bankBalanceAt ?? 0) <= occurredAt) {
        await r.accounts.updateBankBalance(
          named.id,
          {
            bankBalance: parsed.balancePaise!,
            bankBalanceType: parsed.balanceType!,
            bankBalanceSource: input.source,
            bankBalanceAt: occurredAt,
            availableCredit: input.structured?.availableCreditPaise ?? null,
          },
          now,
        );
      }

      // Build candidate pool: same account if resolved, otherwise cross-account pool for cross-source UTR/amount matching
      const probe: EvidenceProbe = {
        amount: parsed.amountPaise,
        direction: parsed.direction,
        localDate,
        reference: parsed.reference,
        accountId: resolvedAccountId,
        merchant: parsed.merchant,
        isReversal: parsed.status === 'reversed',
      };

      const pool = resolvedAccountId
        ? (await r.imports.matchPool({ accountId: resolvedAccountId, amount: parsed.amountPaise, localDate })).map((t) => ({
            ...t,
            hasEvidenceFromSameSource: false,
            evidenceSources: [] as Evidence['source'][],
          }))
        : await r.imports.matchPoolAllAccounts({ amount: parsed.amountPaise, localDate });

      // Check existing evidence on each candidate so we know if same source already linked
      const candidatesWithSource: (CandidateTx & { hasEvidenceFromSameSource: boolean; entriesAccountIds: string[] })[] = [];
      for (const t of pool) {
        const evs = await r.imports.evidenceForTransaction(t.id);
        candidatesWithSource.push({
          id: t.id,
          type: t.type,
          amount: t.amount,
          localDate: t.localDate,
          reference: t.reference,
          accountIds: t.entries.map((e) => e.accountId),
          description: t.description,
          // Apps repeat and re-share one payment, so a repeated source only blocks auto-linking for provider feeds
          // (where two rows with one reference can be two postings).
          hasEvidenceFromSameSource: input.source === 'account_aggregator' && evs.some((e) => e.source === input.source),
          entriesAccountIds: t.entries.map((e) => e.accountId),
        });
      }

      // Cross-source exact UTR + amount match even when payment app notification lacked accountId
      let matchedTxId: string | null =
        parsed.reference && input.source !== 'account_aggregator'
          ? await r.imports.recordedFrom({ amount: parsed.amountPaise, direction: parsed.direction, reference: parsed.reference })
          : null;
      if (!matchedTxId && parsed.reference && resolvedAccountId && input.source === 'share_intent') {
        // The account picked for a receipt may not be the one its payment is on.
        const same = (await r.imports.matchPoolAllAccounts({ amount: parsed.amountPaise, localDate })).filter((t) =>
          sameEvent(scoreMatch(probe, { ...t, accountIds: t.entries.map((e) => e.accountId) }), parsed.status === 'reversed'),
        );
        if (same.length === 1) matchedTxId = same[0]!.id;
      }
      if (matchedTxId) {
        // Same message as before; the user may have corrected the amount since.
      } else if (resolvedAccountId) {
        const decision = decideMatch(probe, candidatesWithSource);
        if (decision.kind === 'auto_link') matchedTxId = decision.transactionId;
        else if (decision.kind === 'review' && !input.notDuplicate) {
          await r.imports.insertEvidence(baseEvidence, now);
          for (const c of decision.candidates) {
            await r.imports.insertCandidate({ id: ids.uuid(), evidenceId, transactionId: c.transactionId, score: c.score.score, reasons: c.score.signals, status: 'open' }, now);
          }
          return { kind: 'needs_review_candidates', evidenceId, candidateCount: decision.candidates.length };
        }
      } else if (parsed.reference) {
        const exactCrossSource = candidatesWithSource.filter(
          (c) => !c.hasEvidenceFromSameSource && sameEvent(scoreMatch(probe, c), parsed.status === 'reversed'),
        );
        if (exactCrossSource.length === 1) {
          matchedTxId = exactCrossSource[0]!.id;
        }
      }

      if (matchedTxId) {
        let existingTx = await r.transactions.findById(matchedTxId);
        if (existingTx) existingTx = await nameFrom(r, existingTx, baseEvidence, now);
        // The payment's own account, not one guessed from the app, so a wrong guess is not learned again.
        const on = existingTx?.entries.map((e) => e.accountId) ?? [];
        const resolvedAcc = resolvedAccountId && on.includes(resolvedAccountId) ? resolvedAccountId : (on[0] ?? resolvedAccountId);
        await r.imports.insertEvidence(
          { ...baseEvidence, accountId: resolvedAcc, state: 'linked', transactionId: matchedTxId, linkMethod: 'auto_exact' },
          now,
        );
        let statusUpdated = false;
        if (existingTx && parsed.status) {
          // A second message about the same returned money confirms that credit; it does not reverse it.
          const observed = isMoneyIn(existingTx) ? postedStatus(parsed.status, parsed.direction, input.source) : parsed.status;
          statusUpdated = await applyObservedStatus(r, existingTx, observed, `evidence:${input.source}`, now, input.rawText);
        }
        // Learn payment_source -> account mapping automatically when reliable evidence links them
        if (paymentSource && resolvedAcc) {
          await r.paymentSources.upsertMapping(
            paymentSource.id,
            { accountId: resolvedAcc, isDefault: false, vpa: null, confidence: 85, learnedFromEvidence: true, confirmedByUserAt: null },
            ids.uuid(),
            now,
          );
        }
        if (resolvedAcc) await linkWaitingAlerts(r, matchedTxId, { amount: parsed.amountPaise, direction: parsed.direction, reference: parsed.reference, accountId: resolvedAcc }, now);
        return { kind: 'matched_existing', evidenceId, transactionId: matchedTxId, statusUpdated };
      }

      // The user crossed this payment already; its other announcement must not bring it back.
      if (input.source === 'sms' || input.source === 'notification') {
        const crossed = (await r.imports.ignoredEvidence({ amount: parsed.amountPaise, localDate })).some(
          (e) =>
            e.source !== input.source &&
            e.direction === parsed.direction &&
            (e.reference && parsed.reference ? refKey(e.reference) === refKey(parsed.reference) : Math.abs((e.occurredAt ?? e.receivedAt) - occurredAt) <= 3 * 60_000),
        );
        if (crossed) {
          await r.imports.insertEvidence({ ...baseEvidence, state: 'ignored' }, now);
          return { kind: 'duplicate_ignored', evidenceId };
        }
      }

      // If no account could be identified unambiguously, wait for user confirmation
      if (!resolvedAccountId) {
        await r.imports.insertEvidence(baseEvidence, now);
        // Also surface any cross-account candidates if amount+date+merchant matched
        for (const c of candidatesWithSource) {
          const s = scoreMatch(probe, c);
          if (s && s.score >= 25) {
            await r.imports.insertCandidate({ id: ids.uuid(), evidenceId, transactionId: c.id, score: s.score, reasons: s.signals, status: 'open' }, now);
          }
        }
        return { kind: 'needs_review_ambiguous_account', evidenceId, paymentSourceName: paymentSource?.name ?? null };
      }

      // Create provisional unclassified transaction (never auto-income or auto-expense!)
      const account = await r.accounts.findById(resolvedAccountId);
      if (!account || account.archivedAt) {
        await r.imports.insertEvidence(baseEvidence, now);
        return { kind: 'needs_review_ambiguous_account', evidenceId, paymentSourceName: paymentSource?.name ?? null };
      }

      const merged = await mergeSelfTransfer(r, account, {
        amount: parsed.amountPaise, localDate, reference: parsed.reference, direction: parsed.direction, status: parsed.status,
      });
      if (merged) {
        await r.imports.insertEvidence({ ...baseEvidence, state: 'linked', transactionId: merged, linkMethod: 'auto_exact' }, now);
        await linkWaitingAlerts(r, merged, { amount: parsed.amountPaise, direction: parsed.direction, reference: parsed.reference, accountId: account.id }, now);
        return { kind: 'matched_existing', evidenceId, transactionId: merged, statusUpdated: false };
      }

      const txType = parsed.direction === 'credit' ? 'unclassified_incoming' : 'unclassified_outgoing';
      const built = buildLedgerEntries({ type: txType, amount: parsed.amountPaise, account });
      if (!built.ok) {
        await r.imports.insertEvidence(baseEvidence, now);
        return { kind: 'parse_failed_needs_review', evidenceId };
      }

      const txId = ids.uuid();
      const tx: Transaction = {
        id: txId,
        type: txType,
        status: postedStatus(parsed.status, parsed.direction, input.source),
        amount: parsed.amountPaise,
        occurredAt,
        tzOffsetMin: tz,
        localDate,
        description: parsed.merchant || (parsed.direction === 'credit' ? 'Incoming transfer/receipt' : 'Outgoing payment'),
        categoryId: null,
        notes: null,
        reference: parsed.reference,
        refundOfId: null,
        parentId: null,
        adjustmentReason: null,
        source: input.source,
        importBatchId: null,
        needsReview: true,
        deletedAt: null,
        deletedReason: null,
        createdAt: now,
        updatedAt: now,
      };

      Object.assign(tx, await autoFile(r, tx, account, input.rawText));
      await r.transactions.insert(tx, built.value.map((e) => ({ ...e, id: ids.uuid(), transactionId: txId })));
      await r.imports.insertEvidence(
        { ...baseEvidence, state: 'created_transaction', transactionId: txId, linkMethod: 'auto_exact' },
        now,
      );
      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: txId, action: 'create', reason: `auto:${input.source}`, after: tx, at: now });

      if (paymentSource) {
        await r.paymentSources.upsertMapping(
          paymentSource.id,
          { accountId: account.id, isDefault: false, vpa: null, confidence: 85, learnedFromEvidence: true, confirmedByUserAt: null },
          ids.uuid(),
          now,
        );
      }

      await linkWaitingAlerts(r, txId, { amount: parsed.amountPaise, direction: parsed.direction, reference: parsed.reference, accountId: account.id }, now);
      return { kind: 'created_unclassified', evidenceId, transactionId: txId, accountId: account.id };
    });

    if (result.kind !== 'duplicate_ignored') {
      events.emit('transactions', 'accounts', 'paymentSources', 'collection');
      if (ctx.tracker && (result.kind === 'created_unclassified' || result.kind === 'matched_existing')) {
        const txId = 'transactionId' in result ? result.transactionId : null;
        if (txId) {
          const tx = await repos.transactions.findById(txId);
          if (tx) {
            const accountId = tx.entries[0]?.accountId ?? null;
            const accountName = ctx.resolveAccountLabel ? await ctx.resolveAccountLabel(accountId) : null;
            await ctx.tracker.showTransactionTracked({
              transactionId: tx.id,
              type: tx.type,
              status: tx.status,
              amount: tx.amount,
              description: tx.description,
              accountName,
              source: tx.source as TrackerSource,
              needsAttention: tx.needsReview || tx.status === 'unknown' || tx.status === 'pending' || tx.status === 'reversed',
            }).catch(() => undefined);
          }
        }
      }
    }
    return ok(result);
  }

  /**
   * User confirms which financial account an ambiguous evidence item belongs to,
   * creating an unclassified transaction and optionally recording a learned payment-source mapping.
   */
  async function confirmEvidenceAccount(input: { evidenceId: string; accountId: string }): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(z.object({ evidenceId: id, accountId: id }), input);
    if (!parsed.ok) return parsed;
    const { evidenceId, accountId } = parsed.value;

    const res = await uow.run(async (r): Promise<Result<Transaction, AppError>> => {
      const ev = await r.imports.findEvidence(evidenceId);
      if (!ev) return err(notFound('evidence'));
      if (ev.state !== 'new' && ev.state !== 'needs_review') return err(invariant('evidence.resolved', 'This item is already resolved.'));
      if (!ev.amount || !ev.direction) return err(invariant('evidence.incomplete', 'This item does not have a valid amount and direction.'));
      const account = await r.accounts.findById(accountId);
      if (!account || account.archivedAt) return err(notFound('account'));

      const now = clock.now();
      const tz = clock.tzOffsetMin();
      const localDate = ev.localDate ?? toLocalDate(now, tz);
      const learnAccount = async () => {
        if (!ev.paymentSourceId) return;
        await r.paymentSources.upsertMapping(
          ev.paymentSourceId,
          { accountId: account.id, isDefault: false, vpa: null, confidence: 100, learnedFromEvidence: true, confirmedByUserAt: now },
          ids.uuid(),
          now,
        );
      };
      // Another source of this same payment may already have been posted: link to it instead of posting twice.
      if (ev.reference) {
        const probe: EvidenceProbe = { amount: ev.amount, direction: ev.direction, localDate, reference: ev.reference, accountId: account.id, merchant: ev.merchant };
        const same = (await r.imports.matchPool({ accountId: account.id, amount: ev.amount, localDate })).find((t) =>
          sameEvent(scoreMatch(probe, { ...t, accountIds: t.entries.map((e) => e.accountId) }), ev.parsedStatus === 'reversed'),
        );
        if (same) {
          await r.imports.updateEvidenceAccount(ev.id, account.id, now);
          await r.imports.setEvidenceState(ev.id, { state: 'linked', transactionId: same.id, linkMethod: 'user_confirmed' }, now);
          await r.imports.decideCandidates(ev.id, same.id, now);
          await learnAccount();
          if (ev.parsedStatus) {
            const observed = isMoneyIn(same) ? postedStatus(ev.parsedStatus, ev.direction, ev.source) : ev.parsedStatus;
            await applyObservedStatus(r, same, observed, `evidence:${ev.source}`, now, ev.rawText ?? '');
          }
          const linked = await r.transactions.findById(same.id);
          return linked ? ok(linked) : err(notFound('transaction'));
        }
      }

      const merged = await mergeSelfTransfer(r, account, {
        amount: ev.amount, localDate, reference: ev.reference, direction: ev.direction, status: ev.parsedStatus ?? 'unknown',
      });
      if (merged) {
        await r.imports.updateEvidenceAccount(ev.id, account.id, now);
        await r.imports.setEvidenceState(ev.id, { state: 'linked', transactionId: merged, linkMethod: 'user_confirmed' }, now);
        await r.imports.decideCandidates(ev.id, merged, now);
        const transfer = await r.transactions.findById(merged);
        return transfer ? ok(transfer) : err(notFound('transaction'));
      }

      const txType = ev.direction === 'credit' ? 'unclassified_incoming' : 'unclassified_outgoing';
      const built = buildLedgerEntries({ type: txType, amount: ev.amount, account });
      if (!built.ok) return built;

      const txId = ids.uuid();
      const tx: Transaction = {
        id: txId,
        type: txType,
        status: postedStatus(ev.parsedStatus ?? 'unknown', ev.direction, ev.source),
        amount: ev.amount,
        occurredAt: ev.occurredAt ?? noonOf(localDate, tz),
        tzOffsetMin: tz,
        localDate,
        description: ev.merchant || (ev.direction === 'credit' ? 'Incoming transfer/receipt' : 'Outgoing payment'),
        categoryId: null,
        notes: null,
        reference: ev.reference,
        refundOfId: null,
        parentId: null,
        adjustmentReason: null,
        source: ev.source,
        importBatchId: ev.importBatchId,
        needsReview: true,
        deletedAt: null,
        deletedReason: null,
        createdAt: now,
        updatedAt: now,
      };
      Object.assign(tx, await autoFile(r, tx, account, ev.rawText ?? ''));
      await r.transactions.insert(tx, built.value.map((e) => ({ ...e, id: ids.uuid(), transactionId: txId })));
      await r.imports.updateEvidenceAccount(ev.id, account.id, now);
      await r.imports.setEvidenceState(ev.id, { state: 'created_transaction', transactionId: txId, linkMethod: 'user_confirmed' }, now);
      await r.imports.decideCandidates(ev.id, null, now);

      await learnAccount();
      await linkWaitingAlerts(r, txId, { amount: ev.amount, direction: ev.direction, reference: ev.reference, accountId: account.id }, now);

      await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: txId, action: 'create', reason: 'user_confirmed_account', after: tx, at: now });
      return ok(tx);
    });

    if (res.ok) events.emit('transactions', 'accounts', 'paymentSources');
    return res;
  }

  /** The user says a captured payment went through. Files it as any completed capture is, so it counts at once. */
  async function completeCaptured(transactionId: string): Promise<Result<void, AppError>> {
    const res = await uow.run(async (r): Promise<Result<void, AppError>> => {
      const tx = await r.transactions.findById(transactionId);
      if (!tx || tx.deletedAt) return err(notFound('transaction'));
      const [evidence] = await r.imports.evidenceForTransaction(transactionId);
      await applyObservedStatus(r, tx, 'completed', 'user_confirmed', clock.now(), evidence?.rawText ?? '');
      return ok(undefined);
    });
    if (res.ok) events.emit('transactions', 'accounts');
    return res;
  }

  /**
   * Classifies an `unclassified_incoming` or `unclassified_outgoing` transaction in place (§7, §8, §9, §10).
   * Never creates a duplicate ledger posting: replaces the existing transaction's type and entries atomically.
   */
  const classifySchema = z.object({
    transactionId: id,
    targetType: z.enum(['expense', 'income', 'refund', 'transfer', 'cash_withdrawal', 'cash_deposit']),
    categoryId: optionalId,
    counterpartyAccountId: optionalId,
    refundOfId: optionalId,
    description: z.string().trim().min(1).max(120).optional(),
  });

  async function classifyTransaction(input: unknown): Promise<Result<Transaction, AppError>> {
    const parsed = parseInput(classifySchema, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    let learnedMerchant: string | null = null;

    const res = await uow.run(async (r): Promise<Result<Transaction, AppError>> => {
      const existing = await r.transactions.findById(v.transactionId);
      if (!existing || existing.deletedAt) return err(notFound('transaction'));
      // Captured before the closure so the post-commit memory write can read it.
      learnedMerchant = merchantKeyOf(existing.description) ? existing.description : (v.description ?? null);
      if (!canClassify(existing)) {
        return err(invariant('classify.already', 'Only unclassified transactions can be classified with this action.'));
      }
      const primaryEntry = existing.entries[0];
      if (!primaryEntry) return err(invariant('ledger.missing', 'Transaction has no ledger entry.'));
      const postedTo = await r.accounts.findById(primaryEntry.accountId);
      if (!postedTo) return err(notFound('account'));
      // The payment is already on this account, so saying what it was is allowed even after the account is archived.
      const primaryAccount = { ...postedTo, archivedAt: null };

      const isIncoming = existing.type === 'unclassified_incoming' || existing.type === 'income';
      if (existing.type === 'expense' && (await r.transactions.refundedTotal(existing.id)) > 0) {
        return err(invariant('classify.has_refunds', 'Delete or unlink this expense’s refunds first.'));
      }
      if (isIncoming && (v.targetType === 'expense' || v.targetType === 'cash_withdrawal')) {
        return err(invariant('classify.direction', 'An incoming amount cannot be classified as an expense or cash withdrawal.'));
      }
      if (!isIncoming && (v.targetType === 'income' || v.targetType === 'refund' || v.targetType === 'cash_deposit')) {
        return err(invariant('classify.direction', 'An outgoing amount cannot be classified as income, refund, or cash deposit.'));
      }

      let built;
      let categoryId: string | null = null;
      let refundOfId: string | null = null;
      let otherId: string | null = null;

      if (v.targetType === 'expense' || v.targetType === 'income') {
        if (!v.categoryId) return err(invariant('category.required', 'Choose a category.'));
        const cat = await r.categories.findById(v.categoryId);
        if (!cat || cat.kind !== v.targetType || cat.archivedAt) return err(invariant('category.kind', `Choose an active ${v.targetType} category.`));
        categoryId = cat.id;
        built = buildLedgerEntries({ type: v.targetType, amount: existing.amount, account: primaryAccount });
      } else if (v.targetType === 'refund') {
        if (v.refundOfId) {
          const orig = await r.transactions.findById(v.refundOfId);
          if (!orig || orig.deletedAt || orig.type !== 'expense') return err(notFound('original purchase'));
          if (orig.status !== 'completed') return err(invariant('refund.original_status', 'Only completed expenses can be refunded.'));
          const already = await r.transactions.refundedTotal(orig.id);
          if (subtractPaise(orig.amount, already) < existing.amount) {
            return err(invariant('refund.exceeds', 'Refund exceeds the remaining refundable amount.'));
          }
          refundOfId = orig.id;
        } else if (v.categoryId) {
          const cat = await r.categories.findById(v.categoryId);
          if (!cat || cat.kind !== 'expense' || cat.archivedAt) return err(invariant('category.kind', 'Choose an expense category for the refund.'));
          categoryId = cat.id;
        } else {
          return err(invariant('refund.target', 'Link the original purchase or choose an expense category.'));
        }
        built = buildLedgerEntries({ type: 'refund', amount: existing.amount, account: primaryAccount });
      } else {
        if (!v.counterpartyAccountId) return err(invariant('transfer.account', 'Choose the other account for this movement.'));
        const other = await r.accounts.findById(v.counterpartyAccountId);
        if (!other) return err(notFound('counterparty account'));
        const from = isIncoming ? other : primaryAccount;
        const to = isIncoming ? primaryAccount : other;
        built = buildLedgerEntries({ type: v.targetType, amount: existing.amount, from, to });
        otherId = other.id;
      }

      if (!built.ok) return built;
      const now = clock.now();
      const updated: Transaction = {
        ...existing,
        type: v.targetType,
        categoryId,
        refundOfId,
        description: v.description ?? existing.description,
        needsReview: false,
        updatedAt: now,
      };
      await r.transactions.replace(updated, built.value.map((e) => ({ ...e, id: ids.uuid(), transactionId: updated.id })));
      await r.audit.record({
        id: ids.uuid(),
        entityType: 'transaction',
        entityId: updated.id,
        action: 'update',
        reason: 'classify',
        before: { type: existing.type, categoryId: existing.categoryId },
        after: { type: updated.type, categoryId: updated.categoryId, counterpartyAccountId: v.counterpartyAccountId ?? null },
        at: now,
      });

      // The other side of this movement may already have been captured on its own: fold it in, or that account counts it twice.
      if (otherId && existing.status === 'completed') {
        const opposite: Transaction['type'][] = isIncoming ? ['unclassified_outgoing', 'expense'] : ['unclassified_incoming', 'income'];
        // A statement row the user has since edited is a payment of its own.
        const untouched = (t: Transaction) => awaitsSorting(t) || (canClassify(t) && t.updatedAt === t.createdAt);
        const gap = (d: LocalDate) => Math.abs(daysBetween(existing.localDate, d));
        const [twin] = (await r.imports.matchPool({ accountId: otherId, amount: existing.amount, localDate: existing.localDate }))
          .filter((t) => untouched(t) && opposite.includes(t.type) && t.status === 'completed' && gap(t.localDate) <= 1 && !(t.reference && existing.reference && refKey(t.reference) !== refKey(existing.reference)))
          .sort((a, b) => gap(a.localDate) - gap(b.localDate));
        if (twin) {
          for (const ev of await r.imports.evidenceForTransaction(twin.id)) {
            await r.imports.setEvidenceState(ev.id, { state: 'linked', transactionId: updated.id, linkMethod: 'user_confirmed' }, now);
            await r.audit.record({ id: ids.uuid(), entityType: 'evidence', entityId: ev.id, action: 'update', reason: 'merged_into_transfer', before: { transactionId: twin.id }, after: { transactionId: updated.id }, at: now });
          }
          await r.transactions.softDelete(twin.id, 'merged_into_transfer', now);
          await r.audit.record({ id: ids.uuid(), entityType: 'transaction', entityId: twin.id, action: 'delete', reason: 'merged_into_transfer', at: now });
        }
      }
      return ok(updated);
    });

    if (res.ok) {
      events.emit('transactions', 'accounts');
      // Merchant memory: remember what the user picked so the next payment from this
      // merchant pre-fills (or confirms in one tap). Never changes the transaction itself.
      const memory = makeMerchantMemory(repos, clock);
      // One refund does not change what the user buys from this merchant.
      if (v.targetType !== 'refund' || (await memory.merchantMemoryFor(learnedMerchant))?.targetType !== 'expense') {
        await memory.recordMerchantMemory(learnedMerchant, {
          targetType: v.targetType,
          categoryId: v.targetType === 'expense' || v.targetType === 'income' ? v.categoryId : null,
          counterpartyAccountId: v.counterpartyAccountId ?? null,
        });
      }
    }
    return res;
  }

  /**
   * Lists unclassified transactions awaiting user classification.
   */
  async function listUnclassified(limit = 100) {
    return repos.transactions.search({ types: ['unclassified_incoming', 'unclassified_outgoing'] }, null, limit);
  }

  return { ingestObservation, confirmEvidenceAccount, completeCaptured, classifyTransaction, listUnclassified };
}
