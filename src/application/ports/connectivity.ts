import type { AccountKind, BankBalanceType, ConnectionState } from '../../domain/accounts/account';
import type { EpochMs } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import type { TxStatus } from '../../domain/transactions/transaction';
import type { Result } from '../../shared/result';
import type { AppError } from '../../domain/errors';

export type ConsentStatus = 'pending' | 'active' | 'paused' | 'revoked' | 'expired' | 'failed' | 'unavailable';

export type DiscoveredBankAccount = {
  externalAccountId: string;
  institutionId: string;
  institutionName: string;
  maskedNumber: string;
  last4: string | null;
  kind: AccountKind;
  name: string;
  balancePaise: Paise | null;
  balanceType: BankBalanceType | null;
  balanceAsOf: EpochMs | null;
  availableCreditPaise: Paise | null;
};

export type FetchedBankBalance = {
  externalAccountId: string;
  balancePaise: Paise;
  balanceType: BankBalanceType;
  asOf: EpochMs;
  availableCreditPaise?: Paise | null;
};

export type FetchedBankTransaction = {
  externalEventId: string;
  externalAccountId: string;
  occurredAt: EpochMs;
  amountPaise: Paise;
  currency: 'INR';
  direction: 'debit' | 'credit';
  status: TxStatus;
  reference: string | null;
  merchant: string | null;
  rawNarration: string;
  balanceAfterPaise?: Paise | null;
  balanceType?: BankBalanceType | null;
};

export type ConsentInitiation = {
  consentId: string;
  consentHandle: string;
  status: ConsentStatus;
  redirectUrl: string | null;
};

/**
 * Port for authorized bank-data connectivity (e.g. RBI Account Aggregator via FIU/TSP).
 * Never requests or stores internet banking passwords, UPI PINs, OTPs, or card PINs.
 */
export interface BankConnectivityProvider {
  readonly providerId: string;
  readonly providerName: string;
  isAvailable(): Promise<{ available: boolean; reason: string | null }>;
  initiateConsent(p: { institutionId: string; institutionName: string }): Promise<Result<ConsentInitiation, AppError>>;
  checkConsentStatus(consentId: string): Promise<Result<ConsentStatus, AppError>>;
  discoverAccounts(consentId: string): Promise<Result<DiscoveredBankAccount[], AppError>>;
  fetchBalance(consentId: string, externalAccountId: string): Promise<Result<FetchedBankBalance | null, AppError>>;
  fetchTransactions(p: { consentId: string; externalAccountId: string; from: EpochMs; to: EpochMs }): Promise<Result<FetchedBankTransaction[], AppError>>;
  revokeConsent(consentId: string): Promise<Result<void, AppError>>;
}

/**
 * Honest default provider for standalone offline builds without an RBI-regulated FIU/TSP backend.
 * Never fabricates connectivity.
 */
export class UnavailableBankConnectivityProvider implements BankConnectivityProvider {
  readonly providerId = 'rbi_aa_unavailable';
  readonly providerName = 'Account Aggregator (not configured)';

  async isAvailable() {
    return {
      available: false,
      reason:
        'Live bank connectivity via India Account Aggregator requires an RBI-regulated FIU partner and TSP backend. This offline build tracks accounts manually or via authorized local imports.',
    };
  }

  async initiateConsent(): Promise<Result<ConsentInitiation, AppError>> {
    return {
      ok: false,
      error: {
        code: 'feature_unavailable',
        feature: 'Bank connectivity (Account Aggregator)',
        phase: 3,
        message: 'Automatic bank connection is not available in this offline build. You can add this account manually.',
      },
    };
  }

  async checkConsentStatus(): Promise<Result<ConsentStatus, AppError>> {
    return { ok: true, value: 'unavailable' };
  }

  async discoverAccounts(): Promise<Result<DiscoveredBankAccount[], AppError>> {
    return { ok: false, error: { code: 'feature_unavailable', feature: 'Bank connectivity', phase: 3, message: 'No active bank connection provider.' } };
  }

  async fetchBalance(): Promise<Result<FetchedBankBalance | null, AppError>> {
    return { ok: false, error: { code: 'feature_unavailable', feature: 'Balance fetch', phase: 3, message: 'No active bank connection provider.' } };
  }

  async fetchTransactions(): Promise<Result<FetchedBankTransaction[], AppError>> {
    return { ok: false, error: { code: 'feature_unavailable', feature: 'Transaction sync', phase: 3, message: 'No active bank connection provider.' } };
  }

  async revokeConsent(): Promise<Result<void, AppError>> {
    return { ok: true, value: undefined };
  }
}

export type AccountConnectionPatch = {
  connectionState: ConnectionState;
  connectionProvider: string | null;
  connectionConsentId: string | null;
  connectionExternalAccountId: string | null;
  connectionLastSyncAt: EpochMs | null;
  connectionError: string | null;
};

export type AccountBankBalancePatch = {
  bankBalance: Paise | null;
  bankBalanceType: BankBalanceType | null;
  bankBalanceSource: string | null;
  bankBalanceAt: EpochMs | null;
  availableCredit?: Paise | null;
};
