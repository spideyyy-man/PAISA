import type { SqlExecutor } from '../../data/db/executor';
import type { Paise } from '../../domain/money/paise';
import type { TxStatus, TxType } from '../../domain/transactions/transaction';
import type { KdfParams } from './repositories';

export interface Clock {
  now(): number;
  /** Device UTC offset in minutes (IST = 330). */
  tzOffsetMin(): number;
}

export interface Ids {
  uuid(): string;
  randomBytes(n: number): Uint8Array;
}

/** Implemented natively by modules/paisa-crypto (Kotlin). Never persists anything. */
export interface CryptoPort {
  argon2id(secret: string, salt: Uint8Array, params: KdfParams): Promise<Uint8Array>;
  /** AES-256-GCM. Output = nonce(12) ‖ ciphertext ‖ tag(16). */
  wrap(key: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
  /** Returns null when authentication fails (wrong key or tampered data). */
  unwrap(key: Uint8Array, blob: Uint8Array): Promise<Uint8Array | null>;
  /** Picks Argon2id params that take roughly `targetMs` on this device, never below the OWASP floor. */
  calibrate(targetMs: number): Promise<KdfParams>;
}

/** Android Keystore-backed storage (expo-secure-store). */
export interface SecureStorePort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export type TrackerSource =
  | 'manual'
  | 'csv_import'
  | 'sms'
  | 'notification'
  | 'share_intent'
  | 'account_aggregator'
  | 'system';

/** Compact description of a transaction that just became durable in the SQLCipher vault, fired from the post-commit hook. */
export type TrackedTransactionEvent = {
  transactionId: string;
  /** 'expense' / 'income' / 'transfer' / 'refund' / 'unclassified_*' / etc. */
  type: TxType | string;
  status: TxStatus;
  amount: Paise;
  /** Plain-text merchant or fallback description. */
  description: string;
  /** Owning account name; null when the transaction is still unassigned. */
  accountName: string | null;
  source: TrackerSource;
  /** True when the user still has work to do (unclassified direction or status === 'unknown'). */
  needsAttention: boolean;
};

/** Posts a "Transaction tracked" local notification, exactly once and only after persistence succeeds. */
export interface TrackerPort {
  showTransactionTracked(event: TrackedTransactionEvent): Promise<void>;
  /** Best-effort dismissal when a transaction is later deleted or edited to a non-tracked state. */
  cancelTransactionTracked(transactionId: string): Promise<void>;
  /** Cheap platform probe used by UI surfaces ("Notifications blocked?" copy). */
  canNotifyUser(): Promise<boolean>;
}

/** User-chosen files through the Android system picker (Storage Access Framework). `null` = the user cancelled. */
export interface FilePort {
  pickText(mimeTypes: string[]): Promise<{ name: string; text: string; size: number } | null>;
  /** For binary files read natively (PDF statements); the content is not loaded into JS. */
  pickUri?(mimeTypes: string[]): Promise<{ name: string; uri: string; size: number } | null>;
  /** Asks for a folder, then writes the file there. */
  saveText(name: string, text: string, mimeType: string): Promise<{ uri: string } | null>;
}

/** FLAG_SECURE: blocks screenshots, screen recording and the recent-apps preview. */
export interface ScreenSecurityPort {
  setBlocked(blocked: boolean): Promise<void>;
}

/** Opens SQLCipher databases. Implementations must fail closed when encryption is unavailable. */
export interface DatabaseOpener {
  open(fileName: string, keyHex: string): Promise<SqlExecutor>;
  remove(fileName: string): Promise<void>;
}
