import type { Account, AccountBalance, BankBalanceType } from '../../domain/accounts/account';
import type { EpochMs, LocalDate, LocalDateRange } from '../../domain/dates/localDate';
import type { MetricRow } from '../../domain/metrics/periodMetrics';
import type { Paise } from '../../domain/money/paise';
import type { LedgerEntry, Transaction, TxSource, TxStatus, TxType } from '../../domain/transactions/transaction';
import type { PhoneE164 } from '../../domain/auth/credentials';
import type { AccountBankBalancePatch, AccountConnectionPatch, ConsentStatus } from './connectivity';

// ── Vault entities that are only data holders ───────────────
export type CategoryKind = 'expense' | 'income';
export type Category = {
  id: string;
  name: string;
  kind: CategoryKind;
  icon: string;
  isSystem: boolean;
  displayOrder: number;
  archivedAt: EpochMs | null;
};

export type PaymentSourceKind = 'upi_app' | 'debit_card' | 'credit_card' | 'net_banking' | 'wallet_app' | 'other';
export type PaymentSourceMapping = {
  accountId: string;
  isDefault: boolean;
  vpa: string | null;
  confidence?: number;
  learnedFromEvidence?: boolean;
  confirmedByUserAt?: EpochMs | null;
};
export type PaymentSource = {
  id: string;
  name: string;
  kind: PaymentSourceKind;
  packageName?: string | null;
  lastUsedAt?: EpochMs | null;
  archivedAt: EpochMs | null;
  mappings: PaymentSourceMapping[];
};

export type CollectionSource = 'manual' | 'csv_import' | 'sms' | 'notification' | 'account_aggregator';
export type CollectionHealth = {
  source: CollectionSource;
  enabled: boolean;
  permissionState: 'not_applicable' | 'not_requested' | 'granted' | 'denied' | 'unavailable';
  lastEventAt: EpochMs | null;
  lastSuccessAt: EpochMs | null;
  lastErrorAt: EpochMs | null;
  lastErrorMessage: string | null;
  eventsTotal: number;
  eventsFailed: number;
};

export type ImportBatchSummary = {
  id: string;
  accountId: string;
  fileName: string;
  status: 'previewing' | 'committed' | 'cancelled' | 'failed';
  rowCount: number;
  createdCount: number;
  linkedCount: number;
  reviewCount: number;
  createdAt: EpochMs;
};

export type ReconciliationSummary = {
  accountId: string;
  statementDate: LocalDate;
  statementBalance: Paise;
  difference: Paise;
  status: 'matched' | 'difference_open' | 'resolved_with_adjustment' | 'difference_accepted';
  /** The balance matched once, but records up to that date changed since. Not set on plain history records. */
  stale?: boolean;
};

export type BackupRecord = { id: string; kind: 'export' | 'restore'; status: string; fileName: string; createdAt: EpochMs };

export type ReviewCounts = { unmatchedEvidence: number; openDuplicates: number; transactionsNeedingReview: number; reconciliationDifferences: number; unclassified: number };

export type AuditEntityType = 'transaction' | 'account' | 'category' | 'evidence' | 'reconciliation' | 'payment_source' | 'setting';
export type AuditAction = 'create' | 'update' | 'status_change' | 'delete' | 'restore' | 'link' | 'unlink' | 'archive' | 'unarchive';

// ── Transactions queries ────────────────────────────────────
export type TransactionQuery = {
  text?: string;
  range?: LocalDateRange;
  types?: TxType[];
  statuses?: TxStatus[];
  accountIds?: string[];
  categoryIds?: string[];
  /** Exact descriptions, as recorded; a refund goes by its purchase's. */
  payees?: string[];
  sources?: TxSource[];
  minAmount?: Paise;
  maxAmount?: Paise;
  needsReview?: boolean;
  /** Only what the user deleted, instead of only live transactions. */
  deleted?: boolean;
};

export type TxCursor = { localDate: LocalDate; occurredAt: EpochMs; id: string };

export type TransactionWithEntries = Transaction & { entries: LedgerEntry[] };

export type DuplicateProbe = { amount: Paise; localDate: LocalDate; accountIds: string[]; type: TxType; excludeId?: string };

// ── Repository contracts ────────────────────────────────────
export interface AccountRepository {
  list(opts?: { includeArchived?: boolean }): Promise<Account[]>;
  findById(id: string): Promise<Account | null>;
  /** Accounts ending in these 3 or 4 digits. */
  findByLast4(last4: string): Promise<Account[]>;
  findByAlias(aliasType: 'masked_number' | 'vpa' | 'sender_id' | 'statement_name' | 'other', valueNormalized: string): Promise<Account | null>;
  addAlias(accountId: string, aliasType: 'masked_number' | 'vpa' | 'sender_id' | 'statement_name' | 'other', valueNormalized: string, id: string, now: EpochMs): Promise<void>;
  insert(a: Account): Promise<void>;
  update(id: string, patch: Pick<Account, 'name' | 'institution' | 'last4' | 'updatedAt'>): Promise<void>;
  updateConnection(id: string, patch: AccountConnectionPatch, now: EpochMs): Promise<void>;
  updateBankBalance(id: string, patch: AccountBankBalancePatch, now: EpochMs): Promise<void>;
  setArchived(id: string, archivedAt: EpochMs | null, now: EpochMs): Promise<void>;
  nameTaken(name: string, exceptId?: string): Promise<boolean>;
  /** Signed sum of completed, non-deleted opening-balance corrections. */
  openingCorrections(accountId: string): Promise<Paise>;
  balances(asOf?: LocalDate): Promise<AccountBalance[]>;
}

export interface CategoryRepository {
  list(opts?: { kind?: CategoryKind; includeArchived?: boolean }): Promise<Category[]>;
  findById(id: string): Promise<Category | null>;
  insert(c: Category, now: EpochMs): Promise<void>;
  update(id: string, patch: Pick<Category, 'name' | 'icon'>, now: EpochMs): Promise<void>;
  setArchived(id: string, archivedAt: EpochMs | null, now: EpochMs): Promise<void>;
  nameTaken(kind: CategoryKind, name: string, exceptId?: string): Promise<boolean>;
  findSystem(kind: CategoryKind, name: string): Promise<Category | null>;
}

export interface PaymentSourceRepository {
  list(): Promise<PaymentSource[]>;
  findByNameOrPackage(name: string, packageName?: string | null): Promise<PaymentSource | null>;
  insert(s: Omit<PaymentSource, 'mappings'>, now: EpochMs): Promise<void>;
  update(id: string, patch: Pick<PaymentSource, 'name' | 'kind'>, now: EpochMs): Promise<void>;
  setMappings(sourceId: string, mappings: PaymentSource['mappings'], ids: () => string, now: EpochMs): Promise<void>;
  upsertMapping(sourceId: string, mapping: PaymentSourceMapping, id: string, now: EpochMs): Promise<void>;
  setArchived(id: string, archivedAt: EpochMs | null, now: EpochMs): Promise<void>;
}

export interface TransactionRepository {
  insert(tx: Transaction, entries: LedgerEntry[]): Promise<void>;
  replace(tx: Transaction, entries: LedgerEntry[]): Promise<void>;
  setStatus(id: string, status: TxStatus, now: EpochMs): Promise<void>;
  softDelete(id: string, reason: string, now: EpochMs): Promise<void>;
  restore(id: string, now: EpochMs): Promise<void>;
  deletedChildren(parentId: string, deletedAt: EpochMs): Promise<Transaction[]>;
  /** The transfer this payment was merged into, or the payments merged into this transfer; deleted ones too. Also the transaction now holding a message or row that deleting this one released. */
  otherSides(id: string): Promise<Transaction[]>;
  findById(id: string): Promise<TransactionWithEntries | null>;
  search(q: TransactionQuery, cursor: TxCursor | null, limit: number): Promise<TransactionWithEntries[]>;
  refundedTotal(originalId: string, excludeRefundId?: string): Promise<Paise>;
  refundsOf(originalId: string): Promise<Transaction[]>;
  children(parentId: string): Promise<Transaction[]>;
  metricRows(range: LocalDateRange, accountId?: string | null): Promise<(MetricRow & { localDate: LocalDate; description: string })[]>;
  /** Like `metricRows`, for every filter the list can use. */
  metricRowsFor(q: TransactionQuery): Promise<(MetricRow & { localDate: LocalDate; description: string })[]>;
  findDuplicates(p: DuplicateProbe): Promise<Transaction[]>;
  /** Completed money in/out per account in one aggregate query (analytics on 10k+ rows). */
  accountFlows(range: LocalDateRange): Promise<AccountFlow[]>;
}

export interface AuditRepository {
  record(e: { id: string; entityType: AuditEntityType; entityId: string; action: AuditAction; before?: unknown; after?: unknown; reason?: string; at: EpochMs }): Promise<void>;
  forEntity(entityType: AuditEntityType, entityId: string): Promise<{ action: AuditAction; reason: string | null; at: EpochMs; before: unknown; after: unknown }[]>;
}

export interface SettingsRepository {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, now: EpochMs): Promise<void>;
}

export interface CollectionRepository {
  list(): Promise<CollectionHealth[]>;
  setEnabled(source: CollectionSource, enabled: boolean, now: EpochMs): Promise<void>;
  recordEvent(source: CollectionSource, outcome: { ok: true } | { ok: false; message: string }, now: EpochMs): Promise<void>;
}

export interface ReviewRepository {
  counts(): Promise<ReviewCounts>;
  importBatches(limit: number): Promise<ImportBatchSummary[]>;
  latestReconciliations(): Promise<ReconciliationSummary[]>;
  /** `stale` for one record. */
  isReconciliationStale(id: string): Promise<boolean>;
  backups(limit: number): Promise<BackupRecord[]>;
  recordBackup(r: BackupRecord & { sizeBytes: number | null; sha256: string | null; schemaVersion: number; appVersion: string }, now: EpochMs): Promise<void>;
}

// ── Imports, evidence and matching (Phase 2) ────────────────
export type EvidenceState = 'new' | 'needs_review' | 'linked' | 'created_transaction' | 'ignored';
export type LinkMethod = 'auto_exact' | 'user_confirmed' | 'user_created';

export type Evidence = {
  id: string;
  source: 'csv_import' | 'sms' | 'notification' | 'account_aggregator' | 'share_intent';
  dedupeKey: string;
  externalEventId?: string | null;
  paymentSourceId?: string | null;
  importBatchId: string | null;
  rowNumber: number | null;
  rawText: string;
  sender?: string | null;
  receivedAt: EpochMs;
  occurredAt?: EpochMs | null;
  localDate: LocalDate | null;
  amount: Paise | null;
  currency?: 'INR';
  direction: 'debit' | 'credit' | null;
  parsedStatus?: TxStatus | null;
  reference: string | null;
  accountHint?: string | null;
  merchant: string | null;
  balance: Paise | null;
  balanceType?: BankBalanceType | null;
  parseConfidence?: number | null;
  parserVersion?: string;
  parseError?: string | null;
  accountId: string | null;
  state: EvidenceState;
  transactionId: string | null;
  linkMethod: LinkMethod | null;
};

export type MatchCandidateRow = { id: string; evidenceId: string; transactionId: string; score: number; reasons: string[]; status: 'open' | 'accepted' | 'rejected' };

export type ImportBatch = ImportBatchSummary & {
  fileSha256: string;
  fileSizeBytes: number;
  columnMapping: string;
  dateFormat: string;
  parsedCount: number;
  errorCount: number;
  duplicateCount: number;
  statementPeriodStart: LocalDate | null;
  statementPeriodEnd: LocalDate | null;
  statementClosingBalance: Paise | null;
  committedAt: EpochMs | null;
};

export interface ImportRepository {
  /** SMS and app alerts of this amount and direction that are not on any transaction yet. */
  waitingAlerts(p: { amount: Paise; direction: 'debit' | 'credit' }): Promise<Evidence[]>;
  insertBatch(b: ImportBatch, now: EpochMs): Promise<void>;
  setBatchCounts(id: string, c: { linked: number; created: number; review: number }, now: EpochMs): Promise<void>;
  findBatch(id: string): Promise<ImportBatch | null>;
  lastCommittedFor(accountId: string): Promise<ImportBatch | null>;
  committedWithFile(accountId: string, sha256: string): Promise<ImportBatch | null>;
  existingDedupeKeys(source: Evidence['source'], keys: string[]): Promise<Set<string>>;
  hasExternalEventId(source: Evidence['source'], externalEventId: string): Promise<boolean>;
  insertEvidence(e: Evidence, now: EpochMs): Promise<void>;
  findEvidence(id: string): Promise<Evidence | null>;
  evidenceForTransaction(transactionId: string): Promise<Evidence[]>;
  /** Evidence awaiting a decision, with or without open candidates; `sources` limits it before `limit` applies. */
  pendingEvidence(withCandidates: boolean, limit: number, sources?: Evidence['source'][]): Promise<Evidence[]>;
  /** The live transaction whose own message had this reference and amount, even if the amount was edited since. */
  recordedFrom(p: { amount: Paise; direction: 'debit' | 'credit'; reference: string }): Promise<string | null>;
  /** Messages the user crossed or ignored with this amount, around this date. */
  ignoredEvidence(p: { amount: Paise; localDate: LocalDate }): Promise<Evidence[]>;
  setEvidenceState(id: string, p: { state: EvidenceState; transactionId: string | null; linkMethod: LinkMethod | null }, now: EpochMs): Promise<void>;
  updateEvidenceAccount(id: string, accountId: string | null, now: EpochMs): Promise<void>;
  insertCandidate(c: MatchCandidateRow, now: EpochMs): Promise<void>;
  candidatesFor(evidenceId: string, status?: MatchCandidateRow['status']): Promise<MatchCandidateRow[]>;
  decideCandidates(evidenceId: string, accepted: string | null, now: EpochMs): Promise<void>;
  /** Undo of a cross: reopens what the cross closed. Call it before the evidence state is reset. */
  reopenCandidates(evidenceId: string): Promise<void>;
  rejectCandidate(id: string, now: EpochMs): Promise<void>;
  /** Transactions with this amount on this account, ±3 days, for the scorer. */
  matchPool(p: { accountId: string; amount: Paise; localDate: LocalDate }): Promise<(TransactionWithEntries & { hasCsvEvidence: boolean })[]>;
  /** Transactions with this amount across all accounts, ±3 days, for cross-source matching. */
  matchPoolAllAccounts(p: { amount: Paise; localDate: LocalDate }): Promise<(TransactionWithEntries & { evidenceSources: Evidence['source'][] })[]>;
}

export type BankConsent = {
  id: string;
  provider: string;
  institutionId: string;
  institutionName: string;
  consentHandle: string | null;
  consentId: string | null;
  status: ConsentStatus;
  lastSyncAt: EpochMs | null;
  lastError: string | null;
  createdAt: EpochMs;
  updatedAt: EpochMs;
};

export interface BankConsentRepository {
  insert(c: BankConsent): Promise<void>;
  findById(id: string): Promise<BankConsent | null>;
  findByConsentId(consentId: string): Promise<BankConsent | null>;
  list(): Promise<BankConsent[]>;
  updateStatus(id: string, patch: { status: ConsentStatus; lastSyncAt?: EpochMs | null; lastError?: string | null }, now: EpochMs): Promise<void>;
}

export type ReconciliationStatus = ReconciliationSummary['status'];
export type ReconciliationRecord = ReconciliationSummary & {
  id: string;
  calculatedBalance: Paise;
  balanceType?: 'available' | 'ledger' | 'statement';
  source?: 'manual' | 'csv_import' | 'account_aggregator' | 'sms';
  adjustmentTransactionId: string | null;
  importBatchId: string | null;
  note: string | null;
  createdAt: EpochMs;
  resolvedAt: EpochMs | null;
};

export interface ReconciliationRepository {
  insert(r: ReconciliationRecord): Promise<void>;
  findById(id: string): Promise<ReconciliationRecord | null>;
  findByAdjustmentTransactionId(transactionId: string): Promise<ReconciliationRecord | null>;
  resolve(id: string, p: { status: ReconciliationStatus; adjustmentTransactionId: string | null; note: string | null }, now: EpochMs): Promise<void>;
  history(accountId: string, limit: number): Promise<ReconciliationRecord[]>;
}

export type AccountFlow = { accountId: string; inflow: Paise; outflow: Paise; count: number };

export type VaultRepositories = {
  accounts: AccountRepository;
  categories: CategoryRepository;
  paymentSources: PaymentSourceRepository;
  transactions: TransactionRepository;
  audit: AuditRepository;
  settings: SettingsRepository;
  collection: CollectionRepository;
  review: ReviewRepository;
  imports: ImportRepository;
  reconciliations: ReconciliationRepository;
  consents: BankConsentRepository;
};

/** Runs `fn` atomically with repositories bound to the transaction. */
export interface UnitOfWork {
  run<T>(fn: (repos: VaultRepositories) => Promise<T>): Promise<T>;
}

// ── Registry (device-level) ─────────────────────────────────
export type KdfParams = { m: number; t: number; p: number; v: 19 };

export type LocalUser = {
  id: string;
  phone: PhoneE164;
  displayName: string;
  kdfParams: KdfParams;
  passwordSalt: Uint8Array;
  dekWrappedByPassword: Uint8Array;
  recoverySalt: Uint8Array;
  dekWrappedByRecovery: Uint8Array;
  vaultFile: string;
  failedAttempts: number;
  lockedUntil: EpochMs | null;
  lastSignInAt: EpochMs | null;
  createdAt: EpochMs;
};

export type Session = { id: string; userId: string; rememberMe: boolean; secureStoreKey: string | null; expiresAt: EpochMs; lastUsedAt: EpochMs };

export interface UserRepository {
  list(): Promise<LocalUser[]>;
  findById(id: string): Promise<LocalUser | null>;
  findByPhone(phone: PhoneE164): Promise<LocalUser | null>;
  insert(u: LocalUser): Promise<void>;
  updateProfile(id: string, displayName: string, now: EpochMs): Promise<void>;
  updatePasswordWrap(id: string, salt: Uint8Array, wrapped: Uint8Array, params: KdfParams, now: EpochMs): Promise<void>;
  updateRecoveryWrap(id: string, salt: Uint8Array, wrapped: Uint8Array, now: EpochMs): Promise<void>;
  updateVaultFile(id: string, vaultFile: string, now: EpochMs): Promise<void>;
  recordFailure(id: string, failedAttempts: number, lockedUntil: EpochMs | null, now: EpochMs): Promise<void>;
  recordSuccess(id: string, now: EpochMs): Promise<void>;
  delete(id: string): Promise<void>;
}

export interface SessionRepository {
  active(userId: string, now: EpochMs): Promise<Session | null>;
  create(s: Session, now: EpochMs): Promise<void>;
  touch(id: string, expiresAt: EpochMs, now: EpochMs): Promise<void>;
  revokeAll(userId: string, now: EpochMs): Promise<void>;
}

export interface DeviceSettingsRepository {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, now: EpochMs): Promise<void>;
}
