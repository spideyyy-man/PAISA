import {
  encodeRecoveryCode,
  formatRecoveryCode,
  isWellFormedRecoveryCode,
  lockoutMs,
  normalizePhone,
  normalizeRecoveryCode,
  passwordProblem,
  type PhoneE164,
} from '../domain/auth/credentials';
import { invariant, validationError, type AppError } from '../domain/errors';
import type { SqlExecutor } from '../data/db/executor';
import { migrate } from '../data/db/migrate';
import { registryMigrations } from '../data/db/migrations/registry';
import { vaultMigrations } from '../data/db/migrations/vault';
import { assertVaultOwner, seedVault } from '../data/db/seedVault';
import { dumpVault, loadVault, type Snapshot } from '../data/db/vaultSnapshot';
import { toLocalDate } from '../domain/dates/localDate';
import { sha256Hex } from '../shared/sha256';
import { backupFileName, buildPayload, encodeFile, parsePayload, readHeader, type BackupPayload } from './backupFormat';
import { deviceSettingsRepository, SqlSessionRepository, SqlUserRepository } from '../data/repositories/registryRepositories';
import type { Clock, CryptoPort, DatabaseOpener, Ids, SecureStorePort } from '../application/ports/platform';
import type { KdfParams, LocalUser } from '../application/ports/repositories';
import { fromHex, toHex, wipe } from '../shared/bytes';
import { err, ok, type Result } from '../shared/result';

export const REGISTRY_FILE = 'registry.db';
export const REGISTRY_KEY = 'paisa.registry.key';
const SESSION_DAYS = 30;
const DUMMY_SALT = new Uint8Array(16);
const DUMMY_PARAMS: KdfParams = { m: 19456, t: 2, p: 1, v: 19 };
const dekKey = (userId: string) => `paisa.dek.${userId}`;

/** An unlocked vault. Holding one is the only way to reach a user's financial data. */
export type VaultHandle = { userId: string; displayName: string; phone: PhoneE164; db: SqlExecutor; rememberMe: boolean; schemaVersion?: number };

export type AuthDeps = { opener: DatabaseOpener; crypto: CryptoPort; secureStore: SecureStorePort; clock: Clock; ids: Ids };

const AUTH_FAILED: AppError = { code: 'auth_failed', message: 'Phone number or password is incorrect.' };

/** The registry's key is gone from Android's secure storage; nothing on this phone can open the old data. */
export class RegistryKeyMissingError extends Error {
  constructor() {
    super(
      'The key that opens Paisa’s data on this phone is gone. This can happen after a phone restore. If you have a backup file, clear Paisa’s storage in Android Settings > Apps, open Paisa and choose Restore from a backup. Clearing storage deletes the locked data.',
    );
    this.name = 'RegistryKeyMissingError';
  }
}

/** Every problem with a new user's details, by field; empty when they can be used. */
export function newUserProblems(input: { phone: string; displayName: string; password: string }): Record<string, string> {
  const phone = normalizePhone(input.phone);
  const fieldErrors: Record<string, string> = {};
  const name = input.displayName.trim();
  if (!name) fieldErrors.displayName = 'Tell us what to call you.';
  else if (name.length > 40) fieldErrors.displayName = 'Use at most 40 characters.';
  if (!phone.ok) fieldErrors.phone = phone.error;
  const pw = passwordProblem(input.password, phone.ok ? phone.value : undefined);
  if (pw) fieldErrors.password = pw;
  return fieldErrors;
}

/** A typing slip in a recovery code, in plain words; null when it could be a real code. */
function recoveryCodeProblem(input: string): string | null {
  const code = normalizeRecoveryCode(input);
  if (!code) return 'Enter your recovery code.';
  if (code.length !== 26) return `The code has 26 characters. You entered ${code.length}.`;
  return isWellFormedRecoveryCode(code) ? null : 'The code never contains the letter U or symbols. Check it again.';
}

/** Every problem with what was typed to recover with a code, by field; empty when it can be tried. */
export function recoveryProblems(input: { phone: string; recoveryCode: string; newPassword: string }): Record<string, string> {
  const fieldErrors = newSecretProblems(input);
  const slip = recoveryCodeProblem(input.recoveryCode);
  if (slip) fieldErrors.recoveryCode = slip;
  return fieldErrors;
}

/** The same for erasing a locked space. */
export function resetProblems(input: { phone: string; newPassword: string; confirmPhrase: string }): Record<string, string> {
  const fieldErrors = newSecretProblems(input);
  if (input.confirmPhrase.trim().toUpperCase() !== 'ERASE') fieldErrors.confirmPhrase = 'Type ERASE to permanently delete the locked data.';
  return fieldErrors;
}

function newSecretProblems(input: { phone: string; newPassword: string }): Record<string, string> {
  const phone = normalizePhone(input.phone);
  const fieldErrors: Record<string, string> = {};
  if (!phone.ok) fieldErrors.phone = phone.error;
  const pw = passwordProblem(input.newPassword, phone.ok ? phone.value : undefined);
  if (pw) fieldErrors.newPassword = pw;
  return fieldErrors;
}

/** Says how long to wait; `otherWay` names another way in, where there is one. */
function lockedError(tries: string, until: number, now: number, otherWay = ''): AppError {
  const s = Math.ceil((until - now) / 1000);
  const minutes = Math.ceil(s / 60);
  const wait = s < 60 ? `${s} second${s === 1 ? '' : 's'}` : `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return { code: 'locked_out', until, message: `Too many wrong ${tries}. Try again in ${wait}${otherWay}.` };
}
const OR_RECOVERY_CODE = ', or use your recovery code';

/** SECURITY_MODEL §2–§6. Registry-level operations; nothing here reads financial data. */
export async function createAuthService(deps: AuthDeps) {
  const { opener, crypto, secureStore, clock, ids } = deps;

  let registryKey = await secureStore.get(REGISTRY_KEY);
  let generatedFreshRegistryKey = false;
  if (!registryKey) {
    const rawKey = ids.randomBytes(32);
    registryKey = toHex(rawKey);
    wipe(rawKey);
    await secureStore.set(REGISTRY_KEY, registryKey);
    generatedFreshRegistryKey = true;
  }
  let registry: SqlExecutor;
  try {
    registry = await opener.open(REGISTRY_FILE, registryKey);
  } catch (e) {
    if (generatedFreshRegistryKey) {
      await secureStore.remove(REGISTRY_KEY).catch(() => undefined);
      // Only a key mismatch means old data exists; other failures keep their own message.
      if (e instanceof Error && e.name === 'WrongDatabaseKeyError') throw new RegistryKeyMissingError();
    }
    throw e;
  }
  await migrate(registry, registryMigrations, clock.now);
  const users = new SqlUserRepository(registry);
  const sessions = new SqlSessionRepository(registry);
  const device = deviceSettingsRepository(registry);

  /** Users who have not confirmed that they saved their recovery code. Only that fact is kept, never the code. */
  const unsavedCodes = async () => (await device.get<string[]>('recovery_code_unsaved')) ?? [];
  async function setCodeUnsaved(userId: string, unsaved: boolean) {
    const others = (await unsavedCodes()).filter((id) => id !== userId);
    await device.set('recovery_code_unsaved', unsaved ? [...others, userId] : others, clock.now());
  }

  /** Wrong recovery codes are counted apart from wrong passwords, so a locked password never blocks the way back in. */
  type CodeTries = Record<string, { failed: number; until: number | null }>;
  const codeTries = async () => (await device.get<CodeTries>('recovery_code_tries')) ?? {};
  async function clearCodeTries(userId: string) {
    const { [userId]: mine, ...others } = await codeTries();
    if (mine) await device.set('recovery_code_tries', others, clock.now());
  }

  /** `init`: 'seed' for a brand-new user, a snapshot when the vault is built from a backup. */
  async function openVault(user: LocalUser, dek: Uint8Array, rememberMe: boolean, init?: 'seed' | Snapshot): Promise<VaultHandle> {
    const db = await opener.open(user.vaultFile, toHex(dek));
    try {
      if (init && init !== 'seed') await loadVault(db, init, user.id, clock.now());
      await migrate(db, vaultMigrations, clock.now);
      if (init === 'seed') await seedVault(db, user.id, ids.uuid, clock.now());
      await assertVaultOwner(db, user.id);
    } catch (e) {
      await db.close().catch(() => undefined);
      throw e;
    }
    await device.set('last_user_id', user.id, clock.now());
    return { userId: user.id, displayName: user.displayName, phone: user.phone, db, rememberMe, schemaVersion: vaultMigrations.length };
  }

  async function rememberSession(user: LocalUser, dek: Uint8Array, rememberMe: boolean) {
    const now = clock.now();
    if (rememberMe) await secureStore.set(dekKey(user.id), toHex(dek));
    else await secureStore.remove(dekKey(user.id));
    await sessions.create(
      { id: ids.uuid(), userId: user.id, rememberMe, secureStoreKey: rememberMe ? dekKey(user.id) : null, expiresAt: now + SESSION_DAYS * 86_400_000, lastUsedAt: now },
      now,
    );
  }

  async function signUp(input: { phone: string; displayName: string; password: string; rememberMe: boolean }): Promise<Result<{ vault: VaultHandle; recoveryCode: string }, AppError>> {
    return createUser(input, 'seed');
  }

  async function createUser(input: { phone: string; displayName: string; password: string; rememberMe: boolean }, init: 'seed' | Snapshot): Promise<Result<{ vault: VaultHandle; recoveryCode: string }, AppError>> {
    const phone = normalizePhone(input.phone);
    const name = input.displayName.trim();
    const fieldErrors = newUserProblems(input);
    if (Object.keys(fieldErrors).length || !phone.ok) return err(validationError(fieldErrors));
    if (await users.findByPhone(phone.value)) return err(validationError({ phone: 'This number already has a space on this phone. Go back and sign in.' }));

    const params = await crypto.calibrate(700);
    const dek = ids.randomBytes(32);
    const passwordSalt = ids.randomBytes(16);
    const recoverySalt = ids.randomBytes(16);
    const recoveryCode = encodeRecoveryCode(ids.randomBytes(16));
    const pwKey = await crypto.argon2id(input.password, passwordSalt, params);
    const rcKey = await crypto.argon2id(recoveryCode, recoverySalt, params);
    const user: LocalUser = {
      id: ids.uuid(), phone: phone.value, displayName: name, kdfParams: params, passwordSalt, recoverySalt,
      dekWrappedByPassword: await crypto.wrap(pwKey, dek), dekWrappedByRecovery: await crypto.wrap(rcKey, dek),
      vaultFile: '', failedAttempts: 0, lockedUntil: null, lastSignInAt: null, createdAt: clock.now(),
    };
    user.vaultFile = `vault_${user.id}.db`;
    wipe(pwKey);
    wipe(rcKey);

    let vault: VaultHandle;
    try {
      vault = await openVault(user, dek, input.rememberMe, init);
      await setCodeUnsaved(user.id, true);
      await users.insert(user);
      await rememberSession(user, dek, input.rememberMe);
    } catch (e) {
      // Never leave a half-created user behind (SECURITY_MODEL §3.5).
      await opener.remove(user.vaultFile).catch(() => undefined);
      await users.delete(user.id).catch(() => undefined);
      await setCodeUnsaved(user.id, false).catch(() => undefined);
      await secureStore.remove(dekKey(user.id)).catch(() => undefined);
      throw e;
    } finally {
      wipe(dek);
    }
    await users.recordSuccess(user.id, clock.now());
    return ok({ vault, recoveryCode: formatRecoveryCode(recoveryCode) });
  }

  function lockedResult(user: LocalUser, otherWay?: string): AppError | null {
    const now = clock.now();
    return user.lockedUntil && user.lockedUntil > now ? lockedError('tries', user.lockedUntil, now, otherWay) : null;
  }

  /** Counts a wrong password; returns the lock error when this attempt started a lock. */
  async function failAttempt(user: LocalUser, otherWay?: string): Promise<AppError | null> {
    const now = clock.now();
    const attempts = user.failedAttempts + 1;
    const delay = lockoutMs(attempts);
    await users.recordFailure(user.id, attempts, delay ? now + delay : null, now);
    return delay ? lockedError('tries', now + delay, now, otherWay) : null;
  }

  async function signIn(input: { phone: string; password: string; rememberMe: boolean }): Promise<Result<VaultHandle, AppError>> {
    const phone = normalizePhone(input.phone);
    if (!phone.ok) return err(validationError({ phone: phone.error }));
    const user = await users.findByPhone(phone.value);
    if (!user) {
      await crypto.argon2id(input.password, DUMMY_SALT, DUMMY_PARAMS); // similar timing for unknown numbers
      return err(AUTH_FAILED);
    }
    const locked = lockedResult(user, OR_RECOVERY_CODE);
    if (locked) return err(locked);
    const key = await crypto.argon2id(input.password, user.passwordSalt, user.kdfParams);
    const dek = await crypto.unwrap(key, user.dekWrappedByPassword);
    wipe(key);
    if (!dek) return err((await failAttempt(user, OR_RECOVERY_CODE)) ?? AUTH_FAILED);
    try {
      await users.recordSuccess(user.id, clock.now());
      await rememberSession(user, dek, input.rememberMe);
      return ok(await openVault(user, dek, input.rememberMe));
    } finally {
      wipe(dek);
    }
  }

  /** Remember Me: unlock without a password while the session is valid and its Keystore item exists. */
  async function resume(userId?: string): Promise<VaultHandle | null> {
    const id = userId ?? (await device.get<string>('last_user_id'));
    if (!id) return null;
    const user = await users.findById(id);
    if (!user) return null;
    const now = clock.now();
    const session = await sessions.active(user.id, now);
    if (!session?.rememberMe || !session.secureStoreKey) return null;
    const hex = await secureStore.get(session.secureStoreKey);
    if (!hex) {
      await sessions.revokeAll(user.id, now); // Keystore item lost: treat as expired (risk R-06)
      return null;
    }
    const dek = fromHex(hex);
    try {
      const vault = await openVault(user, dek, true);
      await sessions.touch(session.id, now + SESSION_DAYS * 86_400_000, now);
      return vault;
    } finally {
      wipe(dek);
    }
  }

  async function signOut(userId: string): Promise<void> {
    await secureStore.remove(dekKey(userId));
    await sessions.revokeAll(userId, clock.now());
  }

  async function unwrapWithRecovery(user: LocalUser, code: string): Promise<Uint8Array | null> {
    const normalized = normalizeRecoveryCode(code);
    if (!isWellFormedRecoveryCode(normalized)) return null;
    const key = await crypto.argon2id(normalized, user.recoverySalt, user.kdfParams);
    const dek = await crypto.unwrap(key, user.dekWrappedByRecovery);
    wipe(key);
    return dek;
  }

  /**
   * Keeps the user's KDF params: the recovery wrap (and backups) were derived with them, and the registry stores one
   * set per user. Recalibrating here would silently break the recovery code.
   */
  async function rewrapPassword(user: LocalUser, dek: Uint8Array, newPassword: string) {
    const salt = ids.randomBytes(16);
    const key = await crypto.argon2id(newPassword, salt, user.kdfParams);
    const wrapped = await crypto.wrap(key, dek);
    wipe(key);
    await users.updatePasswordWrap(user.id, salt, wrapped, user.kdfParams, clock.now());
  }

  /** SECURITY_MODEL §6: offline recovery with the recovery code; the same DEK, a new password wrap. */
  async function recoverWithCode(input: { phone: string; recoveryCode: string; newPassword: string; rememberMe: boolean }): Promise<Result<VaultHandle, AppError>> {
    const phone = normalizePhone(input.phone);
    const fieldErrors = recoveryProblems(input);
    if (Object.keys(fieldErrors).length || !phone.ok) return err(validationError(fieldErrors));
    const user = await users.findByPhone(phone.value);
    const failed: AppError = { code: 'auth_failed', message: 'Phone number or recovery code is incorrect.' };
    if (!user) return err(failed);
    const now = clock.now();
    const tries = await codeTries();
    const mine = tries[user.id];
    if (mine?.until && mine.until > now) return err(lockedError('codes', mine.until, now));
    const dek = await unwrapWithRecovery(user, input.recoveryCode);
    if (!dek) {
      const failedCount = (mine?.failed ?? 0) + 1;
      const delay = lockoutMs(failedCount);
      const until = delay ? now + delay : null;
      await device.set('recovery_code_tries', { ...tries, [user.id]: { failed: failedCount, until } }, now);
      return err(until ? lockedError('codes', until, now) : failed);
    }
    try {
      await rewrapPassword(user, dek, input.newPassword);
      await users.recordSuccess(user.id, clock.now());
      await clearCodeTries(user.id);
      await rememberSession(user, dek, input.rememberMe);
      return ok(await openVault({ ...user }, dek, input.rememberMe));
    } finally {
      wipe(dek);
    }
  }

  /** Requires the current password or the recovery code; an unlocked session alone is not enough. */
  async function changePassword(input: { userId: string; current?: string; recoveryCode?: string; newPassword: string }): Promise<Result<void, AppError>> {
    const user = await users.findById(input.userId);
    if (!user) return err({ code: 'not_found', entity: 'user', message: 'User not found.' });
    const pw = passwordProblem(input.newPassword, user.phone);
    if (pw) return err(validationError({ newPassword: pw }));
    // An empty field or a mistyped code is a slip, not a wrong attempt.
    const slip = input.recoveryCode ? recoveryCodeProblem(input.recoveryCode) : input.current ? null : 'Enter your current password or recovery code.';
    if (slip) return err(validationError({ current: slip }));
    const locked = lockedResult(user);
    if (locked) return err(locked);
    let dek: Uint8Array | null = null;
    if (input.current) {
      const key = await crypto.argon2id(input.current, user.passwordSalt, user.kdfParams);
      dek = await crypto.unwrap(key, user.dekWrappedByPassword);
      wipe(key);
    } else if (input.recoveryCode) dek = await unwrapWithRecovery(user, input.recoveryCode);
    if (!dek) return err((await failAttempt(user)) ?? validationError({ current: 'That password or recovery code is incorrect.' }));
    try {
      await rewrapPassword(user, dek, input.newPassword);
      await users.recordSuccess(user.id, clock.now());
      return ok(undefined);
    } finally {
      wipe(dek);
    }
  }

  async function updateDisplayName(userId: string, displayName: string): Promise<Result<void, AppError>> {
    const name = displayName.trim();
    if (!name || name.length > 40) return err(validationError({ displayName: 'Use 1–40 characters.' }));
    await users.updateProfile(userId, name, clock.now());
    return ok(undefined);
  }

  /** Unwraps the DEK with the current password, counting failures toward lockout. Caller wipes the result. */
  async function verifyPassword(userId: string, password: string): Promise<Result<{ user: LocalUser; dek: Uint8Array }, AppError>> {
    const user = await users.findById(userId);
    if (!user) return err({ code: 'not_found', entity: 'user', message: 'User not found.' });
    const locked = lockedResult(user);
    if (locked) return err(locked);
    const key = await crypto.argon2id(password, user.passwordSalt, user.kdfParams);
    const dek = await crypto.unwrap(key, user.dekWrappedByPassword);
    wipe(key);
    if (!dek) return err((await failAttempt(user)) ?? validationError({ password: 'That password is incorrect.' }, 'That password is incorrect.'));
    return ok({ user, dek });
  }

  /** W6: a new recovery code replaces the old one. Backups made earlier still open with the old code. */
  async function regenerateRecoveryCode(input: { userId: string; password: string }): Promise<Result<string, AppError>> {
    const v = await verifyPassword(input.userId, input.password);
    if (!v.ok) return v;
    const { user, dek } = v.value;
    try {
      const code = encodeRecoveryCode(ids.randomBytes(16));
      const salt = ids.randomBytes(16);
      const key = await crypto.argon2id(code, salt, user.kdfParams);
      const wrapped = await crypto.wrap(key, dek);
      wipe(key);
      await setCodeUnsaved(user.id, true);
      await users.updateRecoveryWrap(user.id, salt, wrapped, clock.now());
      await clearCodeTries(user.id);
      await users.recordSuccess(user.id, clock.now());
      return ok(formatRecoveryCode(code));
    } finally {
      wipe(dek);
    }
  }

  /** W6: erases this user's vault file, saved sign-in and registry entry. The caller closes the vault first; other users are untouched. */
  async function deleteUser(input: { userId: string; password: string; closeCurrent?: () => Promise<void> }): Promise<Result<void, AppError>> {
    const v = await verifyPassword(input.userId, input.password);
    if (!v.ok) return v;
    wipe(v.value.dek);
    const { user } = v.value;
    await input.closeCurrent?.();
    await opener.remove(user.vaultFile);
    await secureStore.remove(dekKey(user.id));
    await sessions.revokeAll(user.id, clock.now());
    await users.delete(user.id);
    await setCodeUnsaved(user.id, false);
    await clearCodeTries(user.id);
    if ((await device.get<string>('last_user_id')) === user.id) await device.set('last_user_id', null, clock.now());
    return ok(undefined);
  }

  /**
   * Offline last-resort recovery when both password and recovery code are lost:
   * requires typing 'ERASE', builds a brand-new encrypted vault for the same phone number + display name,
   * and permanently removes the old unopenable vault without touching other local users.
   */
  async function resetForgottenUser(input: { phone: string; newPassword: string; confirmPhrase: string; rememberMe: boolean }): Promise<Result<{ vault: VaultHandle; recoveryCode: string }, AppError>> {
    const phone = normalizePhone(input.phone);
    const fieldErrors = resetProblems(input);
    if (Object.keys(fieldErrors).length || !phone.ok) return err(validationError(fieldErrors));

    const existing = await users.findByPhone(phone.value);
    if (!existing) return err({ code: 'not_found', entity: 'user', message: 'No local account with this phone number exists on this phone.' });
    const locked = lockedResult(existing);
    if (locked) return err(locked);

    const params = await crypto.calibrate(700);
    const dek = ids.randomBytes(32);
    const passwordSalt = ids.randomBytes(16);
    const recoverySalt = ids.randomBytes(16);
    const recoveryCode = encodeRecoveryCode(ids.randomBytes(16));
    const pwKey = await crypto.argon2id(input.newPassword, passwordSalt, params);
    const rcKey = await crypto.argon2id(recoveryCode, recoverySalt, params);
    const now = clock.now();
    const freshUser: LocalUser = {
      id: ids.uuid(), phone: existing.phone, displayName: existing.displayName, kdfParams: params, passwordSalt, recoverySalt,
      dekWrappedByPassword: await crypto.wrap(pwKey, dek), dekWrappedByRecovery: await crypto.wrap(rcKey, dek),
      vaultFile: '', failedAttempts: 0, lockedUntil: null, lastSignInAt: null, createdAt: now,
    };
    freshUser.vaultFile = `vault_${freshUser.id}.db`;
    wipe(pwKey);
    wipe(rcKey);

    let vault: VaultHandle;
    try {
      vault = await openVault(freshUser, dek, input.rememberMe, 'seed');
      await setCodeUnsaved(freshUser.id, true);
      await sessions.revokeAll(existing.id, now);
      await users.delete(existing.id);
      await users.insert(freshUser);
      await rememberSession(freshUser, dek, input.rememberMe);
      await users.recordSuccess(freshUser.id, now);
    } catch (e) {
      await opener.remove(freshUser.vaultFile).catch(() => undefined);
      await setCodeUnsaved(freshUser.id, false).catch(() => undefined);
      await secureStore.remove(dekKey(freshUser.id)).catch(() => undefined);
      throw e;
    } finally {
      wipe(dek);
    }
    await secureStore.remove(dekKey(existing.id)).catch(() => undefined);
    await opener.remove(existing.vaultFile).catch(() => undefined);
    await setCodeUnsaved(existing.id, false).catch(() => undefined);
    await clearCodeTries(existing.id).catch(() => undefined);
    await device.set('last_user_id', freshUser.id, now);
    return ok({ vault, recoveryCode: formatRecoveryCode(recoveryCode) });
  }

  /** W5: an encrypted copy of the open vault, unlockable with this password or recovery code as they are now. */
  async function exportBackup(input: { userId: string; password: string; db: SqlExecutor; appVersion: string }): Promise<Result<{ fileName: string; text: string; sha256: string; sizeBytes: number; schemaVersion: number }, AppError>> {
    const v = await verifyPassword(input.userId, input.password);
    if (!v.ok) return v;
    const { user, dek } = v.value;
    try {
      const now = clock.now();
      const snapshot = await dumpVault(input.db);
      const sealed = await crypto.wrap(dek, buildPayload({ userId: user.id, phone: user.phone, displayName: user.displayName, createdAt: now, snapshot }));
      const text = encodeFile(
        { createdAt: now, appVersion: input.appVersion },
        { kdf: user.kdfParams, passwordSalt: user.passwordSalt, dekWrappedByPassword: user.dekWrappedByPassword, recoverySalt: user.recoverySalt, dekWrappedByRecovery: user.dekWrappedByRecovery },
        sealed,
      );
      return ok({ fileName: backupFileName(toLocalDate(now, clock.tzOffsetMin())), text, sha256: sha256Hex(text), sizeBytes: text.length, schemaVersion: snapshot.schemaVersion });
    } finally {
      wipe(dek);
    }
  }

  /** What the file says about itself before any secret is typed. */
  function inspectBackup(text: string): Result<{ createdAt: number; appVersion: string }, AppError> {
    const h = readHeader(text);
    return h.ok ? ok({ createdAt: h.header.createdAt, appVersion: h.header.appVersion }) : err(validationError({ file: h.message }, h.message));
  }

  /** Decrypts with the backup-time password or recovery code. Wrong secret, tampering and truncation all fail closed. */
  async function openBackup(text: string, secret: string): Promise<Result<{ payload: BackupPayload; snapshot: Snapshot }, AppError>> {
    const h = readHeader(text);
    if (!h.ok) return err(validationError({ file: h.message }, h.message));
    const u = h.unlockers;
    const pwKey = await crypto.argon2id(secret, u.passwordSalt, u.kdf);
    let dek = await crypto.unwrap(pwKey, u.dekWrappedByPassword);
    wipe(pwKey);
    const code = normalizeRecoveryCode(secret);
    if (!dek && isWellFormedRecoveryCode(code)) {
      const rcKey = await crypto.argon2id(code, u.recoverySalt, u.kdf);
      dek = await crypto.unwrap(rcKey, u.dekWrappedByRecovery);
      wipe(rcKey);
    }
    const wrong = 'That password or recovery code does not open this backup.';
    if (!dek) return err(validationError({ secret: wrong }, wrong));
    const plain = await crypto.unwrap(dek, h.sealed);
    wipe(dek);
    if (!plain) return err({ code: 'storage', message: 'The backup is damaged and cannot be opened.' });
    const p = parsePayload(plain);
    return p.ok ? ok({ payload: p.payload, snapshot: p.snapshot }) : err({ code: 'storage', message: p.message });
  }

  /** Signed out: the backup becomes a new local user (its phone number) with a new password and a new recovery code. */
  async function restoreAsNewUser(input: { fileText: string; secret: string; newPassword: string; rememberMe: boolean }): Promise<Result<{ vault: VaultHandle; recoveryCode: string }, AppError>> {
    const opened = await openBackup(input.fileText, input.secret);
    if (!opened.ok) return opened;
    const { payload, snapshot } = opened.value;
    const phone = normalizePhone(payload.phone);
    if (!phone.ok) return err({ code: 'storage', message: 'The backup is damaged.' });
    if (await users.findByPhone(phone.value))
      return err({ code: 'conflict', kind: 'already_exists', message: 'This backup opens correctly, but this phone number already has a space on this phone. If you can sign in, restore it from Settings > Restore. If you cannot, go to Forgot password > Lost recovery code, erase the locked space, finish or skip setup, then restore this file from Settings > Restore.' });
    const created = await createUser({ phone: payload.phone, displayName: payload.displayName, password: input.newPassword, rememberMe: input.rememberMe }, snapshot);
    if (!created.ok && created.error.code === 'validation' && created.error.fieldErrors.password) return err(validationError({ newPassword: created.error.fieldErrors.password }));
    return created;
  }

  /**
   * Signed in: replaces this user's data with the backup. The new vault is built in a fresh file and checked before the
   * registry points at it; only then is the old file removed, so a failure leaves the current data untouched.
   */
  async function restoreReplace(input: { userId: string; password: string; fileText: string; secret: string; rememberMe: boolean; closeCurrent: () => Promise<void> }): Promise<Result<VaultHandle, AppError>> {
    const v = await verifyPassword(input.userId, input.password);
    if (!v.ok) return v;
    const { user, dek } = v.value;
    try {
      const opened = await openBackup(input.fileText, input.secret);
      if (!opened.ok) return opened;
      if (opened.value.payload.phone !== user.phone)
        return err(invariant('restore.other_user', 'This backup belongs to a different phone number. Sign out and restore it as a new user instead.'));
      const now = clock.now();
      const fresh: LocalUser = { ...user, vaultFile: `vault_${user.id}_${now}.db` };
      let vault: VaultHandle;
      try {
        vault = await openVault(fresh, dek, input.rememberMe, opened.value.snapshot);
      } catch (e) {
        await opener.remove(fresh.vaultFile).catch(() => undefined);
        throw e;
      }
      await users.updateVaultFile(user.id, fresh.vaultFile, now);
      await input.closeCurrent();
      await opener.remove(user.vaultFile).catch(() => undefined); // the registry already points at the new file
      return ok(vault);
    } finally {
      wipe(dek);
    }
  }

  /** Verifies a backup's decryption and integrity without modifying the active database. */
  async function verifyBackup(text: string, secret: string): Promise<Result<{ createdAt: number; schemaVersion: number; counts: Record<string, number> }, AppError>> {
    const opened = await openBackup(text, secret);
    if (!opened.ok) return opened;
    const { payload } = opened.value;
    return ok({ createdAt: payload.createdAt, schemaVersion: payload.schemaVersion, counts: payload.counts });
  }

  const listUsers = async () => (await users.list()).map((u) => ({ id: u.id, displayName: u.displayName, phone: u.phone, lastSignInAt: u.lastSignInAt }));

  return {
    signUp, signIn, resume, signOut, recoverWithCode, resetForgottenUser, changePassword, updateDisplayName, listUsers, regenerateRecoveryCode, deleteUser,
    recoveryCodeUnsaved: async (userId: string) => (await unsavedCodes()).includes(userId),
    markRecoveryCodeSaved: (userId: string) => setCodeUnsaved(userId, false),
    exportBackup, inspectBackup, verifyBackup, restoreAsNewUser, restoreReplace, close: () => registry.close(),
  };
}

export type AuthService = Awaited<ReturnType<typeof createAuthService>>;
