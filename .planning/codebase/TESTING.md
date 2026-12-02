---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# Testing Strategy & Infrastructure

**Analysis Date:** 2026-12-02

## Test Frameworks

**JavaScript / TypeScript Runner:**
- Jest `~30.5.2` with `jest-expo` `~58.0.16` preset configured inline in `package.json` (`"jest"` block)
- React Native Reanimated custom resolver (`react-native-reanimated/jest/resolver`) and worklets mock (`test/setup.ts`)
- Component rendering: `@testing-library/react-native` `^14.1.0` (`test/renderUi.tsx`)
- Property-based testing: `fast-check` `^4.11.0`
- Real SQLite engine in Node: `better-sqlite3` `^12.11.1` (`test/sqliteNode.ts`)
- Default timeout: `120000` ms (`package.json`) to accommodate 10k+ transaction scale and property-based suites

**Native Kotlin Runner:**
- JUnit `4.13.2` in `modules/paisa-crypto/android/src/test/java/expo/modules/paisacrypto/PaisaCryptoTest.kt`
- Tests RFC 9106 Argon2id test vectors, parameter floor enforcement, AES-256-GCM wrap/unwrap round-trips, tamper rejection (`AEADBadTagException` -> `null`), and device KDF calibration

## Run Commands

```bash
npm test                     # Run full Jest suite (domain, use cases on real SQLite, security, UI)
npx jest --runInBand         # Serial execution for deterministic timing/scale checks
npm run typecheck            # tsc --noEmit (strict + noUncheckedIndexedAccess)
npm run lint                 # expo lint (includes clean-architecture boundary rules)
npx expo-doctor              # Verify Expo SDK 58 dependency and config health
```

For Kotlin crypto unit tests (requires generated `android/` project and JDK 17):
```bash
cd android && ./gradlew :paisa-crypto:testDebugUnitTest
```

## Test Harness Architecture (`test/`)

Paisa avoids mocking repositories or SQL queries. Instead, application and security tests run against **real SQLite `STRICT` schemas and migrations** via lightweight Node adapters:

- `test/sqliteNode.ts` (`nodeExecutor`, `fileDatabaseOpener`): Wraps `better-sqlite3` behind the exact `SqlExecutor` and `DatabaseOpener` interfaces used by `expo-sqlite` in production, enforcing foreign keys (`PRAGMA foreign_keys = ON`) and transactional rollbacks
- `test/platformNode.ts` (`scryptCrypto`, `memorySecureStore`, `fixedClock`, `nodeIds`): Provides deterministic clocks, UUIDs, an in-memory Keystore double, and a fast `node:crypto` `scryptSync` + `aes-256-gcm` `CryptoPort` (labeled `TEST ONLY`) so multi-user auth/backup tests run in milliseconds
- `test/vaultHarness.ts` (`openTestVault`): Creates an in-memory SQLite database, runs all `vaultMigrations` (`v1`–`v3`), seeds default categories (`seedVault`), and returns wired `VaultServices` (`accounts`, `transactions`, `ingestion`, `imports`, `reconciliation`, `review`, `summaries`, `catalog`, `reminders`, etc.)
- `test/renderUi.tsx` (`renderWithProviders`): Wraps components in `SafeAreaProvider` with fixed `390x844` viewport metrics and enables `reduceMotion: true` in `usePreferences` so animated numbers (`MoneyText`) settle immediately in assertions
- `test/setupAfterEnv.ts`: Resets Zustand stores (`useSession`, `usePreferences`) between tests

## Suite Organization

Co-located `__tests__/` directories mirror the four architectural layers:

- **Domain (`src/domain/__tests__/`):** Pure unit & `fast-check` property tests for `Paise` arithmetic/formatting, `LocalDate` boundaries, `buildLedger` invariants (transfers, credit card settlements, refunds, pending exclusion), `matchScore`, `statement` CSV parsing, `observationParsers`, and `receiptParser`
- **Application (`src/application/__tests__/`):**
  - `vault.test.ts` — Core account, transaction, transfer, refund, and dashboard summary flows against SQLite
  - `imports.test.ts` — CSV column mapping, preview, duplicate scoring, idempotent re-import, and rollback safety
  - `connectivityAndIngestion.test.ts` — Bank registry, notification/SMS ingestion, and evidence linking
  - `detectionAndReconciliation.test.ts` — Payment observation parsing, share receipt validation, and statement reconciliation workflows
  - `overnightHardening.test.ts` — Schema v1->v2->v3 migrations, `verifyBackup`, fault injection, and multi-queue Review Centre behavior
  - `performance.test.ts` — 10,000-transaction scale test verifying ledger correctness and query latency budgets
- **Security (`src/security/__tests__/authAndIsolation.test.ts`):** Sign-up/sign-in, lockout backoff, Remember Me resume, Keystore loss fail-closed guard, recovery code rotation, `resetForgottenUser` (`ERASE`), `.paisabackup` tamper detection, and strict multi-user vault isolation
- **UI & Design System (`src/design-system/__tests__/components.test.tsx`, `src/features/home/__tests__/HomeScreen.test.tsx`):** Component rendering, privacy masking, empty/ready dashboard states

## Coverage Gaps & Testing Boundaries

- **Native Android Module Integration (`modules/paisa-android/`):** `NotificationSpool.kt`, `PaisaNotificationListenerService.kt`, `ShareIntentStore.kt`, and `ReconcileReminderWorker.kt` currently have no JUnit/Robolectric unit tests (`modules/paisa-android/android/src/test/` is absent)
- **End-to-End Device Flows:** Maestro / Android emulator E2E journeys (`W8` in `docs/PHASE_2_ROADMAP.md`) and real SQLCipher + ML Kit OCR smoke tests require an Android emulator or physical device build

---

*Testing analysis: 2026-12-02*
*Update when test harnesses, suites, or device E2E pipelines change*
