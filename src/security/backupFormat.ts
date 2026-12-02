import { z } from 'zod';
import type { KdfParams } from '../application/ports/repositories';
import type { Snapshot } from '../data/db/vaultSnapshot';
import { fromBase64, toBase64, utf8Decode, utf8Encode } from '../shared/bytes';
import { sha256Hex } from '../shared/sha256';

/**
 * `.paisabackup` (W5). A JSON envelope whose header holds only what is needed to unlock it: the user's DEK wrapped by
 * their password and by their recovery code as they were at backup time. Everything else, including the phone number
 * and name, is inside the AES-256-GCM payload encrypted with the DEK. The GCM tag plus a SHA-256 of the tables detect
 * tampering and truncation.
 */
export const BACKUP_EXTENSION = '.paisabackup';
export const BACKUP_MIME = 'application/octet-stream';

const b64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);

export const headerSchema = z.object({
  format: z.literal('paisa-backup'),
  version: z.literal(1),
  createdAt: z.number().int(),
  appVersion: z.string().max(40),
  kdf: z.object({ m: z.number().int().positive(), t: z.number().int().positive(), p: z.number().int().positive(), v: z.literal(19) }),
  passwordSalt: b64,
  dekWrappedByPassword: b64,
  recoverySalt: b64,
  dekWrappedByRecovery: b64,
  payload: b64,
});
export type BackupHeader = z.infer<typeof headerSchema>;

const payloadSchema = z.object({
  userId: z.string().length(36),
  phone: z.string().min(8).max(16),
  displayName: z.string().min(1).max(40),
  createdAt: z.number().int(),
  schemaVersion: z.number().int().positive(),
  tablesSha256: z.string().length(64),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  tables: z.record(z.string(), z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))),
});
export type BackupPayload = z.infer<typeof payloadSchema>;

export type Unlockers = { kdf: KdfParams; passwordSalt: Uint8Array; dekWrappedByPassword: Uint8Array; recoverySalt: Uint8Array; dekWrappedByRecovery: Uint8Array };

export function buildPayload(p: { userId: string; phone: string; displayName: string; createdAt: number; snapshot: Snapshot }): Uint8Array {
  const tablesJson = JSON.stringify(p.snapshot.tables);
  const counts = Object.fromEntries(Object.entries(p.snapshot.tables).map(([k, v]) => [k, v.length]));
  // tables is spliced in as the already-serialised string so the hash covers exactly those bytes.
  const head = JSON.stringify({ userId: p.userId, phone: p.phone, displayName: p.displayName, createdAt: p.createdAt, schemaVersion: p.snapshot.schemaVersion, tablesSha256: sha256Hex(tablesJson), counts });
  return utf8Encode(`${head.slice(0, -1)},"tables":${tablesJson}}`);
}

export function encodeFile(h: Omit<BackupHeader, 'format' | 'version' | 'payload' | 'passwordSalt' | 'dekWrappedByPassword' | 'recoverySalt' | 'dekWrappedByRecovery' | 'kdf'>, u: Unlockers, sealedPayload: Uint8Array): string {
  const header: BackupHeader = {
    format: 'paisa-backup', version: 1, createdAt: h.createdAt, appVersion: h.appVersion, kdf: u.kdf,
    passwordSalt: toBase64(u.passwordSalt), dekWrappedByPassword: toBase64(u.dekWrappedByPassword), recoverySalt: toBase64(u.recoverySalt),
    dekWrappedByRecovery: toBase64(u.dekWrappedByRecovery), payload: toBase64(sealedPayload),
  };
  return JSON.stringify(header);
}

/** Header only: tells the user what the file is before they type a secret. Never trusts the file beyond its shape. */
export function readHeader(text: string): { ok: true; header: BackupHeader; unlockers: Unlockers; sealed: Uint8Array } | { ok: false; message: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, message: 'This is not a Paisa backup file.' };
  }
  const h = headerSchema.safeParse(json);
  if (!h.success) return { ok: false, message: 'This is not a Paisa backup file, or it was made by a newer version.' };
  const v = h.data;
  return {
    ok: true, header: v, sealed: fromBase64(v.payload),
    unlockers: { kdf: v.kdf, passwordSalt: fromBase64(v.passwordSalt), dekWrappedByPassword: fromBase64(v.dekWrappedByPassword), recoverySalt: fromBase64(v.recoverySalt), dekWrappedByRecovery: fromBase64(v.dekWrappedByRecovery) },
  };
}

/** After decryption: shape, hash and counts must all agree, or nothing is restored. */
export function parsePayload(bytes: Uint8Array): { ok: true; payload: BackupPayload; snapshot: Snapshot } | { ok: false; message: string } {
  const text = utf8Decode(bytes);
  const at = text.indexOf(',"tables":');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, message: 'The backup is damaged.' };
  }
  const p = payloadSchema.safeParse(json);
  if (!p.success || at < 0) return { ok: false, message: 'The backup is damaged.' };
  if (sha256Hex(text.slice(at + 10, -1)) !== p.data.tablesSha256) return { ok: false, message: 'The backup failed its integrity check.' };
  for (const [t, n] of Object.entries(p.data.counts)) if ((p.data.tables[t]?.length ?? 0) !== n) return { ok: false, message: 'The backup failed its integrity check.' };
  return { ok: true, payload: p.data, snapshot: { schemaVersion: p.data.schemaVersion, tables: p.data.tables } };
}

/** "paisa-2026-11-29.paisabackup" */
export const backupFileName = (localDate: string) => `paisa-${localDate}${BACKUP_EXTENSION}`;
