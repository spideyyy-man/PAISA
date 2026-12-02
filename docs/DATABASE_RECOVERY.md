# Database & Recovery

- **Forward-Only Migrations:** `migrate()` (`src/data/db/migrate.ts`) executes each migration atomically inside a SQLite transaction, verifies `PRAGMA foreign_key_check` and `PRAGMA quick_check(1)`, and tracks `schema_migrations` + `PRAGMA user_version`.
- **Schema Versions:** v1 (`init`), v2 (`connectivity_and_unclassified`), v3 (`scalability_and_evidence_meta`).
- **Backup & Restore:** `vaultSnapshot.ts` (`dumpVault` / `loadVault`) now includes `bank_consents` before `accounts` so foreign keys are preserved. `authService.verifyBackup` validates decryption, GCM tag, SHA-256, and row counts without modifying the active database.
- **No Silent Deletion:** Damaged or key-mismatched databases fail closed without deleting existing vault files.
