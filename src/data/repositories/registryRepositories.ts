import type { PhoneE164 } from '../../domain/auth/credentials';
import type {
  DeviceSettingsRepository,
  KdfParams,
  LocalUser,
  Session,
  SessionRepository,
  UserRepository,
} from '../../application/ports/repositories';
import type { SqlExecutor } from '../db/executor';
import { SqlSettingsRepository } from './vaultRepositories';

type UserRow = {
  id: string; phone_e164: string; display_name: string; kdf_params: string; password_salt: Uint8Array; dek_wrapped_by_password: Uint8Array;
  recovery_salt: Uint8Array; dek_wrapped_by_recovery: Uint8Array; vault_file: string; failed_attempts: number; locked_until: number | null;
  last_sign_in_at: number | null; created_at: number;
};

const bytes = (b: Uint8Array | ArrayBuffer): Uint8Array => (b instanceof Uint8Array ? new Uint8Array(b) : new Uint8Array(b));

const toUser = (r: UserRow): LocalUser => ({
  id: r.id, phone: r.phone_e164 as PhoneE164, displayName: r.display_name, kdfParams: JSON.parse(r.kdf_params) as KdfParams,
  passwordSalt: bytes(r.password_salt), dekWrappedByPassword: bytes(r.dek_wrapped_by_password), recoverySalt: bytes(r.recovery_salt),
  dekWrappedByRecovery: bytes(r.dek_wrapped_by_recovery), vaultFile: r.vault_file, failedAttempts: r.failed_attempts, lockedUntil: r.locked_until,
  lastSignInAt: r.last_sign_in_at, createdAt: r.created_at,
});

export class SqlUserRepository implements UserRepository {
  constructor(private db: SqlExecutor) {}

  async list() {
    return (await this.db.all<UserRow>('SELECT * FROM users ORDER BY created_at')).map(toUser);
  }

  async findById(id: string) {
    const r = await this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
    return r ? toUser(r) : null;
  }

  async findByPhone(phone: PhoneE164) {
    const r = await this.db.get<UserRow>('SELECT * FROM users WHERE phone_e164 = ?', [phone]);
    return r ? toUser(r) : null;
  }

  async insert(u: LocalUser) {
    await this.db.run(
      `INSERT INTO users (id, phone_e164, display_name, kdf_algorithm, kdf_params, password_salt, dek_wrapped_by_password, recovery_salt,
         dek_wrapped_by_recovery, vault_file, failed_attempts, locked_until, last_sign_in_at, created_at, updated_at)
       VALUES (?, ?, ?, 'argon2id', ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
      [u.id, u.phone, u.displayName, JSON.stringify(u.kdfParams), u.passwordSalt, u.dekWrappedByPassword, u.recoverySalt, u.dekWrappedByRecovery, u.vaultFile, u.createdAt, u.createdAt],
    );
  }

  async updateProfile(id: string, displayName: string, now: number) {
    await this.db.run('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?', [displayName, now, id]);
  }

  async updatePasswordWrap(id: string, salt: Uint8Array, wrapped: Uint8Array, params: KdfParams, now: number) {
    await this.db.run('UPDATE users SET password_salt = ?, dek_wrapped_by_password = ?, kdf_params = ?, updated_at = ? WHERE id = ?', [salt, wrapped, JSON.stringify(params), now, id]);
  }

  async updateRecoveryWrap(id: string, salt: Uint8Array, wrapped: Uint8Array, now: number) {
    await this.db.run('UPDATE users SET recovery_salt = ?, dek_wrapped_by_recovery = ?, updated_at = ? WHERE id = ?', [salt, wrapped, now, id]);
  }

  async updateVaultFile(id: string, vaultFile: string, now: number) {
    await this.db.run('UPDATE users SET vault_file = ?, updated_at = ? WHERE id = ?', [vaultFile, now, id]);
  }

  async recordFailure(id: string, failedAttempts: number, lockedUntil: number | null, now: number) {
    await this.db.run('UPDATE users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?', [failedAttempts, lockedUntil, now, id]);
  }

  async recordSuccess(id: string, now: number) {
    await this.db.run('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_sign_in_at = ?, updated_at = ? WHERE id = ?', [now, now, id]);
  }

  async delete(id: string) {
    await this.db.run('DELETE FROM users WHERE id = ?', [id]);
  }
}

type SessionRow = { id: string; user_id: string; remember_me: number; secure_store_key: string | null; expires_at: number; last_used_at: number };

export class SqlSessionRepository implements SessionRepository {
  constructor(private db: SqlExecutor) {}

  async active(userId: string, now: number): Promise<Session | null> {
    const r = await this.db.get<SessionRow>('SELECT * FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?', [userId, now]);
    return r ? { id: r.id, userId: r.user_id, rememberMe: r.remember_me === 1, secureStoreKey: r.secure_store_key, expiresAt: r.expires_at, lastUsedAt: r.last_used_at } : null;
  }

  async create(s: Session, now: number) {
    await this.db.run('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [now, s.userId]);
    await this.db.run(
      'INSERT INTO user_sessions (id, user_id, remember_me, secure_store_key, created_at, last_used_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
      [s.id, s.userId, s.rememberMe ? 1 : 0, s.secureStoreKey, now, now, s.expiresAt],
    );
  }

  async touch(id: string, expiresAt: number, now: number) {
    await this.db.run('UPDATE user_sessions SET last_used_at = ?, expires_at = ? WHERE id = ?', [now, expiresAt, id]);
  }

  async revokeAll(userId: string, now: number) {
    await this.db.run('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [now, userId]);
  }
}

export const deviceSettingsRepository = (db: SqlExecutor): DeviceSettingsRepository => new SqlSettingsRepository(db, 'device_settings');
