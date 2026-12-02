// Generated from docs/DATABASE_SCHEMA.md §2. Keep both in sync; never edit an applied migration.
import type { Migration } from '../migrate';

export const registryMigrations: Migration[] = [
  {
    version: 1,
    name: 'init',
    sql: `
CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL,
  applied_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE users (
  id                       TEXT    PRIMARY KEY CHECK (length(id) = 36),
  phone_e164               TEXT    NOT NULL CHECK (phone_e164 GLOB '+[1-9][0-9]*' AND length(phone_e164) BETWEEN 8 AND 16),
  display_name             TEXT    NOT NULL CHECK (length(display_name) BETWEEN 1 AND 40),
  kdf_algorithm            TEXT    NOT NULL CHECK (kdf_algorithm = 'argon2id'),
  kdf_params               TEXT    NOT NULL,            -- JSON {"m":65536,"t":3,"p":1,"v":19}
  password_salt            BLOB    NOT NULL CHECK (length(password_salt) = 16),
  dek_wrapped_by_password  BLOB    NOT NULL,            -- AES-256-GCM: nonce(12) | ciphertext(32) | tag(16)
  recovery_salt            BLOB    NOT NULL CHECK (length(recovery_salt) = 16),
  dek_wrapped_by_recovery  BLOB    NOT NULL,
  vault_file               TEXT    NOT NULL UNIQUE,
  failed_attempts          INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until             INTEGER,
  last_sign_in_at          INTEGER,
  created_at               INTEGER NOT NULL,
  updated_at               INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_users_phone ON users(phone_e164);

CREATE TABLE user_sessions (
  id                TEXT    PRIMARY KEY CHECK (length(id) = 36),
  user_id           TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  remember_me       INTEGER NOT NULL CHECK (remember_me IN (0,1)),
  secure_store_key  TEXT,                               -- alias of the Keystore-protected DEK copy; NULL when remember_me = 0
  created_at        INTEGER NOT NULL,
  last_used_at      INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL,
  revoked_at        INTEGER,
  CHECK ((remember_me = 1) = (secure_store_key IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX ux_sessions_one_active ON user_sessions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE device_settings (
  key         TEXT    PRIMARY KEY,                      -- e.g. 'last_user_id', 'onboarding_seen'
  value       TEXT    NOT NULL,                         -- JSON, validated by Zod on read
  updated_at  INTEGER NOT NULL
) STRICT;
`,
  },
];
