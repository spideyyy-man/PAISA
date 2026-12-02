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
      throw new Error('Paisa’s Android Keystore key is missing while encrypted local profiles still exist. Existing vault files were preserved untouched.');
    }
    throw e;
  }
  await migrate(registry, registryMigrations, clock.now);
  const users = new SqlUserRepository(registry);
  const sessions = new SqlSessionRepository(registry);
  const device = deviceSettingsRepository(registry);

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
    const fieldErrors: Record<string, string> = {};
    if (!phone.ok) fieldErrors.phone = phone.error;
    const name = input.displayName.trim();
    if (!name) fieldErrors.displayName = 'Tell us what to call you.';
    else if (name.length > 40) fieldErrors.displayName = 'Use at most 40 characters.';
    const pw = passwordProblem(input.password, phone.ok ? phone.value : undefined);
    if (pw) fieldErrors.password = pw;
    if (Object.keys(fieldErrors).length || !phone.ok) return err(validationError(fieldErrors));
    if (await users.findByPhone(phone.value)) return err(validationError({ phone: 'A local user with this phone number already exists on this device.' }));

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
      await users.insert(user);
      await rememberSession(user, dek, input.rememberMe);
    } catch (e) {
      // Never leave a half-created user behind (SECURITY_MODEL §3.5).
      await opener.remove(user.vaultFile).catch(() => undefined);
      await users.delete(user.id).catch(() => undefined);
      await secureStore.remove(dekKey(user.id)).catch(() => undefined);
      throw e;
    } finally {
      wipe(dek);
    }
    await users.recordSuccess(user.id, clock.now());
    return ok({ vault, recoveryCode: formatRecoveryCode(recoveryCode) });
  }

  async function lockedResult(user: LocalUser): Promise<AppError | null> {
    const now = clock.now();
    return user.lockedUntil && user.lockedUntil > now
      ? { code: 'locked_out', until: user.lockedUntil, message: 'Too many attempts. Try again after the timer ends.' }
      : null;
  }

  async function failAttempt(user: LocalUser) {
    const attempts = user.failedAttempts + 1;
    const delay = lockoutMs(attempts);
    await users.recordFailure(user.id, attempts, delay ? clock.now() + delay : null, clock.now());
  }

  async function signIn(input: { phone: string; password: string; rememberMe: boolean }): Promise<Result<VaultHandle, AppError>> {
    const phone = normalizePhone(input.phone);
    if (!phone.ok) return err(validationError({ phone: phone.error }));
    const user = await users.findByPhone(phone.value);
    if (!user) {
      await crypto.argon2id(input.password, DUMMY_SALT, DUMMY_PARAMS); // similar timing for unknown numbers
      return err(AUTH_FAILED);
    }
    const locked = await lockedResult(user);
    if (locked) return err(locked);
    const key = await crypto.argon2id(input.password, user.passwordSalt, user.kdfParams);
    const dek = await crypto.unwrap(key, user.dekWrappedByPassword);
    wipe(key);
    if (!dek) {
      await failAttempt(user);
      return err(AUTH_FAILED);
    }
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
    if (!phone.ok) return err(validationError({ phone: phone.error }));
    const pw = passwordProblem(input.newPassword, phone.value);
    if (pw) return err(validationError({ newPassword: pw }));
    const user = await users.findByPhone(phone.value);
    const failed: AppError = { code: 'auth_failed', message: 'Phone number or recovery code is incorrect.' };
    if (!user) return err(failed);
    const locked = await lockedResult(user);
    if (locked) return err(locked);
    const dek = await unwrapWithRecovery(user, input.recoveryCode);
    if (!dek) {
      await failAttempt(user);
      return err(failed);
    }
    try {
      await rewrapPassword(user, dek, input.newPassword);
      await users.recordSuccess(user.id, clock.now());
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
    const locked = await lockedResult(user);
    if (locked) return err(locked);
    let dek: Uint8Array | null = null;
    if (input.current) {
      const key = await crypto.argon2id(input.current, user.passwordSalt, user.kdfParams);
      dek = await crypto.unwrap(key, user.dekWrappedByPassword);
      wipe(key);
    } else if (input.recoveryCode) dek = await unwrapWithRecovery(user, input.recoveryCode);
    if (!dek) {
      await failAttempt(user);
      return err(validationError({ current: 'That password or recovery code is incorrect.' }));
    }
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
    const locked = await lockedResult(user);
    if (locked) return err(locked);
    const key = await crypto.argon2id(password, user.passwordSalt, user.kdfParams);
    const dek = await crypto.unwrap(key, user.dekWrappedByPassword);
    wipe(key);
    if (!dek) {
      await failAttempt(user);
      return err(validationError({ password: 'That password is incorrect.' }, 'That password is incorrect.'));
    }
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
      await users.updateRecoveryWrap(user.id, salt, wrapped, clock.now());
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
    const fieldErrors: Record<string, string> = {};
    if (!phone.ok) fieldErrors.phone = phone.error;
    const pw = passwordProblem(input.newPassword, phone.ok ? phone.value : undefined);
    if (pw) fieldErrors.newPassword = pw;
    if (input.confirmPhrase.trim().toUpperCase() !== 'ERASE') fieldErrors.confirmPhrase = 'Type ERASE to permanently delete the locked data.';
    if (Object.keys(fieldErrors).length || !phone.ok) return err(validationError(fieldErrors));

    const existing = await users.findByPhone(phone.value);
    if (!existing) return err({ code: 'not_found', entity: 'user', message: 'No local account with this phone number exists on this phone.' });
    const locked = await lockedResult(existing);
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
      await sessions.revokeAll(existing.id, now);
      await users.delete(existing.id);
      await users.insert(freshUser);
      await rememberSession(freshUser, dek, input.rememberMe);
      await users.recordSuccess(freshUser.id, now);
    } catch (e) {
      await opener.remove(freshUser.vaultFile).catch(() => undefined);
      await secureStore.remove(dekKey(freshUser.id)).catch(() => undefined);
      throw e;
    } finally {
      wipe(dek);
    }
    await secureStore.remove(dekKey(existing.id)).catch(() => undefined);
    await opener.remove(existing.vaultFile).catch(() => undefined);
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
      return err({ code: 'conflict', kind: 'already_exists', message: 'Someone with this phone number already uses Paisa on this phone. Sign in as them and restore from Settings to replace their data.' });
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
    exportBackup, inspectBackup, verifyBackup, restoreAsNewUser, restoreReplace, close: () => registry.close(),
  };
}

export type AuthService = Awaited<ReturnType<typeof createAuthService>>;
