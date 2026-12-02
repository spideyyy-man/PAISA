---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# Codebase Structure

**Analysis Date:** 2026-12-02

## Directory Layout

```text
Budget_App/
├── App.tsx                        # Composition root wiring real Expo/Kotlin adapters
├── index.ts                       # Expo registerRootComponent entry point
├── app.json                       # Expo SDK 58 Android config, SQLCipher, blocked permissions, plugins
├── package.json                   # Scripts, dependencies, and Jest configuration
├── tsconfig.json                  # Strict TypeScript compiler configuration
├── eslint.config.js               # Flat ESLint config with clean-architecture import rules
├── AGENTS.md / CLAUDE.md          # Repo-specific agent rules (Expo version verification, commands)
├── plugins/
│   └── withShortCmakePaths.js     # Expo config plugin capping Windows CMake object path length
├── modules/
│   ├── paisa-crypto/              # Custom Kotlin Expo module: Argon2id KDF + AES-256-GCM wrap/unwrap
│   └── paisa-android/             # Custom Kotlin Expo module: NotificationListener, Share OCR, WorkManager
├── src/
│   ├── domain/                    # Pure TypeScript business & financial rules (zero external deps)
│   ├── application/               # Use cases, Zod schemas, and port contracts
│   ├── data/                      # SQLite executor, migrations, snapshot engine, SQL repositories
│   ├── security/                  # Multi-user auth service and .paisabackup encrypted file format
│   ├── platform/                  # Expo SQLite, SecureStore, FileSystem/SAF, and ScreenCapture adapters
│   ├── shared/                    # Result<T, E>, EventBus, byte wiping, SHA-256 helpers
│   ├── design-system/             # Tokens, icons, motion, charts, and reusable dark-mode UI components
│   ├── features/                  # Feature-grouped screens (auth, onboarding, home, transactions, etc.)
│   └── app/                       # Navigation stacks, Zustand stores, session controller, query hooks
├── test/                          # Node SQLite executor, scrypt test crypto, vault harness, UI render helper
└── docs/                          # Comprehensive architecture, schema, security, and product specs (31 files)
```

## Directory Purposes

**`src/domain/`:**
- Purpose: Framework-independent financial invariants, value objects, and deterministic text parsers
- Key subdirectories:
  - `money/paise.ts` — Integer `Paise` arithmetic, formatting (`₹1,23,456.78`), parsing, and basis points
  - `dates/localDate.ts` — `YYYY-MM-DD` `LocalDate`, month ranges, timezone-safe epoch conversions
  - `accounts/account.ts` — Account types (`savings`, `current`, `wallet`, `cash`, `credit_card`) and balance rules
  - `transactions/transaction.ts` — Transaction kinds, statuses (`completed`, `pending`, `failed`, `reversed`, `unknown`), reference normalization
  - `ledger/buildLedger.ts` — Deterministic running balance, assets/liabilities, and transfer-pair computation
  - `matching/matchScore.ts` — Confidence scoring between observations/CSV rows and existing transactions
  - `metrics/periodMetrics.ts` — Income, net-of-refund expenses, category breakdowns, and period deltas
  - `import/statement.ts` — CSV column auto-detection, row normalization, and hash fingerprinting
  - `connectivity/` — `bankRegistry.ts`, `observationParsers.ts` (notifications/SMS), `receiptParser.ts` (OCR/shared text)
  - `auth/credentials.ts` — E.164 phone normalization, password strength rules, Crockford Base32 recovery codes, lockout schedule

**`src/application/`:**
- Purpose: Application boundary orchestrating domain logic against persistence ports
- Key files:
  - `ports/repositories.ts`, `ports/platform.ts`, `ports/connectivity.ts` — Interfaces implemented by `src/data/` and `src/platform/`
  - `schemas.ts` & `validate.ts` — Zod validation schemas converting invalid payloads into `AppError`
  - `use-cases/` — `accounts.ts`, `transactions.ts`, `ingestion.ts`, `imports.ts`, `reconciliation.ts`, `review.ts`, `summaries.ts`, `catalog.ts`, `connectivity.ts`, `notifications.ts`, `reminders.ts`, `context.ts`
  - `__tests__/` — Integration, scale (`performance.test.ts`), hardening (`overnightHardening.test.ts`), and reconciliation test suites

**`src/data/`:**
- Purpose: SQLite persistence, forward-only schema migrations, and full-vault serialization
- Key files:
  - `db/executor.ts` & `db/migrate.ts` — Async SQL runner and transactional migration engine
  - `db/migrations/registry.ts` (v1) & `db/migrations/vault.ts` (v1–v3) — `STRICT` SQLite DDL
  - `db/seedVault.ts` — Default INR expense/income categories and `assertVaultOwner` check
  - `db/vaultSnapshot.ts` — Ordered table dump/restore for `.paisabackup`
  - `repositories/` — `registryRepositories.ts`, `vaultRepositories.ts`, `transactionRepository.ts`, `importRepositories.ts`

**`src/security/`:**
- Purpose: Cryptographic key hierarchy, local user lifecycle, and backup sealing
- Key files: `authService.ts`, `backupFormat.ts`, `__tests__/authAndIsolation.test.ts`

**`src/design-system/`:**
- Purpose: Cohesive dark-theme component library (`#131313` canvas, lime `#D4F657` accent, Urbanist typography)
- Key files: `tokens.ts`, `icons.tsx` (only file allowed to import `lucide-react-native`), `motion.ts`, `components/` (`Button.tsx`, `charts.tsx`, `DateField.tsx`, `feedback.tsx`, `inputs.tsx`, `layout.tsx`, `money.tsx`, `overlays.tsx`, `rows.tsx`, `selection.tsx`)

**`src/features/`:**
- Purpose: Screen components organized by product capability
- Subdirectories: `auth/`, `onboarding/`, `home/`, `accounts/`, `transactions/`, `analytics/`, `imports/`, `review/`, `collection/`, `notifications/`, `settings/`

**`src/app/`:**
- Purpose: Runtime glue between `App.tsx`, Zustand session state, and React Navigation
- Key files: `composition.ts`, `sessionController.ts`, `useQuery.ts`, `useSubmit.ts`, `navigation/RootNavigator.tsx`, `navigation/routes.ts`, `navigation/TabBar.tsx`, `state/session.ts`, `state/preferences.ts`

**`modules/`:**
- `modules/paisa-crypto/` — Kotlin `PaisaCrypto.kt` + `PaisaCryptoModule.kt` + JUnit `PaisaCryptoTest.kt`
- `modules/paisa-android/` — Kotlin `PaisaAndroidModule.kt`, `PaisaNotificationListenerService.kt`, `NotificationSpool.kt`, `ShareIntentStore.kt`, `ReconcileReminderWorker.kt`

## Key File Locations

**Entry Points:**
- `index.ts` — Expo root registration
- `App.tsx` — Adapter composition root
- `src/app/navigation/RootNavigator.tsx` — Navigation tree (`AuthFlow` / `OnboardingFlow` / `AppFlow`)

**Configuration:**
- `app.json` — Android package, permissions, SQLCipher & build-properties plugins
- `eslint.config.js` — Layer boundary rules
- `package.json` — Dependencies, npm scripts, and inline Jest configuration

**Core Logic:**
- `src/security/authService.ts` — Multi-user vault encryption, unlock, recovery, and backup/restore
- `src/domain/ledger/buildLedger.ts` — Authoritative account balance & net position calculator
- `src/application/use-cases/ingestion.ts` — Unified observation ingestion & evidence matching pipeline

**Testing Infrastructure:**
- `test/vaultHarness.ts` — Spins up migrated, seeded in-memory SQLite vaults with `VaultServices`
- `test/sqliteNode.ts` — `better-sqlite3` adapter implementing `SqlExecutor`
- `test/platformNode.ts` — Deterministic `fixedClock`, `nodeIds`, in-memory `SecureStorePort`, and `scrypt` `CryptoPort`

## Naming Conventions

**Files:**
- React components & screens: `PascalCase.tsx` (`HomeScreen.tsx`, `ShareReceiptScreen.tsx`, `DateField.tsx`), with grouped secondary screens allowed (`AuthScreens.tsx`, `PreferencesAboutScreens.tsx`)
- Domain, use-case, repository, and utility modules: `camelCase.ts` (`buildLedger.ts`, `observationParsers.ts`, `vaultRepositories.ts`)
- Tests: Co-located under `__tests__/*.test.ts` or `__tests__/*.test.tsx` inside each layer (`src/domain/__tests__/`, `src/application/__tests__/`, `src/security/__tests__/`, `src/features/home/__tests__/`)
- Documentation: `SCREAMING_SNAKE_CASE.md` in `docs/` (`DATABASE_SCHEMA.md`, `SECURITY_MODEL.md`)

**Database Identifiers:**
- SQLite tables and columns use `snake_case` (`amount_paise`, `occurred_local_date`, `transaction_evidence`); repository mappers translate to `camelCase` DTOs at the `src/data/repositories/` boundary

## Where to Add New Code

**New Financial Rule or Parser:**
- Pure logic in `src/domain/<subdomain>/`, unit/property tests in `src/domain/__tests__/`

**New Use Case or Mutation:**
- Port method in `src/application/ports/repositories.ts`, Zod schema in `src/application/schemas.ts`, SQL implementation in `src/data/repositories/`, use-case method in `src/application/use-cases/`, wired in `src/app/composition.ts`

**Database Schema Change:**
- Append a new forward-only migration version (`version: N`) to `src/data/db/migrations/vault.ts` (or `registry.ts`), update `src/data/db/vaultSnapshot.ts` (`SNAPSHOT_TABLES`) if adding a vault table, and sync `docs/DATABASE_SCHEMA.md` (never edit an already-applied migration)

**New Screen:**
- Create screen in `src/features/<feature>/<Name>Screen.tsx`, add route params to `src/app/navigation/routes.ts`, and register in `src/app/navigation/RootNavigator.tsx` (note: this app uses `@react-navigation/*` centered in `src/app/navigation/`, not file-based Expo Router)

**Special Directories:**
- `android/` and `ios/`: Gitignored (`/android`, `/ios` in `.gitignore`); generated via Expo Continuous Native Generation (`npx expo prebuild` / `npm run android`). Native behavior must be edited in `app.json`, `plugins/`, or `modules/` — never hand-edit generated `android/` files.

---

*Structure analysis: 2026-12-02*
*Update when directory layout or module boundaries change*
