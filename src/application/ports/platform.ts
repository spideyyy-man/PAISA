import type { SqlExecutor } from '../../data/db/executor';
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

/** User-chosen files through the Android system picker (Storage Access Framework). `null` = the user cancelled. */
export interface FilePort {
  pickText(mimeTypes: string[]): Promise<{ name: string; text: string; size: number } | null>;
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
