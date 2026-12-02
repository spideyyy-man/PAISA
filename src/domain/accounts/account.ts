import type { EpochMs, LocalDate } from '../dates/localDate';
import { ZERO, addPaise, assertPaise, negatePaise, subtractPaise, type Paise } from '../money/paise';

export const ACCOUNT_KINDS = ['savings', 'current', 'wallet', 'cash', 'credit_card'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
export type AccountNature = 'asset' | 'liability';

export const CONNECTION_STATES = ['connected', 'manually_tracked', 'connection_unavailable', 'requires_attention', 'disconnected'] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

export const CONNECTION_STATE_LABEL: Record<ConnectionState, string> = {
  connected: 'Connected',
  manually_tracked: 'Manually tracked',
  connection_unavailable: 'Connection unavailable',
  requires_attention: 'Requires attention',
  disconnected: 'Disconnected',
};

export const BANK_BALANCE_TYPES = ['available', 'ledger'] as const;
export type BankBalanceType = (typeof BANK_BALANCE_TYPES)[number];

export const ACCOUNT_KIND_LABEL: Record<AccountKind, string> = {
  savings: 'Savings account',
  current: 'Current account',
  wallet: 'Wallet',
  cash: 'Cash',
  credit_card: 'Credit card',
};

export const natureOf = (kind: AccountKind): AccountNature => (kind === 'credit_card' ? 'liability' : 'asset');

export type Account = {
  id: string;
  name: string;
  institution: string | null;
  kind: AccountKind;
  last4: string | null;
  currency: 'INR';
  /** Asset-positive: a card with ₹5,000 outstanding is -500000. */
  openingBalance: Paise;
  openingBalanceDate: LocalDate;
  connectionState: ConnectionState;
  connectionProvider: string | null;
  connectionConsentId: string | null;
  connectionExternalAccountId: string | null;
  connectionLastSyncAt: EpochMs | null;
  connectionError: string | null;
  /** Asset-positive bank-reported balance (never claimed real-time unless freshness is verified). */
  bankBalance: Paise | null;
  bankBalanceType: BankBalanceType | null;
  bankBalanceSource: string | null;
  bankBalanceAt: EpochMs | null;
  /** Credit cards only: available credit limit reported separately; never added to assets. */
  availableCredit: Paise | null;
  displayOrder: number;
  archivedAt: EpochMs | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
};

export type AccountBalance = {
  accountId: string;
  /** Opening balance + completed, non-deleted postings on/after the opening date. */
  calculated: Paise;
  /** Sum of pending postings; never part of `calculated`. */
  pending: Paise;
};

/**
 * Converts what the user types for a new account into the stored, asset-positive value.
 * Users enter a card's *outstanding* amount as a positive number.
 */
export function openingBalanceFromInput(kind: AccountKind, entered: Paise): Paise {
  const safe = assertPaise(entered);
  return natureOf(kind) === 'liability' ? negatePaise(safe) : safe;
}

/** The figure users read: card balances as positive "outstanding". */
export function displayBalance(kind: AccountKind, balance: Paise): Paise {
  const safe = assertPaise(balance);
  return natureOf(kind) === 'liability' ? negatePaise(safe) : safe;
}

export type PortfolioTotals = { assets: Paise; liabilities: Paise; netPosition: Paise };

/** FINANCIAL_RULES §2.3: liabilities = outstanding on cards with a negative balance; card credit counts as an asset. */
export function portfolioTotals(items: { kind: AccountKind; calculated: Paise }[]): PortfolioTotals {
  let assets: Paise = ZERO;
  let liabilities: Paise = ZERO;
  for (const { kind, calculated } of items) {
    const safe = assertPaise(calculated);
    if (natureOf(kind) === 'liability' && safe < 0) liabilities = subtractPaise(liabilities, safe);
    else assets = addPaise(assets, safe);
  }
  return { assets, liabilities, netPosition: subtractPaise(assets, liabilities) };
}
