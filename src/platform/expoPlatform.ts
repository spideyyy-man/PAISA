import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import { paisaAndroid, type NativeTrackedEvent, type TrackerSource } from '../../modules/paisa-android';
import { formatPaise } from '../domain/money/paise';
import type { Clock, DatabaseOpener, Ids, SecureStorePort, TrackedTransactionEvent, TrackerPort } from '../application/ports/platform';
import { createExecutor, type SqlValue } from '../data/db/executor';

/** SQLCipher via expo-sqlite. Fails closed: no `cipher_version` → no database (DATABASE_SCHEMA §1.1). */
export const expoDatabaseOpener: DatabaseOpener = {
  async open(fileName, keyHex) {
    if (!/^[0-9a-f]{64}$/.test(keyHex)) throw new Error('Invalid database key');
    const db = await SQLite.openDatabaseAsync(fileName);
    try {
      const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
      if (!cipher?.cipher_version) throw new EncryptionUnavailableError();
      await db.execAsync(`PRAGMA key = "x'${keyHex}'"`);
      try {
        // Touch the schema: with a wrong key SQLCipher reports "file is not a database" here.
        await db.getFirstAsync('SELECT count(*) AS n FROM sqlite_master');
      } catch (openErr) {
        const msg = openErr instanceof Error ? openErr.message.toLowerCase() : String(openErr).toLowerCase();
        if (msg.includes('not a database') || msg.includes('hmac') || msg.includes('decrypt')) {
          throw new WrongDatabaseKeyError(fileName);
        }
        if (msg.includes('malformed') || msg.includes('corrupt') || msg.includes('disk image')) {
          throw new DatabaseCorruptionError(fileName);
        }
        throw openErr;
      }
      await db.execAsync('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
      const fk = await db.getFirstAsync<{ foreign_keys: number }>('PRAGMA foreign_keys');
      if (fk?.foreign_keys !== 1) throw new Error('SQLite foreign_keys pragma failed to activate.');
      const qc = await db.getFirstAsync<{ quick_check: string }>('PRAGMA quick_check(1)');
      if (qc && qc.quick_check !== 'ok') throw new DatabaseCorruptionError(fileName);
    } catch (e) {
      await db.closeAsync().catch(() => undefined);
      throw e;
    }
    return createExecutor({
      exec: (sql) => db.execAsync(sql),
      run: async (sql, params) => ({ changes: (await db.runAsync(sql, params as SqlValue[])).changes }),
      all: <T,>(sql: string, params: readonly SqlValue[]) => db.getAllAsync<T>(sql, params as SqlValue[]),
      close: () => db.closeAsync(),
    });
  },
  async remove(fileName) {
    await SQLite.deleteDatabaseAsync(fileName);
  },
};

export class EncryptionUnavailableError extends Error {
  constructor() {
    super('Database encryption (SQLCipher) is not available in this build. Paisa will not store data unencrypted.');
    this.name = 'EncryptionUnavailableError';
  }
}

/** The start-up error screen cannot reach Restore, so these spell out the way there. */
const RESTORE_STEPS =
  'If you have a backup file, clear Paisa’s storage in Android Settings > Apps, open Paisa and choose Restore from a backup. Clearing storage deletes all Paisa data on this phone.';

export class WrongDatabaseKeyError extends Error {
  constructor(public readonly fileName: string) {
    super(`Paisa’s data on this phone could not be unlocked because its key does not match. ${RESTORE_STEPS}`);
    this.name = 'WrongDatabaseKeyError';
  }
}

export class DatabaseCorruptionError extends Error {
  constructor(public readonly fileName: string) {
    super(`Paisa’s data on this phone is damaged and could not be opened. Nothing was deleted. ${RESTORE_STEPS}`);
    this.name = 'DatabaseCorruptionError';
  }
}

export const expoSecureStore: SecureStorePort = {
  get: (k) => SecureStore.getItemAsync(k),
  set: (k, v) => SecureStore.setItemAsync(k, v),
  remove: (k) => SecureStore.deleteItemAsync(k),
};

export const expoIds: Ids = {
  uuid: () => Crypto.randomUUID(),
  randomBytes: (n) => Crypto.getRandomBytes(n),
};

export const deviceClock: Clock = {
  now: () => Date.now(),
  tzOffsetMin: () => -new Date().getTimezoneOffset(),
};

/**
 * Persistent tracking notifications (W-recent).
 * Each successful persistence result in the use case pipeline calls `showTransactionTracked`; the
 * platform adapter turns the compact event into the Android notification. Best effort: if Android
 * has denied notifications, the call still resolves successfully and the event is dropped.
 */
export const expoTracker: TrackerPort = {
  async showTransactionTracked(event: TrackedTransactionEvent): Promise<void> {
    try {
      if (!paisaAndroid.isAvailable()) return;
      const source = normaliseSource(event.source);
      const nativeEvent: NativeTrackedEvent = {
        transactionId: event.transactionId,
        amountDisplay: stripSymbol(formatPaise(event.amount, { sign: 'none', compactZeroPaise: true })),
        direction: event.type === 'income' || event.type === 'refund' || event.type === 'unclassified_incoming' ? 'credit' : 'debit',
        merchant: event.description && event.description.trim().length > 0 ? event.description.trim() : (event.type === 'income' ? 'Income' : 'Payment'),
        accountName: event.accountName,
        source,
        needsAttention: event.needsAttention || event.status === 'unknown' || event.status === 'pending' || event.status === 'reversed',
      };
      await paisaAndroid.showTransactionTracked(nativeEvent);
    } catch {
      // Tracking failures are non-fatal. The transaction is durable; the user can still find it in the list.
    }
  },
  async cancelTransactionTracked(transactionId: string): Promise<void> {
    try {
      await paisaAndroid.cancelTransactionTracked(transactionId);
    } catch {
      // best-effort: the notification is already gone or Android refused it
    }
  },
  async canNotifyUser(): Promise<boolean> {
    return paisaAndroid.canNotifyUser();
  },
};

function normaliseSource(s: TrackerSource | string): TrackerSource {
  switch (s) {
    case 'manual':
    case 'csv_import':
    case 'sms':
    case 'notification':
    case 'share_intent':
    case 'account_aggregator':
    case 'system':
      return s;
    default:
      return 'system';
  }
}

function stripSymbol(formatted: string): string {
  return formatted.startsWith('₹') ? formatted.slice(1) : formatted;
}

/** Re-exported here so the rest of the app can route user-visible copy the same way the adapter does. */
