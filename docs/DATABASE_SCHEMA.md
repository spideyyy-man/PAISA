# Database Schema

Status: **Proposed — awaiting approval** · Last updated: 2026-11-28 · Diagram: [ER_DIAGRAM.md](ER_DIAGRAM.md) · Rules: [FINANCIAL_RULES.md](FINANCIAL_RULES.md)

## 1. Physical layout [D]

| File | Contents | Encryption key |
|---|---|---|
| `registry.db` | Local users, auth material, sessions, device settings | Random 256-bit key held in `expo-secure-store` (Android Keystore-backed) |
| `vault_<userId>.db` (one per user) | All of that user's financial data | That user's random 256-bit **data encryption key (DEK)**, unlocked by password, recovery key or a Remember Me session ([SECURITY_MODEL.md](SECURITY_MODEL.md)) |

**Why per-user vault files rather than one DB with `user_id` columns.** Isolation becomes *cryptographic* rather than a `WHERE user_id = ?` clause that one missed join could break. User B cannot open User A's vault without A's password, recovery key or A's Remember Me session. Backup, restore and "delete my data" become whole-file operations. Inside a vault every row belongs to the vault's owner, which `vault_meta.user_id` records and the app checks on open. That is the "user ownership" column for every vault table. Trade-off: no cross-user queries, which the product forbids anyway.

### 1.1 Conventions

- Engine: SQLCipher through `expo-sqlite` (`useSQLCipher: true`). The key is set as a raw key (`PRAGMA key = "x'<64 hex>'"`), so SQLCipher's PBKDF2 step is skipped. Our Argon2id step happens before it.
- **Fail closed:** immediately after `PRAGMA key`, run `PRAGMA cipher_version`. No row means no encryption → abort with `EncryptionUnavailableError`. Never continue unencrypted. (expo-sqlite documents that `PRAGMA key` is silently ignored without SQLCipher.)
- Per connection: `PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;`
- All tables are `STRICT` (needs SQLite ≥ 3.37; verify with `SELECT sqlite_version()` at M3).
- IDs: `TEXT` UUID v4 (`expo-crypto.randomUUID()`), `CHECK (length(id) = 36)`.
- Money: `INTEGER` paise. Never `REAL`.
- Times: `INTEGER` UTC epoch **milliseconds** (`*_at`). Local calendar dates: `TEXT 'YYYY-MM-DD'`.
- Booleans: `INTEGER CHECK (x IN (0,1))`.
- Enums: `TEXT` with `CHECK (x IN (...))`, mirrored by Zod enums in `src/domain`.
- Soft deletion/archival: `archived_at` (accounts, categories, sources) or `deleted_at` (transactions). Partial unique indexes ignore archived rows.
- `created_at` and `updated_at` on every mutable table. `updated_at` is set by the repository (no triggers, so the logic is testable in one place).

## 2. Registry DB

```sql
-- migration registry/0001_init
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
```

- No password hash is stored. The password is verified by successfully AES-GCM-unwrapping `dek_wrapped_by_password` with `Argon2id(password, password_salt)`, because the GCM tag authenticates it. This satisfies "Argon2id, never plaintext" and stores nothing that is useful without the Argon2 work.
- `phone_e164` is a local identifier only and is not verified ([SECURITY_MODEL.md §7](SECURITY_MODEL.md)).

## 3. Vault DB (per user)

```sql
-- migration vault/0001_init
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL
) STRICT;

CREATE TABLE vault_meta (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  user_id     TEXT    NOT NULL CHECK (length(user_id) = 36),
  created_at  INTEGER NOT NULL
) STRICT;

-- ── Accounts ────────────────────────────────────────────────
CREATE TABLE accounts (
  id                     TEXT    PRIMARY KEY CHECK (length(id) = 36),
  name                   TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  institution            TEXT    CHECK (institution IS NULL OR length(institution) <= 60),
  kind                   TEXT    NOT NULL CHECK (kind IN ('savings','current','wallet','cash','credit_card')),
  nature                 TEXT    GENERATED ALWAYS AS (CASE kind WHEN 'credit_card' THEN 'liability' ELSE 'asset' END) VIRTUAL,
  last4                  TEXT    CHECK (last4 IS NULL OR (length(last4) = 4 AND last4 GLOB '[0-9][0-9][0-9][0-9]')),
  currency               TEXT    NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  opening_balance_paise  INTEGER NOT NULL,              -- asset-positive; card outstanding ₹5,000 = -500000
  opening_balance_date   TEXT    NOT NULL CHECK (opening_balance_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  display_order          INTEGER NOT NULL DEFAULT 0,
  archived_at            INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_accounts_name_active ON accounts(lower(name)) WHERE archived_at IS NULL;
CREATE INDEX ix_accounts_kind ON accounts(kind) WHERE archived_at IS NULL;

CREATE TABLE account_aliases (                          -- strings that identify an account inside evidence
  id                TEXT    PRIMARY KEY CHECK (length(id) = 36),
  account_id        TEXT    NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  alias_type        TEXT    NOT NULL CHECK (alias_type IN ('masked_number','vpa','sender_id','statement_name','other')),
  value_normalized  TEXT    NOT NULL CHECK (length(value_normalized) BETWEEN 2 AND 120),
  created_at        INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_alias_value ON account_aliases(alias_type, value_normalized);  -- one alias → one account
CREATE INDEX ix_alias_account ON account_aliases(account_id);

CREATE TABLE account_subscriptions (                    -- account ↔ SIM mapping, always user-confirmed
  id                         TEXT    PRIMARY KEY CHECK (length(id) = 36),
  account_id                 TEXT    NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  subscription_id            INTEGER,                   -- Android subId when readable; NULL if unavailable
  sim_slot_index             INTEGER CHECK (sim_slot_index IS NULL OR sim_slot_index >= 0),
  carrier_name               TEXT,
  phone_number_user_entered  TEXT,                      -- user-typed; the OS often cannot supply it
  label                      TEXT    NOT NULL CHECK (length(label) BETWEEN 1 AND 40),
  confirmed_by_user_at       INTEGER NOT NULL,
  removed_at                 INTEGER,
  created_at                 INTEGER NOT NULL,
  updated_at                 INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_acctsub_one_per_account ON account_subscriptions(account_id) WHERE removed_at IS NULL;
CREATE INDEX ix_acctsub_sub ON account_subscriptions(subscription_id) WHERE removed_at IS NULL;

CREATE TABLE payment_sources (                          -- UPI apps, cards, net banking: instruments, not accounts
  id            TEXT    PRIMARY KEY CHECK (length(id) = 36),
  name          TEXT    NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  kind          TEXT    NOT NULL CHECK (kind IN ('upi_app','debit_card','credit_card','net_banking','wallet_app','other')),
  package_name  TEXT,                                   -- Android package, for a future notification adapter
  archived_at   INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_source_name_active ON payment_sources(lower(name)) WHERE archived_at IS NULL;

CREATE TABLE payment_source_account_mappings (
  id                 TEXT    PRIMARY KEY CHECK (length(id) = 36),
  payment_source_id  TEXT    NOT NULL REFERENCES payment_sources(id) ON DELETE RESTRICT,
  account_id         TEXT    NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  vpa                TEXT,
  is_default         INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  removed_at         INTEGER,
  created_at         INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_psam_pair ON payment_source_account_mappings(payment_source_id, account_id) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX ux_psam_one_default ON payment_source_account_mappings(payment_source_id) WHERE is_default = 1 AND removed_at IS NULL;

-- ── Categories ──────────────────────────────────────────────
CREATE TABLE categories (
  id             TEXT    PRIMARY KEY CHECK (length(id) = 36),
  name           TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 30),
  kind           TEXT    NOT NULL CHECK (kind IN ('expense','income')),
  icon           TEXT    NOT NULL,                      -- Lucide icon name from the allow-list
  is_system      INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),   -- 'Uncategorised', 'Bank charges'
  display_order  INTEGER NOT NULL DEFAULT 0,
  archived_at    INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX ux_category_name_active ON categories(kind, lower(name)) WHERE archived_at IS NULL;

-- ── Imports (before transactions; referenced by them) ─────────
CREATE TABLE import_batches (
  id                               TEXT    PRIMARY KEY CHECK (length(id) = 36),
  account_id                       TEXT    NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  file_name                        TEXT    NOT NULL,
  file_sha256                      TEXT    NOT NULL CHECK (length(file_sha256) = 64),
  file_size_bytes                  INTEGER NOT NULL CHECK (file_size_bytes > 0),
  format                           TEXT    NOT NULL CHECK (format IN ('csv')),
  column_mapping                   TEXT    NOT NULL,    -- JSON, Zod-validated; reused for the next import to this account
  date_format                      TEXT    NOT NULL,
  status                           TEXT    NOT NULL CHECK (status IN ('previewing','committed','cancelled','failed')),
  row_count                        INTEGER NOT NULL DEFAULT 0,
  parsed_count                     INTEGER NOT NULL DEFAULT 0,
  error_count                      INTEGER NOT NULL DEFAULT 0,
  duplicate_count                  INTEGER NOT NULL DEFAULT 0,
  linked_count                     INTEGER NOT NULL DEFAULT 0,
  created_count                    INTEGER NOT NULL DEFAULT 0,
  review_count                     INTEGER NOT NULL DEFAULT 0,
  statement_period_start           TEXT,
  statement_period_end             TEXT,
  statement_closing_balance_paise  INTEGER,
  error_message                    TEXT,
  created_at                       INTEGER NOT NULL,
  committed_at                     INTEGER,
  updated_at                       INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_import_file ON import_batches(file_sha256);
CREATE INDEX ix_import_account ON import_batches(account_id, created_at DESC);

-- ── Transactions and ledger ─────────────────────────────────
CREATE TABLE transactions (
  id                        TEXT    PRIMARY KEY CHECK (length(id) = 36),
  type                      TEXT    NOT NULL CHECK (type IN ('expense','income','transfer','refund','cash_withdrawal','cash_deposit','adjustment')),
  status                    TEXT    NOT NULL CHECK (status IN ('pending','completed','failed','reversed','unknown')),
  amount_paise              INTEGER NOT NULL CHECK (amount_paise > 0),      -- magnitude; direction lives in ledger_entries
  occurred_at               INTEGER NOT NULL,
  occurred_tz_offset_min    INTEGER NOT NULL CHECK (occurred_tz_offset_min BETWEEN -840 AND 840),
  occurred_local_date       TEXT    NOT NULL CHECK (occurred_local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  description               TEXT    NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 120),
  merchant_normalized       TEXT,
  category_id               TEXT    REFERENCES categories(id) ON DELETE RESTRICT,
  notes                     TEXT    CHECK (notes IS NULL OR length(notes) <= 500),
  reference                 TEXT    CHECK (reference IS NULL OR length(reference) BETWEEN 4 AND 64),  -- UTR / ref no, normalized upper-case
  refund_of_transaction_id  TEXT    REFERENCES transactions(id) ON DELETE RESTRICT,
  parent_transaction_id     TEXT    REFERENCES transactions(id) ON DELETE RESTRICT,   -- fee → its transfer
  adjustment_reason         TEXT    CHECK (adjustment_reason IN ('opening_balance_correction','reconciliation','manual')),
  source                    TEXT    NOT NULL CHECK (source IN ('manual','csv_import','sms','notification','system')),
  import_batch_id           TEXT    REFERENCES import_batches(id) ON DELETE RESTRICT,
  needs_review              INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1)),
  deleted_at                INTEGER,
  deleted_reason            TEXT,
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL,
  CHECK ( (type IN ('expense','income') AND category_id IS NOT NULL)
       OR (type = 'refund' AND (refund_of_transaction_id IS NOT NULL OR category_id IS NOT NULL))
       OR (type IN ('transfer','cash_withdrawal','cash_deposit','adjustment') AND category_id IS NULL) ),
  CHECK (type = 'refund' OR refund_of_transaction_id IS NULL),
  CHECK ((type = 'adjustment') = (adjustment_reason IS NOT NULL)),
  CHECK (refund_of_transaction_id IS NULL OR refund_of_transaction_id <> id),
  CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL))
) STRICT;
CREATE INDEX ix_tx_date       ON transactions(occurred_local_date DESC, occurred_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_type_date  ON transactions(type, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_status     ON transactions(status) WHERE deleted_at IS NULL AND status <> 'completed';
CREATE INDEX ix_tx_category   ON transactions(category_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_reference  ON transactions(reference) WHERE reference IS NOT NULL;
CREATE INDEX ix_tx_refund_of  ON transactions(refund_of_transaction_id) WHERE refund_of_transaction_id IS NOT NULL;
CREATE INDEX ix_tx_parent     ON transactions(parent_transaction_id) WHERE parent_transaction_id IS NOT NULL;
CREATE INDEX ix_tx_review     ON transactions(needs_review) WHERE needs_review = 1;

CREATE TABLE ledger_entries (
  id              TEXT    PRIMARY KEY CHECK (length(id) = 36),
  transaction_id  TEXT    NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  account_id      TEXT    NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  amount_paise    INTEGER NOT NULL CHECK (amount_paise <> 0),   -- signed, asset-positive
  created_at      INTEGER NOT NULL,
  UNIQUE (transaction_id, account_id)                           -- makes self-transfer impossible
) STRICT;
CREATE INDEX ix_le_account ON ledger_entries(account_id, transaction_id);

-- ── Evidence and matching ───────────────────────────────────
CREATE TABLE transaction_evidence (
  id                     TEXT    PRIMARY KEY CHECK (length(id) = 36),
  source                 TEXT    NOT NULL CHECK (source IN ('csv_import','sms','notification')),
  dedupe_key             TEXT    NOT NULL CHECK (length(dedupe_key) = 64),
  import_batch_id        TEXT    REFERENCES import_batches(id) ON DELETE RESTRICT,
  row_number             INTEGER,
  raw_text               TEXT    NOT NULL,              -- original row / message, kept verbatim inside the encrypted vault
  sender                 TEXT,
  subscription_id        INTEGER,
  sim_slot_index         INTEGER,
  received_at            INTEGER NOT NULL,
  parsed_occurred_at     INTEGER,
  parsed_local_date      TEXT,
  parsed_amount_paise    INTEGER CHECK (parsed_amount_paise IS NULL OR parsed_amount_paise > 0),
  parsed_direction       TEXT    CHECK (parsed_direction IN ('debit','credit')),
  parsed_reference       TEXT,
  parsed_account_hint    TEXT,
  parsed_merchant        TEXT,
  parsed_balance_paise   INTEGER,
  parse_confidence       INTEGER CHECK (parse_confidence BETWEEN 0 AND 100),
  parse_error            TEXT,
  resolved_account_id    TEXT    REFERENCES accounts(id) ON DELETE RESTRICT,
  state                  TEXT    NOT NULL CHECK (state IN ('new','needs_review','linked','created_transaction','ignored')),
  transaction_id         TEXT    REFERENCES transactions(id) ON DELETE RESTRICT,
  link_method            TEXT    CHECK (link_method IN ('auto_exact','user_confirmed','user_created')),
  resolved_at            INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  UNIQUE (source, dedupe_key),                                  -- idempotent ingestion
  CHECK ((state IN ('linked','created_transaction')) = (transaction_id IS NOT NULL)),
  CHECK ((transaction_id IS NULL) = (link_method IS NULL))
) STRICT;
CREATE INDEX ix_ev_state   ON transaction_evidence(state) WHERE state IN ('new','needs_review');
CREATE INDEX ix_ev_tx      ON transaction_evidence(transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX ix_ev_batch   ON transaction_evidence(import_batch_id, row_number);
CREATE INDEX ix_ev_ref     ON transaction_evidence(parsed_reference) WHERE parsed_reference IS NOT NULL;

CREATE TABLE match_candidates (                         -- possible duplicates awaiting a user decision
  id              TEXT    PRIMARY KEY CHECK (length(id) = 36),
  evidence_id     TEXT    NOT NULL REFERENCES transaction_evidence(id) ON DELETE CASCADE,
  transaction_id  TEXT    NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  score           INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  reasons         TEXT    NOT NULL,                     -- JSON array of signal codes
  status          TEXT    NOT NULL CHECK (status IN ('open','accepted','rejected')),
  created_at      INTEGER NOT NULL,
  decided_at      INTEGER,
  UNIQUE (evidence_id, transaction_id)
) STRICT;
CREATE INDEX ix_mc_open ON match_candidates(evidence_id) WHERE status = 'open';

-- ── Reconciliation ──────────────────────────────────────────
CREATE TABLE reconciliation_records (
  id                          TEXT    PRIMARY KEY CHECK (length(id) = 36),
  account_id                  TEXT    NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  statement_date              TEXT    NOT NULL,
  statement_balance_paise     INTEGER NOT NULL,
  calculated_balance_paise    INTEGER NOT NULL,         -- snapshot at reconcile time
  difference_paise            INTEGER NOT NULL,
  status                      TEXT    NOT NULL CHECK (status IN ('matched','difference_open','resolved_with_adjustment','difference_accepted')),
  adjustment_transaction_id   TEXT    REFERENCES transactions(id) ON DELETE RESTRICT,
  import_batch_id             TEXT    REFERENCES import_batches(id) ON DELETE RESTRICT,
  note                        TEXT,
  created_at                  INTEGER NOT NULL,
  resolved_at                 INTEGER,
  CHECK (difference_paise = statement_balance_paise - calculated_balance_paise),
  CHECK ((status = 'matched') = (difference_paise = 0)),
  CHECK ((status = 'resolved_with_adjustment') = (adjustment_transaction_id IS NOT NULL))
) STRICT;
CREATE INDEX ix_recon_account ON reconciliation_records(account_id, statement_date DESC);

-- ── Collection health, settings, backups, audit ─────────────
CREATE TABLE collection_health (
  source              TEXT    PRIMARY KEY CHECK (source IN ('manual','csv_import','sms','notification')),
  enabled             INTEGER NOT NULL CHECK (enabled IN (0,1)),
  permission_state    TEXT    NOT NULL CHECK (permission_state IN ('not_applicable','not_requested','granted','denied','unavailable')),
  last_event_at       INTEGER,
  last_success_at     INTEGER,
  last_error_at       INTEGER,
  last_error_message  TEXT,
  events_total        INTEGER NOT NULL DEFAULT 0,
  events_failed       INTEGER NOT NULL DEFAULT 0,
  updated_at          INTEGER NOT NULL
) STRICT;

CREATE TABLE app_settings (
  key         TEXT    PRIMARY KEY,                      -- 'privacy_mode', 'default_account_id', 'week_start', ...
  value       TEXT    NOT NULL,                         -- JSON, Zod-validated per key
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE TABLE backup_metadata (
  id              TEXT    PRIMARY KEY CHECK (length(id) = 36),
  kind            TEXT    NOT NULL CHECK (kind IN ('export','restore')),
  status          TEXT    NOT NULL CHECK (status IN ('in_progress','completed','failed')),
  file_name       TEXT    NOT NULL,
  size_bytes      INTEGER,
  sha256          TEXT    CHECK (sha256 IS NULL OR length(sha256) = 64),
  schema_version  INTEGER NOT NULL,
  app_version     TEXT    NOT NULL,
  error_message   TEXT,
  created_at      INTEGER NOT NULL,
  completed_at    INTEGER
) STRICT;

CREATE TABLE audit_events (                             -- traceable corrections
  id           TEXT    PRIMARY KEY CHECK (length(id) = 36),
  entity_type  TEXT    NOT NULL CHECK (entity_type IN ('transaction','account','category','evidence','reconciliation','payment_source','setting')),
  entity_id    TEXT    NOT NULL,
  action       TEXT    NOT NULL CHECK (action IN ('create','update','status_change','delete','restore','link','unlink','archive','unarchive')),
  before_json  TEXT,
  after_json   TEXT,
  reason       TEXT,
  created_at   INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_audit_entity ON audit_events(entity_type, entity_id, created_at);
```

## 4. Table purposes and relationships

| Table | Purpose | Key relationships |
|---|---|---|
| users (registry) | Local identity and wrapped vault key | 1 → n user_sessions; 1 → 1 vault file |
| user_sessions (registry) | Remember Me / active session record | n → 1 users |
| device_settings (registry) | Non-financial, device-level preferences (last user) | — |
| vault_meta | Proves which user owns this vault | checked on open |
| accounts | Real financial accounts | 1 → n ledger_entries, aliases, subscriptions, mappings, imports, reconciliations |
| account_aliases | Masked numbers, VPAs and sender IDs used to resolve evidence to an account | n → 1 accounts; an alias is unique across accounts |
| account_subscriptions | User-confirmed SIM ↔ account mapping | n → 1 accounts (one active per account) |
| payment_sources | Instruments/apps used to pay | n ↔ n accounts via mappings |
| payment_source_account_mappings | Which accounts a source debits; default account | joins sources and accounts |
| categories | Per-user expense/income categories | 1 → n transactions |
| transactions | Normalized financial events | 1 → n ledger_entries; self-refs for refund and fee; 1 → n evidence |
| ledger_entries | Signed postings per account | n → 1 transactions, accounts |
| transaction_evidence | Raw observations, kept separate from transactions | n → 1 transaction (once resolved); n → 1 import_batches |
| match_candidates | Possible evidence ↔ transaction duplicates for review | n → 1 evidence, transactions |
| import_batches | One statement-file import with counts and column mapping | 1 → n evidence, transactions |
| reconciliation_records | Statement balance vs calculated balance | n → 1 accounts; optional adjustment transaction |
| collection_health | Status per ingestion source | — |
| app_settings | Per-user preferences | — |
| backup_metadata | History of exports and restores | — |
| audit_events | Before/after record of corrections | polymorphic entity ref (no FK; the entity may be any table) |

**Evaluated and not created:** `notifications`. In-app notifications are *derived*: open review items, a failed import, a stale backup and collection errors. They are computed by a query instead of being stored, so they can't drift out of sync. [D]

## 5. Referential integrity rules

- `ON DELETE RESTRICT` everywhere financial history is involved. Accounts, categories, sources and transactions are archived or soft-deleted, never hard-deleted through the app.
- `ON DELETE CASCADE` only for clearly dependent rows: `user_sessions` → users and `match_candidates` → evidence.
- "Delete all my data" deletes the **vault file** plus its registry row and secure-store entries. It never runs row deletes.
- Cross-row rules the DB cannot express (refund total ≤ original, sum-zero transfers, account-kind combinations, archived targets) are enforced in use cases inside the same SQL transaction and covered by tests ([TESTING_STRATEGY.md](TESTING_STRATEGY.md)).

## 6. Transaction boundaries

Each use case that writes opens **one** `BEGIN IMMEDIATE … COMMIT` through `UnitOfWork.run(fn)`. Examples:
- CreateTransfer: insert the transaction, 2 entries, the optional fee transaction and its entry, and the audit event. Atomic.
- UpdateTransaction: write the audit before-image, delete the old entries, insert the new entries, update the row. Atomic.
- CommitImport: insert the transactions, entries and evidence links, update batch counts. Atomic per batch.
- Any thrown error → `ROLLBACK`. Nothing partial is ever visible.

## 7. Index strategy

| Query | Index |
|---|---|
| Transactions list grouped by date, newest first, paginated by keyset `(occurred_local_date, occurred_at, id)` | `ix_tx_date` |
| Period totals by type | `ix_tx_type_date` |
| Pending/failed/unknown filter | `ix_tx_status` (partial, small) |
| Category breakdown | `ix_tx_category` |
| Reference/UTR search and matching | `ix_tx_reference`, `ix_ev_ref` |
| Account balance and account transactions | `ix_le_account` (plus a join on the transactions PK) |
| Review Centre counts | `ix_ev_state`, `ix_mc_open`, `ix_tx_review` |

Text search (merchant, description, notes, category name, account name) uses `LIKE` with `lower()` in Phase 1, which is acceptable for tens of thousands of rows. *Shortcut: upgrade to FTS5 (`enableFTS` in the expo-sqlite plugin) if p95 search exceeds 150 ms on a mid-range device.*

Balances are computed with an aggregate query, not stored. If profiling shows a need, add a cached `account_balances` table maintained in the same unit of work. [X]

## 8. Migration strategy

- Forward-only, numbered migrations: `src/data/db/migrations/{registry,vault}/NNNN_name.ts`, each exporting `up(sql)`. They are applied in order inside a transaction, and each records a row in `schema_migrations` and sets `PRAGMA user_version`.
- **v1 ships through the migration system** (no "create if missing" shortcut).
- Before migrating a vault with a pending migration: check free space ≥ 2 × vault size, copy the vault file to `vault_<id>.premigrate.db`, migrate, run `PRAGMA foreign_key_check` and `PRAGMA integrity_check`, then delete the copy. On failure, restore the copy and show a blocking error screen. Data is never half-migrated.
- Table rebuilds (SQLite cannot alter CHECKs) follow the official 12-step procedure: create new → copy → drop → rename, with `foreign_keys` off for the rebuild only.
- Test: every migration is applied from every earlier version against fixture databases in CI ([TESTING_STRATEGY.md](TESTING_STRATEGY.md)).

## 9. Seed data (per new vault)

- `vault_meta` row.
- Categories (system rows are not deletable, only renamable):
  - Expense: Food & Dining, Groceries, Transport, Fuel, Shopping, Bills & Utilities, Rent, Health, Education, Entertainment, Travel, Personal Care, Gifts & Donations, **Bank charges** (system), **Uncategorised** (system).
  - Income: Salary, Business, Interest, Gifts received, Other income, **Uncategorised income** (system).
- `collection_health`: `manual` (enabled, not_applicable) and `csv_import` (enabled, not_applicable). `sms` and `notification` are seeded with `enabled = 0` and `permission_state = 'unavailable'` until a Phase 2 decision ([INTEGRATION_LIMITATIONS.md](INTEGRATION_LIMITATIONS.md)).
- **No sample accounts or transactions.** [R: never placeholder data as real]

## 10. Sample records (test fixtures only, never shipped)

```text
accounts:        A1 'SBI Savings' savings opening 2500000 (₹25,000) on 2026-11-01
                 A2 'Cash'        cash    opening   50000 (₹500)
                 A3 'HDFC Card'   credit_card opening -1200000 (₹12,000 outstanding)
transactions:    T1 expense  ₹450.00 'Swiggy' Food & Dining   completed  → LE(A3, -45000)
                 T2 cash_withdrawal ₹2,000 SBI → Cash          completed  → LE(A1,-200000) LE(A2,+200000)
                 T3 transfer ₹12,000 SBI → HDFC Card (bill)    completed  → LE(A1,-1200000) LE(A3,+1200000)
                 T4 refund   ₹150.00 of T1 to HDFC Card         completed  → LE(A3, +15000)
                 T5 expense  ₹999 'Amazon' pending                         → LE(A1, -99900)  (excluded from balance)
balances:        A1 = 2500000 - 200000 - 1200000 = 1100000 (₹11,000; ₹999 pending shown separately)
                 A2 = 50000 + 200000 = 250000
                 A3 = -1200000 - 45000 + 1200000 + 15000 = -30000 (₹300 outstanding)
period (Nov):    expenses gross 45000, refunds 15000, net 30000; income 0; transfers excluded
```

## 11. Database test plan

| Area | Tests |
|---|---|
| Constraints | Each CHECK rejects a bad row (float-looking text in a STRICT int, negative amount, bad enum, self-transfer via UNIQUE, a refund_of on a non-refund) |
| Foreign keys | Insert with a missing parent fails; RESTRICT blocks deleting an account that has entries |
| Isolation | Opening vault B with A's key fails; a `vault_meta.user_id` mismatch aborts the open; no API takes a user ID for vault data |
| Atomicity | Fault injection between entry inserts → rollback leaves zero rows |
| Ledger integrity | Property tests: random valid transaction sequences keep §7 invariants of FINANCIAL_RULES |
| Idempotency | Ingesting the same CSV twice → second run 0 new evidence, 0 new transactions |
| Migrations | Fresh install = migrated install (schema diff); premigrate copy restored on injected failure |
| Encryption (device) | Vault bytes do not start with `SQLite format 3`; `PRAGMA cipher_version` non-null; a wrong key → "file is not a database" |
| Backup/restore (device) | Export → wipe → restore → identical row counts and balances |
