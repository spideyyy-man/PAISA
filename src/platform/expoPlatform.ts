import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import { createExecutor, type SqlValue } from '../data/db/executor';
import type { Clock, DatabaseOpener, Ids, SecureStorePort } from '../application/ports/platform';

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
      if (fk?.foreign_keys !== 1) throw new DatabaseCorruptionError(fileName, 'SQLite foreign_keys pragma failed to activate.');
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

export class WrongDatabaseKeyError extends Error {
  constructor(public readonly fileName: string) {
    super('Encrypted storage could not be unlocked because its key did not match. Restore from an encrypted backup if device keys were cleared.');
    this.name = 'WrongDatabaseKeyError';
  }
}

export class DatabaseCorruptionError extends Error {
  constructor(public readonly fileName: string, detail?: string) {
    super(detail ?? 'Encrypted storage failed its integrity check. Your data file was preserved untouched; restore from an encrypted backup.');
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
