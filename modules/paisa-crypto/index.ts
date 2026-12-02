import { requireNativeModule } from 'expo-modules-core';
import type { CryptoPort } from '../../src/application/ports/platform';
import type { KdfParams } from '../../src/application/ports/repositories';

type Native = {
  argon2id(secret: string, salt: Uint8Array, memoryKiB: number, iterations: number, parallelism: number): Promise<Uint8Array>;
  wrap(key: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
  unwrap(key: Uint8Array, blob: Uint8Array): Promise<Uint8Array | null>;
  calibrate(targetMs: number): Promise<KdfParams>;
};

const native = requireNativeModule<Native>('PaisaCrypto');

/** CryptoPort backed by the Kotlin module (Argon2id via BouncyCastle, AES-256-GCM via javax.crypto). */
export const nativeCrypto: CryptoPort = {
  argon2id: (secret, salt, p) => native.argon2id(secret, salt, p.m, p.t, p.p),
  wrap: (key, plaintext) => native.wrap(key, plaintext),
  unwrap: (key, blob) => native.unwrap(key, blob),
  calibrate: (targetMs) => native.calibrate(targetMs),
};
