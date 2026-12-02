import type { EpochMs, LocalDate } from '../dates/localDate';
import type { Paise } from '../money/paise';

export const TX_TYPES = [
  'expense',
  'income',
  'transfer',
  'refund',
  'cash_withdrawal',
  'cash_deposit',
  'adjustment',
  'unclassified_incoming',
  'unclassified_outgoing',
] as const;
export type TxType = (typeof TX_TYPES)[number];

export const TX_STATUSES = ['pending', 'completed', 'failed', 'reversed', 'unknown'] as const;
export type TxStatus = (typeof TX_STATUSES)[number];

export const TX_SOURCES = ['manual', 'csv_import', 'sms', 'notification', 'account_aggregator', 'share_intent', 'system'] as const;
export type TxSource = (typeof TX_SOURCES)[number];

export const ADJUSTMENT_REASONS = ['opening_balance_correction', 'reconciliation', 'manual'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export const TX_TYPE_LABEL: Record<TxType, string> = {
  expense: 'Expense',
  income: 'Income',
  transfer: 'Transfer',
  refund: 'Refund',
  cash_withdrawal: 'Cash withdrawal',
  cash_deposit: 'Cash deposit',
  adjustment: 'Balance adjustment',
  unclassified_incoming: 'Unclassified incoming',
  unclassified_outgoing: 'Unclassified outgoing',
};

export const TX_STATUS_LABEL: Record<TxStatus, string> = {
  pending: 'Pending',
  completed: 'Completed',
  failed: 'Failed',
  reversed: 'Reversed',
  unknown: 'Unknown',
};

/** Types that move money between the user's own accounts: never income or expense. */
export const isMovement = (t: TxType): boolean => t === 'transfer' || t === 'cash_withdrawal' || t === 'cash_deposit';

/** Provisional automated transactions awaiting user classification. */
export const isUnclassified = (t: TxType): boolean => t === 'unclassified_incoming' || t === 'unclassified_outgoing';

export type LedgerEntry = { id: string; transactionId: string; accountId: string; amount: Paise };

export type Transaction = {
  id: string;
  type: TxType;
  status: TxStatus;
  amount: Paise;
  occurredAt: EpochMs;
  tzOffsetMin: number;
  localDate: LocalDate;
  description: string;
  categoryId: string | null;
  notes: string | null;
  reference: string | null;
  refundOfId: string | null;
  parentId: string | null;
  adjustmentReason: AdjustmentReason | null;
  source: TxSource;
  importBatchId: string | null;
  needsReview: boolean;
  deletedAt: EpochMs | null;
  deletedReason: string | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
};

const TRANSITIONS: Record<TxStatus, readonly TxStatus[]> = {
  pending: ['completed', 'failed', 'unknown'],
  unknown: ['completed', 'pending', 'failed'],
  completed: ['reversed'],
  failed: [],
  reversed: [],
};

export const canTransition = (from: TxStatus, to: TxStatus): boolean => TRANSITIONS[from].includes(to);
export const allowedTransitions = (from: TxStatus): readonly TxStatus[] => TRANSITIONS[from];

export type ObservedStatusResolution = {
  nextStatus: TxStatus;
  changed: boolean;
  /** True when an out-of-order / stale observation (e.g. delayed 'pending' after 'completed') was safely ignored. */
  ignoredRegression: boolean;
};

/**
 * Monotonic status resolution for automated / out-of-order external observations (TRANSACTION_LIFECYCLE).
 * - Identical status is an idempotent no-op (never creates a second posting).
 * - A delayed `pending` or `unknown` observation never downgrades a `completed`, `failed`, or `reversed` transaction.
 * - Terminal states (`failed`, `reversed`) never transition further via automated evidence.
 */
export function resolveObservedStatus(current: TxStatus, observed: TxStatus): ObservedStatusResolution {
  if (current === observed) return { nextStatus: current, changed: false, ignoredRegression: false };
  if (current === 'reversed' || current === 'failed') return { nextStatus: current, changed: false, ignoredRegression: true };
  if (current === 'completed') {
    if (observed === 'reversed') return { nextStatus: 'reversed', changed: true, ignoredRegression: false };
    return { nextStatus: 'completed', changed: false, ignoredRegression: true };
  }
  if (canTransition(current, observed)) return { nextStatus: observed, changed: true, ignoredRegression: false };
  return { nextStatus: current, changed: false, ignoredRegression: true };
}

/** Normalises a bank reference / UTR for storage and matching. */
export function normalizeReference(input: string | null | undefined): string | null {
  if (!input) return null;
  const v = input.replace(/[\s-]/g, '').toUpperCase();
  return v.length >= 4 ? v : null;
}

/** Lower-case word tokens for merchant matching and search. */
export function normalizeMerchant(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
