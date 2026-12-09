import { requireOptionalNativeModule } from 'expo-modules-core';
import type { CryptoPort } from '../../src/application/ports/platform';
import type { KdfParams } from '../../src/application/ports/repositories';

type Native = {
  argon2id(secret: string, salt: Uint8Array, memoryKiB: number, iterations: number, parallelism: number): Promise<Uint8Array>;
  wrap(key: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
  unwrap(key: Uint8Array, blob: Uint8Array): Promise<Uint8Array | null>;
  calibrate(targetMs: number): Promise<KdfParams>;
};

const native = requireOptionalNativeModule<Native>('PaisaCrypto');

function requireCryptoModule(): Native {
  if (!native) {
    throw new Error(
      'Paisa secure cryptography is unavailable in this build. Reinstall the official APK. Your existing data has not been changed.',
    );
  }
  return native;
}

/** CryptoPort backed by the Kotlin module (Argon2id via BouncyCastle, AES-256-GCM via javax.crypto). */
export const nativeCrypto: CryptoPort = {
  // Resolve the native module lazily so a packaging/registration issue reaches BootScreen's
  // fatal-state UI instead of throwing while the JavaScript bundle is being evaluated.
  argon2id: async (secret, salt, p) => requireCryptoModule().argon2id(secret, salt, p.m, p.t, p.p),
  wrap: async (key, plaintext) => requireCryptoModule().wrap(key, plaintext),
  unwrap: async (key, blob) => requireCryptoModule().unwrap(key, blob),
  calibrate: async (targetMs) => requireCryptoModule().calibrate(targetMs),
};
