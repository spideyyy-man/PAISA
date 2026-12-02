/// <reference types="node" />
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import type { Clock, CryptoPort, Ids, SecureStorePort } from '../src/application/ports/platform';
import type { KdfParams } from '../src/application/ports/repositories';
import { createEventBus } from '../src/shared/events';

/**
 * TEST ONLY. Stands in for the Kotlin Argon2id module with scrypt so Node tests can run.
 * The real KDF is verified by the module's JUnit tests against RFC 9106 vectors.
 */
export const testCrypto: CryptoPort & { kdfCalls: number } = {
  kdfCalls: 0,
  async argon2id(secret, salt, params) {
    this.kdfCalls++;
    return new Uint8Array(scryptSync(`${secret}|${params.m}|${params.t}`, Buffer.from(salt), 32, { N: 1024 }));
  },
  async wrap(key, plaintext) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', Buffer.from(key), iv);
    const body = Buffer.concat([c.update(Buffer.from(plaintext)), c.final()]);
    return new Uint8Array(Buffer.concat([iv, body, c.getAuthTag()]));
  },
  async unwrap(key, blob) {
    const b = Buffer.from(blob);
    try {
      const d = createDecipheriv('aes-256-gcm', Buffer.from(key), b.subarray(0, 12));
      d.setAuthTag(b.subarray(b.length - 16));
      return new Uint8Array(Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]));
    } catch {
      return null;
    }
  },
  async calibrate(): Promise<KdfParams> {
    return { m: 19456, t: 2, p: 1, v: 19 };
  },
};

export function memorySecureStore(): SecureStorePort & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    get: async (k) => items.get(k) ?? null,
    set: async (k, v) => void items.set(k, v),
    remove: async (k) => void items.delete(k),
  };
}

export function fixedClock(start = Date.parse('2026-11-15T06:30:00Z')): Clock & { advance(ms: number): void; set(ms: number): void } {
  let t = start;
  return {
    now: () => t,
    tzOffsetMin: () => 330,
    advance(ms) {
      t += ms;
    },
    set(ms) {
      t = ms;
    },
  };
}

export const nodeIds: Ids = { uuid: () => randomUUID(), randomBytes: (n) => new Uint8Array(randomBytes(n)) };

export { createEventBus };
