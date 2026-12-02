# Paisa — Overnight Engineering Audit

Date: 2026-12-02

## 1. Existing Architecture Summary

Paisa is a local-first, SQLCipher-encrypted Expo/React Native Android personal finance application structured in four layers:
- **Domain (`src/domain/`):** Pure TypeScript business rules (`paise` integer money, `localDate`, `account`, `transaction`, `buildLedger`, `matchScore`, `periodMetrics`, `statement`, `connectivity/bankRegistry`, `connectivity/observationParsers`).
- **Application (`src/application/`):** Ports (`repositories.ts`, `connectivity.ts`, `platform.ts`), Zod schemas (`schemas.ts`), and use cases (`accounts`, `transactions`, `classification/ingestion`, `connectivity`, `imports`, `reconciliation`, `review`, `summaries`, `catalog`, `notifications`).
- **Data (`src/data/`):** Forward-only SQLite migrations (`vault.ts` v1–v2, `registry.ts` v1), `vaultSnapshot.ts` backup/restore engine, and SQL repositories (`vaultRepositories.ts`, `transactionRepository.ts`, `importRepositories.ts`, `registryRepositories.ts`).
- **Security & Native (`src/security/`, `modules/paisa-crypto/`):** Argon2id KDF + AES-256-GCM DEK wrapping in native Kotlin (`PaisaCrypto.kt`), Android Keystore-backed `SecureStore` for the registry key and remembered DEK, and `.paisabackup` encrypted archive format.
- **Presentation (`src/features/`, `src/design-system/`):** React Navigation (`AuthFlow`, `OnboardingFlow`, `AppFlow` with 4 bottom tabs), custom dark-mode design system, and `FlashList` transaction lists.

## 2. Critical Dependencies & External Constraints
- **SQLCipher (`expo-sqlite` with `useSQLCipher: true`):** Requires native Android build; tested in Node via `better-sqlite3` (`test/sqliteNode.ts`).
- **PaisaCrypto (`modules/paisa-crypto`):** Native Kotlin Argon2id + AES-GCM module.
- **RBI Account Aggregator (India):** Requires an RBI/SEBI/IRDAI/PFRDA-regulated entity (or regulated FIU partner), Sahamati certification, and a TSP/AA contract. Offline standalone builds use `UnavailableBankConnectivityProvider` honestly.
- **SMS / Notification Access:** `READ_SMS` and `RECEIVE_SMS` are intentionally blocked in `app.json` and `AndroidManifest.xml` per Google Play policy and owner decision (`docs/HANDOFF_FROM_GEMINI.md`).

## 3. Defects & Weaknesses Discovered in Audit

1. **Backup Snapshot Missing `bank_consents` (`src/data/db/vaultSnapshot.ts`) — CRITICAL:**
   - Migration v2 added `bank_consents` and `accounts.connection_consent_id REFERENCES bank_consents(id)`.
   - `SNAPSHOT_TABLES` in `vaultSnapshot.ts` did not include `bank_consents`. Restoring a backup containing connected accounts would fail `PRAGMA foreign_key_check` or lose consent metadata.
2. **Review Centre Missing Unclassified Transactions (`src/features/review/ReviewScreens.tsx`) — HIGH:**
   - `ReviewScreen` only queried `statuses: ['unknown']`. `unclassified_incoming` and `unclassified_outgoing` transactions with `status = 'completed'` and `needs_review = 1` were counted in `reviewCounts()` but not listed in the Review Centre queue.
3. **Signup Keyboard & Android Back Defect (`src/design-system/components/layout.tsx`, `src/features/auth/SignUpScreen.tsx`) — HIGH:**
   - `Screen` did not use `KeyboardAvoidingView` or coordinate Android `BackHandler` when the keyboard is visible, causing the keyboard to obscure `Confirm password` and `Create account`, and causing Back to navigate away instead of dismissing the keyboard first.
   - `SignUpScreen` lacked `returnKeyType` / `onSubmitEditing` focus chaining across fields.
4. **Performance Index Gap for 50k–100k Transactions (`src/data/db/migrations/vault.ts`) — MEDIUM:**
   - `matchPoolAllAccounts` queries `transactions` by `amount_paise` and `occurred_local_date` without a dedicated composite index `(amount_paise, occurred_local_date)`.
5. **Reconciliation & Ingestion Edge Cases — MEDIUM:**
   - `reconciliationUseCases` should also support `verifyBackup` (dry-run restore validation without overwriting active vault) and richer discrepancy explanations.
   - `UnmatchedReviewScreen` should allow confirming `accountId` even when `matchPoolAllAccounts` produced candidates, and `ReviewScreen` should expose unclassified, unmatched, duplicate, and reconciliation queues clearly.
6. **Evidence Retention & Auditability (`src/data/db/migrations/vault.ts`, `src/application/use-cases/ingestion.ts`) — MEDIUM:**
   - `transaction_evidence` should track `parser_version` and `retry_count` / `last_error_at` for retry-safe ingestion diagnostics.

## 4. Planned Corrections (Phases B–H)
- **Migration v3:** Add `ix_tx_amount_date` index for O(log N) matching at 100k+ transactions, and add `parser_version` & `retry_count` columns on `transaction_evidence`.
- **Backup/Restore:** Add `bank_consents` to `SNAPSHOT_TABLES` (before `accounts`) and add a non-destructive `verifyBackup` path.
- **Signup & Keyboard Resilience:** Fix `Screen` (`KeyboardAvoidingView` + Android `BackHandler` keyboard-first dismissal) and focus-chaining in `SignUpScreen`.
- **Review Centre:** Add dedicated **Unclassified transactions** queue in `ReviewScreen` with one-tap navigation to classify.
- **Testing & Verification:** Add property-based, fault-injection, v1->v2->v3 migration, multi-user isolation, backup/restore verification, and 10k+ transaction scale tests.
