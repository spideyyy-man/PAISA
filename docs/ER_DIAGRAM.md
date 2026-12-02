# ER Diagram

Status: **Proposed** · Source of truth: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md). Columns are abbreviated to keys and the important fields.

## Registry DB (one per device)

```mermaid
erDiagram
  users ||--o{ user_sessions : "has"
  users {
    TEXT id PK
    TEXT phone_e164 UK
    TEXT display_name
    BLOB dek_wrapped_by_password
    BLOB dek_wrapped_by_recovery
    TEXT vault_file UK
    INTEGER failed_attempts
  }
  user_sessions {
    TEXT id PK
    TEXT user_id FK
    INTEGER remember_me
    TEXT secure_store_key
    INTEGER expires_at
  }
  device_settings {
    TEXT key PK
    TEXT value
  }
```

`users.vault_file` names the user's encrypted vault file (the link to the diagram below is a file, not an FK).

## Vault DB (one per user)

```mermaid
erDiagram
  accounts ||--o{ ledger_entries : "posted to"
  accounts ||--o{ account_aliases : "identified by"
  accounts ||--o| account_subscriptions : "SIM mapping"
  accounts ||--o{ payment_source_account_mappings : "funded by"
  payment_sources ||--o{ payment_source_account_mappings : "maps"
  accounts ||--o{ import_batches : "statement for"
  accounts ||--o{ reconciliation_records : "reconciled"
  categories ||--o{ transactions : "classifies"
  transactions ||--|{ ledger_entries : "posts"
  transactions ||--o{ transactions : "refund_of / parent (fee)"
  transactions ||--o{ transaction_evidence : "evidenced by"
  transactions ||--o{ match_candidates : "candidate"
  transaction_evidence ||--o{ match_candidates : "possible match"
  import_batches ||--o{ transaction_evidence : "rows"
  import_batches ||--o{ transactions : "created"
  accounts ||--o{ transaction_evidence : "resolved to"
  transactions ||--o| reconciliation_records : "adjustment"

  accounts {
    TEXT id PK
    TEXT kind "savings|current|wallet|cash|credit_card"
    TEXT nature "generated asset|liability"
    INTEGER opening_balance_paise
    TEXT opening_balance_date
    INTEGER archived_at
  }
  transactions {
    TEXT id PK
    TEXT type
    TEXT status
    INTEGER amount_paise
    TEXT occurred_local_date
    TEXT category_id FK
    TEXT refund_of_transaction_id FK
    TEXT parent_transaction_id FK
    TEXT import_batch_id FK
    INTEGER deleted_at
  }
  ledger_entries {
    TEXT id PK
    TEXT transaction_id FK
    TEXT account_id FK
    INTEGER amount_paise "signed"
  }
  transaction_evidence {
    TEXT id PK
    TEXT source
    TEXT dedupe_key "UK with source"
    TEXT state
    TEXT transaction_id FK
    TEXT resolved_account_id FK
    TEXT import_batch_id FK
  }
  match_candidates {
    TEXT id PK
    TEXT evidence_id FK
    TEXT transaction_id FK
    INTEGER score
    TEXT status
  }
  categories {
    TEXT id PK
    TEXT kind
    TEXT name
  }
  payment_sources {
    TEXT id PK
    TEXT kind
    TEXT name
  }
  payment_source_account_mappings {
    TEXT id PK
    TEXT payment_source_id FK
    TEXT account_id FK
    INTEGER is_default
  }
  account_aliases {
    TEXT id PK
    TEXT account_id FK
    TEXT alias_type
    TEXT value_normalized
  }
  account_subscriptions {
    TEXT id PK
    TEXT account_id FK
    INTEGER subscription_id
    INTEGER sim_slot_index
  }
  import_batches {
    TEXT id PK
    TEXT account_id FK
    TEXT file_sha256
    TEXT status
  }
  reconciliation_records {
    TEXT id PK
    TEXT account_id FK
    INTEGER statement_balance_paise
    INTEGER difference_paise
    TEXT adjustment_transaction_id FK
  }
```

Stand-alone vault tables (no FKs): `vault_meta`, `collection_health`, `app_settings`, `backup_metadata`, `audit_events` (polymorphic `entity_type` + `entity_id`), `schema_migrations`.
