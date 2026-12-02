// Generated from docs/DATABASE_SCHEMA.md §3. Keep both in sync; never edit an applied migration.
import type { Migration } from '../migrate';

export const vaultMigrations: Migration[] = [
  {
    version: 1,
    name: 'init',
    sql: `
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
`,
  },
  {
    version: 2,
    name: 'connectivity_and_unclassified',
    sql: `
-- ── Bank consents for authorized connectivity (RBI AA / TSP) ─
CREATE TABLE bank_consents (
  id                TEXT    PRIMARY KEY CHECK (length(id) = 36),
  provider          TEXT    NOT NULL,
  institution_id    TEXT    NOT NULL,
  institution_name  TEXT    NOT NULL,
  consent_handle    TEXT,
  consent_id        TEXT,
  status            TEXT    NOT NULL CHECK (status IN ('pending','active','paused','revoked','expired','failed','unavailable')),
  last_sync_at      INTEGER,
  last_error        TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
) STRICT;
CREATE INDEX ix_consents_status ON bank_consents(status);

-- ── Extend accounts with connection state & bank-reported balances ─
ALTER TABLE accounts ADD COLUMN connection_state TEXT NOT NULL DEFAULT 'manually_tracked' CHECK (connection_state IN ('connected','manually_tracked','connection_unavailable','requires_attention','disconnected'));
ALTER TABLE accounts ADD COLUMN connection_provider TEXT;
ALTER TABLE accounts ADD COLUMN connection_consent_id TEXT REFERENCES bank_consents(id) ON DELETE RESTRICT;
ALTER TABLE accounts ADD COLUMN connection_external_account_id TEXT;
ALTER TABLE accounts ADD COLUMN connection_last_sync_at INTEGER;
ALTER TABLE accounts ADD COLUMN connection_error TEXT;
ALTER TABLE accounts ADD COLUMN bank_balance_paise INTEGER;
ALTER TABLE accounts ADD COLUMN bank_balance_type TEXT CHECK (bank_balance_type IS NULL OR bank_balance_type IN ('available','ledger'));
ALTER TABLE accounts ADD COLUMN bank_balance_source TEXT;
ALTER TABLE accounts ADD COLUMN bank_balance_at INTEGER;
ALTER TABLE accounts ADD COLUMN available_credit_paise INTEGER;

-- ── Extend payment_sources and mappings with evidence learning ─
ALTER TABLE payment_sources ADD COLUMN last_used_at INTEGER;
ALTER TABLE payment_source_account_mappings ADD COLUMN confidence INTEGER NOT NULL DEFAULT 100 CHECK (confidence BETWEEN 0 AND 100);
ALTER TABLE payment_source_account_mappings ADD COLUMN learned_from_evidence INTEGER NOT NULL DEFAULT 0 CHECK (learned_from_evidence IN (0,1));
ALTER TABLE payment_source_account_mappings ADD COLUMN confirmed_by_user_at INTEGER;

-- ── Rebuild transactions to allow unclassified_incoming/outgoing & account_aggregator source ─
PRAGMA foreign_keys = OFF;

CREATE TABLE transactions_v2 (
  id                        TEXT    PRIMARY KEY CHECK (length(id) = 36),
  type                      TEXT    NOT NULL CHECK (type IN ('expense','income','transfer','refund','cash_withdrawal','cash_deposit','adjustment','unclassified_incoming','unclassified_outgoing')),
  status                    TEXT    NOT NULL CHECK (status IN ('pending','completed','failed','reversed','unknown')),
  amount_paise              INTEGER NOT NULL CHECK (amount_paise > 0),
  occurred_at               INTEGER NOT NULL,
  occurred_tz_offset_min    INTEGER NOT NULL CHECK (occurred_tz_offset_min BETWEEN -840 AND 840),
  occurred_local_date       TEXT    NOT NULL CHECK (occurred_local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  description               TEXT    NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 120),
  merchant_normalized       TEXT,
  category_id               TEXT    REFERENCES categories(id) ON DELETE RESTRICT,
  notes                     TEXT    CHECK (notes IS NULL OR length(notes) <= 500),
  reference                 TEXT    CHECK (reference IS NULL OR length(reference) BETWEEN 4 AND 64),
  refund_of_transaction_id  TEXT    REFERENCES transactions_v2(id) ON DELETE RESTRICT,
  parent_transaction_id     TEXT    REFERENCES transactions_v2(id) ON DELETE RESTRICT,
  adjustment_reason         TEXT    CHECK (adjustment_reason IN ('opening_balance_correction','reconciliation','manual')),
  source                    TEXT    NOT NULL CHECK (source IN ('manual','csv_import','sms','notification','account_aggregator','system')),
  import_batch_id           TEXT    REFERENCES import_batches(id) ON DELETE RESTRICT,
  needs_review              INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1)),
  deleted_at                INTEGER,
  deleted_reason            TEXT,
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL,
  CHECK ( (type IN ('expense','income') AND category_id IS NOT NULL)
       OR (type = 'refund' AND (refund_of_transaction_id IS NOT NULL OR category_id IS NOT NULL))
       OR (type IN ('transfer','cash_withdrawal','cash_deposit','adjustment','unclassified_incoming','unclassified_outgoing') AND category_id IS NULL) ),
  CHECK (type = 'refund' OR refund_of_transaction_id IS NULL),
  CHECK ((type = 'adjustment') = (adjustment_reason IS NOT NULL)),
  CHECK (refund_of_transaction_id IS NULL OR refund_of_transaction_id <> id),
  CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL))
) STRICT;

INSERT INTO transactions_v2 SELECT * FROM transactions;
DROP TABLE transactions;
ALTER TABLE transactions_v2 RENAME TO transactions;

CREATE INDEX ix_tx_date       ON transactions(occurred_local_date DESC, occurred_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_type_date  ON transactions(type, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_status     ON transactions(status) WHERE deleted_at IS NULL AND status <> 'completed';
CREATE INDEX ix_tx_category   ON transactions(category_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_reference  ON transactions(reference) WHERE reference IS NOT NULL;
CREATE INDEX ix_tx_refund_of  ON transactions(refund_of_transaction_id) WHERE refund_of_transaction_id IS NOT NULL;
CREATE INDEX ix_tx_parent     ON transactions(parent_transaction_id) WHERE parent_transaction_id IS NOT NULL;
CREATE INDEX ix_tx_review     ON transactions(needs_review) WHERE needs_review = 1;

-- ── Rebuild transaction_evidence for account_aggregator, payment_source_id, external_event_id, status, balance_type ─
CREATE TABLE transaction_evidence_v2 (
  id                     TEXT    PRIMARY KEY CHECK (length(id) = 36),
  source                 TEXT    NOT NULL CHECK (source IN ('csv_import','sms','notification','account_aggregator')),
  dedupe_key             TEXT    NOT NULL CHECK (length(dedupe_key) = 64),
  external_event_id      TEXT,
  payment_source_id      TEXT    REFERENCES payment_sources(id) ON DELETE RESTRICT,
  import_batch_id        TEXT    REFERENCES import_batches(id) ON DELETE RESTRICT,
  row_number             INTEGER,
  raw_text               TEXT    NOT NULL,
  sender                 TEXT,
  subscription_id        INTEGER,
  sim_slot_index         INTEGER,
  received_at            INTEGER NOT NULL,
  parsed_occurred_at     INTEGER,
  parsed_local_date      TEXT,
  parsed_amount_paise    INTEGER CHECK (parsed_amount_paise IS NULL OR parsed_amount_paise > 0),
  parsed_currency        TEXT    NOT NULL DEFAULT 'INR' CHECK (parsed_currency = 'INR'),
  parsed_direction       TEXT    CHECK (parsed_direction IN ('debit','credit')),
  parsed_status          TEXT    CHECK (parsed_status IS NULL OR parsed_status IN ('pending','completed','failed','reversed','unknown')),
  parsed_reference       TEXT,
  parsed_account_hint    TEXT,
  parsed_merchant        TEXT,
  parsed_balance_paise   INTEGER,
  parsed_balance_type    TEXT    CHECK (parsed_balance_type IS NULL OR parsed_balance_type IN ('available','ledger')),
  parse_confidence       INTEGER CHECK (parse_confidence BETWEEN 0 AND 100),
  parse_error            TEXT,
  resolved_account_id    TEXT    REFERENCES accounts(id) ON DELETE RESTRICT,
  state                  TEXT    NOT NULL CHECK (state IN ('new','needs_review','linked','created_transaction','ignored')),
  transaction_id         TEXT    REFERENCES transactions(id) ON DELETE RESTRICT,
  link_method            TEXT    CHECK (link_method IN ('auto_exact','user_confirmed','user_created')),
  resolved_at            INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  UNIQUE (source, dedupe_key),
  CHECK ((state IN ('linked','created_transaction')) = (transaction_id IS NOT NULL)),
  CHECK ((transaction_id IS NULL) = (link_method IS NULL))
) STRICT;

INSERT INTO transaction_evidence_v2 (
  id, source, dedupe_key, external_event_id, payment_source_id, import_batch_id, row_number, raw_text, sender, subscription_id,
  sim_slot_index, received_at, parsed_occurred_at, parsed_local_date, parsed_amount_paise, parsed_currency, parsed_direction,
  parsed_status, parsed_reference, parsed_account_hint, parsed_merchant, parsed_balance_paise, parsed_balance_type,
  parse_confidence, parse_error, resolved_account_id, state, transaction_id, link_method, resolved_at, created_at, updated_at
)
SELECT
  id, source, dedupe_key, NULL, NULL, import_batch_id, row_number, raw_text, sender, subscription_id,
  sim_slot_index, received_at, parsed_occurred_at, parsed_local_date, parsed_amount_paise, 'INR', parsed_direction,
  NULL, parsed_reference, parsed_account_hint, parsed_merchant, parsed_balance_paise, NULL,
  parse_confidence, parse_error, resolved_account_id, state, transaction_id, link_method, resolved_at, created_at, updated_at
FROM transaction_evidence;

DROP TABLE transaction_evidence;
ALTER TABLE transaction_evidence_v2 RENAME TO transaction_evidence;

CREATE INDEX ix_ev_state   ON transaction_evidence(state) WHERE state IN ('new','needs_review');
CREATE INDEX ix_ev_tx      ON transaction_evidence(transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX ix_ev_batch   ON transaction_evidence(import_batch_id, row_number);
CREATE INDEX ix_ev_ref     ON transaction_evidence(parsed_reference) WHERE parsed_reference IS NOT NULL;
CREATE UNIQUE INDEX ux_ev_ext_id ON transaction_evidence(source, external_event_id) WHERE external_event_id IS NOT NULL;

-- ── Rebuild collection_health to include account_aggregator ─
CREATE TABLE collection_health_v2 (
  source              TEXT    PRIMARY KEY CHECK (source IN ('manual','csv_import','sms','notification','account_aggregator')),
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

INSERT INTO collection_health_v2 SELECT * FROM collection_health;
DROP TABLE collection_health;
ALTER TABLE collection_health_v2 RENAME TO collection_health;

INSERT OR IGNORE INTO collection_health (source, enabled, permission_state, events_total, events_failed, updated_at)
SELECT 'account_aggregator', 0, 'unavailable', 0, 0, created_at FROM vault_meta WHERE id = 1;

PRAGMA foreign_keys = ON;

-- ── Extend reconciliation_records with balance_type & source ─
ALTER TABLE reconciliation_records ADD COLUMN balance_type TEXT NOT NULL DEFAULT 'statement' CHECK (balance_type IN ('available','ledger','statement'));
ALTER TABLE reconciliation_records ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','csv_import','account_aggregator','sms'));
`,
  },
  {
    version: 3,
    name: 'scalability_and_evidence_meta',
    sql: `
CREATE INDEX IF NOT EXISTS ix_tx_amount_date ON transactions(amount_paise, occurred_local_date) WHERE deleted_at IS NULL;
ALTER TABLE transaction_evidence ADD COLUMN parser_version TEXT NOT NULL DEFAULT '1';
ALTER TABLE transaction_evidence ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0);
`,
  },
  {
    version: 4,
    name: 'share_intent_source',
    sql: `
CREATE TABLE transactions_v4 (
  id                        TEXT    PRIMARY KEY CHECK (length(id) = 36),
  type                      TEXT    NOT NULL CHECK (type IN ('expense','income','transfer','refund','cash_withdrawal','cash_deposit','adjustment','unclassified_incoming','unclassified_outgoing')),
  status                    TEXT    NOT NULL CHECK (status IN ('pending','completed','failed','reversed','unknown')),
  amount_paise              INTEGER NOT NULL CHECK (amount_paise > 0),
  occurred_at               INTEGER NOT NULL,
  occurred_tz_offset_min    INTEGER NOT NULL CHECK (occurred_tz_offset_min BETWEEN -840 AND 840),
  occurred_local_date       TEXT    NOT NULL CHECK (occurred_local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  description               TEXT    NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 120),
  merchant_normalized       TEXT,
  category_id               TEXT    REFERENCES categories(id) ON DELETE RESTRICT,
  notes                     TEXT    CHECK (notes IS NULL OR length(notes) <= 500),
  reference                 TEXT    CHECK (reference IS NULL OR length(reference) BETWEEN 4 AND 64),
  refund_of_transaction_id  TEXT    REFERENCES transactions_v4(id) ON DELETE RESTRICT,
  parent_transaction_id     TEXT    REFERENCES transactions_v4(id) ON DELETE RESTRICT,
  adjustment_reason         TEXT    CHECK (adjustment_reason IN ('opening_balance_correction','reconciliation','manual')),
  source                    TEXT    NOT NULL CHECK (source IN ('manual','csv_import','sms','notification','account_aggregator','share_intent','system')),
  import_batch_id           TEXT    REFERENCES import_batches(id) ON DELETE RESTRICT,
  needs_review              INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1)),
  deleted_at                INTEGER,
  deleted_reason            TEXT,
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL,
  CHECK ( (type IN ('expense','income') AND category_id IS NOT NULL)
       OR (type = 'refund' AND (refund_of_transaction_id IS NOT NULL OR category_id IS NOT NULL))
       OR (type IN ('transfer','cash_withdrawal','cash_deposit','adjustment','unclassified_incoming','unclassified_outgoing') AND category_id IS NULL) ),
  CHECK (type = 'refund' OR refund_of_transaction_id IS NULL),
  CHECK ((type = 'adjustment') = (adjustment_reason IS NOT NULL)),
  CHECK (refund_of_transaction_id IS NULL OR refund_of_transaction_id <> id),
  CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL))
) STRICT;

INSERT INTO transactions_v4 SELECT * FROM transactions;
DROP TABLE transactions;
ALTER TABLE transactions_v4 RENAME TO transactions;

CREATE INDEX ix_tx_date        ON transactions(occurred_local_date DESC, occurred_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_type_date   ON transactions(type, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_status      ON transactions(status) WHERE deleted_at IS NULL AND status <> 'completed';
CREATE INDEX ix_tx_category    ON transactions(category_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX ix_tx_reference   ON transactions(reference) WHERE reference IS NOT NULL;
CREATE INDEX ix_tx_refund_of   ON transactions(refund_of_transaction_id) WHERE refund_of_transaction_id IS NOT NULL;
CREATE INDEX ix_tx_parent      ON transactions(parent_transaction_id) WHERE parent_transaction_id IS NOT NULL;
CREATE INDEX ix_tx_review      ON transactions(needs_review) WHERE needs_review = 1;
CREATE INDEX ix_tx_amount_date ON transactions(amount_paise, occurred_local_date) WHERE deleted_at IS NULL;

CREATE TABLE transaction_evidence_v4 (
  id                     TEXT    PRIMARY KEY CHECK (length(id) = 36),
  source                 TEXT    NOT NULL CHECK (source IN ('csv_import','sms','notification','account_aggregator','share_intent')),
  dedupe_key             TEXT    NOT NULL CHECK (length(dedupe_key) = 64),
  external_event_id      TEXT,
  payment_source_id      TEXT    REFERENCES payment_sources(id) ON DELETE RESTRICT,
  import_batch_id        TEXT    REFERENCES import_batches(id) ON DELETE RESTRICT,
  row_number             INTEGER,
  raw_text               TEXT    NOT NULL,
  sender                 TEXT,
  subscription_id        INTEGER,
  sim_slot_index         INTEGER,
  received_at            INTEGER NOT NULL,
  parsed_occurred_at     INTEGER,
  parsed_local_date      TEXT,
  parsed_amount_paise    INTEGER CHECK (parsed_amount_paise IS NULL OR parsed_amount_paise > 0),
  parsed_currency        TEXT    NOT NULL DEFAULT 'INR' CHECK (parsed_currency = 'INR'),
  parsed_direction       TEXT    CHECK (parsed_direction IN ('debit','credit')),
  parsed_status          TEXT    CHECK (parsed_status IS NULL OR parsed_status IN ('pending','completed','failed','reversed','unknown')),
  parsed_reference       TEXT,
  parsed_account_hint    TEXT,
  parsed_merchant        TEXT,
  parsed_balance_paise   INTEGER,
  parsed_balance_type    TEXT    CHECK (parsed_balance_type IS NULL OR parsed_balance_type IN ('available','ledger')),
  parse_confidence       INTEGER CHECK (parse_confidence BETWEEN 0 AND 100),
  parse_error            TEXT,
  resolved_account_id    TEXT    REFERENCES accounts(id) ON DELETE RESTRICT,
  state                  TEXT    NOT NULL CHECK (state IN ('new','needs_review','linked','created_transaction','ignored')),
  transaction_id         TEXT    REFERENCES transactions(id) ON DELETE RESTRICT,
  link_method            TEXT    CHECK (link_method IN ('auto_exact','user_confirmed','user_created')),
  resolved_at            INTEGER,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL,
  parser_version         TEXT    NOT NULL DEFAULT '1',
  retry_count            INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  UNIQUE (source, dedupe_key),
  CHECK ((state IN ('linked','created_transaction')) = (transaction_id IS NOT NULL)),
  CHECK ((transaction_id IS NULL) = (link_method IS NULL))
) STRICT;

INSERT INTO transaction_evidence_v4 SELECT * FROM transaction_evidence;
DROP TABLE transaction_evidence;
ALTER TABLE transaction_evidence_v4 RENAME TO transaction_evidence;

CREATE INDEX ix_ev_state   ON transaction_evidence(state) WHERE state IN ('new','needs_review');
CREATE INDEX ix_ev_tx      ON transaction_evidence(transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX ix_ev_batch   ON transaction_evidence(import_batch_id, row_number);
CREATE INDEX ix_ev_ref     ON transaction_evidence(parsed_reference) WHERE parsed_reference IS NOT NULL;
CREATE UNIQUE INDEX ux_ev_ext_id ON transaction_evidence(source, external_event_id) WHERE external_event_id IS NOT NULL;
`,
  },
];
