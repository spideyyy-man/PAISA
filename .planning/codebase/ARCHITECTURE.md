---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# Architecture

**Analysis Date:** 2026-12-02

## Pattern Overview

**Overall:** Strictly Layered Local-First Mobile Architecture (Ports & Adapters / Clean Architecture) with Physical Multi-User Vault Isolation

**Key Characteristics:**
- **Four enforced dependency layers** (`domain` -> `application` -> `data` / `security` / `platform` -> `features` / `app`), mechanically guarded by `eslint.config.js`
- **Dual-database isolation:** One device-wide encrypted `registry.db` (users, wrapped keys, sessions) and one physically separate SQLCipher database `vault_<userId>.db` per local user (`src/security/authService.ts`)
- **Integer-paise financial ledger:** All monetary amounts are branded integer `Paise` (`src/domain/money/paise.ts`); account balances are derived deterministically from opening balances and ledger rules (`src/domain/ledger/buildLedger.ts`), never mutated via ad-hoc counters
- **Epoch-fenced session lifecycle:** Monotonic `sessionEpoch` in `src/app/sessionController.ts` prevents stale async operations from leaking state across lock, sign-out, or user switches

## Layers

**Domain Layer (`src/domain/`):**
- Purpose: Pure, deterministic financial and parsing rules with zero framework or I/O dependencies
- Contains: Branded `Paise` math (`src/domain/money/paise.ts`), `LocalDate` utilities (`src/domain/dates/localDate.ts`), ledger calculation (`src/domain/ledger/buildLedger.ts`), duplicate/evidence matching (`src/domain/matching/matchScore.ts`), period analytics (`src/domain/metrics/periodMetrics.ts`), credential rules (`src/domain/auth/credentials.ts`), and notification/SMS/receipt parsers (`src/domain/connectivity/`)
- Depends on: Pure TypeScript only (`eslint.config.js` forbids `react`, `react-native`, `expo*`, `data`, `application`, `features`)
- Used by: Application, Data, Security, and Features (for pure formatting/parsing helpers)

**Application Layer (`src/application/`):**
- Purpose: Use-case orchestration, Zod input validation, unit-of-work transaction boundaries, and port interfaces
- Contains: Port contracts (`src/application/ports/repositories.ts`, `platform.ts`, `connectivity.ts`), Zod schemas (`src/application/schemas.ts`), and cohesive use-case factories (`src/application/use-cases/accounts.ts`, `transactions.ts`, `ingestion.ts`, `imports.ts`, `reconciliation.ts`, `review.ts`, `summaries.ts`, `catalog.ts`, `connectivity.ts`, `notifications.ts`, `reminders.ts`)
- Depends on: `src/domain/`, `src/shared/`, `zod`, and `modules/paisa-android` (in `reminders.ts`)
- Used by: Composition root (`src/app/composition.ts`), `sessionController.ts`, and UI screens via `useServices()`

**Data, Security & Platform Adapters (`src/data/`, `src/security/`, `src/platform/`, `modules/`):**
- Purpose: Implement application ports over SQLCipher/SQLite, Android Keystore, SAF files, and Kotlin native modules
- Contains: SQL migrations (`src/data/db/migrations/`), SQL repositories and `vaultUnitOfWork` (`src/data/repositories/`), snapshot serializer (`src/data/db/vaultSnapshot.ts`), `createAuthService` & `.paisabackup` codec (`src/security/`), Expo adapters (`src/platform/`), and Kotlin bridges (`modules/paisa-crypto/`, `modules/paisa-android/`)
- Depends on: `src/application/ports/`, `src/domain/`, `src/shared/`, and Expo/React Native SDKs
- Used by: `App.tsx`, `src/app/sessionController.ts`, `src/app/composition.ts`, and test harnesses (`test/`)

**Presentation & App Shell (`src/design-system/`, `src/features/`, `src/app/`):**
- Purpose: Dark-mode UI primitives, screen flows, navigation stacks, and reactive query/session hooks
- Contains: Design tokens & components (`src/design-system/`), screen modules (`src/features/`), React Navigation stacks (`src/app/navigation/RootNavigator.tsx`), Zustand stores (`src/app/state/`), and event-driven query invalidation (`src/app/useQuery.ts`)
- Depends on: `src/application/` use cases (via `useServices()`), `src/domain/` value formatters, and `src/design-system/` (`eslint.config.js` forbids direct `src/data/` or `expo-sqlite` imports)

## Data Flow

**Boot & Vault Unlock Flow:**
1. `index.ts` registers `App.tsx`, which wires production adapters (`expoDatabaseOpener`, `nativeCrypto`, `expoSecureStore`, `deviceClock`, `expoIds`, `expoFiles`, `expoScreenSecurity`) into `boot()` (`src/app/sessionController.ts`)
2. `createAuthService()` (`src/security/authService.ts`) retrieves/creates `paisa.registry.key` from Android Keystore, opens `registry.db`, and runs `registryMigrations`
3. `auth.resume()` checks `last_user_id` + active Remember Me session + Keystore `paisa.dek.<userId>`; if valid, `openVault()` opens `vault_<userId>.db`, runs `vaultMigrations`, and verifies `assertVaultOwner()`
4. `enterVault()` constructs `VaultServices` via `servicesForVault()` (`src/app/composition.ts`), hydrates `usePreferences`, applies `FLAG_SECURE`, and transitions `useSession` to `'onboarding'` or `'signedIn'`

**Mutation & Reactive UI Refresh Flow:**
1. A screen calls a use case (e.g., `services.transactions.create(input)`) via `useSubmit` (`src/app/useSubmit.ts`)
2. Use case validates input with Zod (`src/application/validate.ts`), executes domain invariants, writes atomically inside `ctx.uow.run(...)` (`src/data/repositories/vaultRepositories.ts`), and emits topic change events (`ctx.events.emit('transactions', 'accounts')`)
3. Screens subscribed via `useQuery(fetcher, ['transactions', ...])` (`src/app/useQuery.ts`) automatically re-query the updated read model

**Observation Ingestion Flow (CSV / Notification / Share Receipt):**
1. Raw observation enters via `ImportStatementScreen`, `HomeScreen` (`drainNativeNotifications`), or `ShareReceiptScreen`
2. Deterministic parser (`observationParsers.ts`, `receiptParser.ts`, or `statement.ts`) extracts amount, direction, reference/UTR, account last-4, and confidence
3. `ingestionUseCases.ingestObservation` (`src/application/use-cases/ingestion.ts`) deduplicates by `(source, external_event_id)`, stores `transaction_evidence`, scores existing transactions (`matchScore.ts`), and either auto-links high-confidence matches, flags duplicates, creates an unclassified transaction, or queues unmatched evidence for `ReviewScreen`

## Key Abstractions

**`Result<T, AppError>` (`src/shared/result.ts`, `src/domain/errors.ts`):**
- Purpose: Explicit, typed failure handling for domain/validation/auth/conflict errors without throwing exceptions across use-case boundaries

**`VaultHandle` & `VaultServices` (`src/security/authService.ts`, `src/app/composition.ts`):**
- Purpose: Capability-based access control — financial repositories and use cases can only be instantiated by holding an unlocked `VaultHandle`

**`SqlExecutor` & `UnitOfWork` (`src/data/db/executor.ts`, `src/application/ports/repositories.ts`):**
- Purpose: Uniform async SQL contract (`run`, `get`, `all`, `exec`, `inTransaction`) shared identically by `expo-sqlite` (SQLCipher on Android) and `better-sqlite3` (in Jest tests)

**`EventBus` (`src/shared/events.ts`):**
- Purpose: Scoped per-vault pub/sub (`'accounts' | 'transactions' | 'categories' | 'imports' | 'review' | 'settings' | 'collection'`) driving `useQuery` cache invalidation and cleared on vault close

## Entry Points

**Application Root:**
- Location: `index.ts` -> `App.tsx`
- Triggers: Android app launch
- Responsibilities: Adapter composition root, `boot()`, `watchAppState()` auto-lock listener, `SafeAreaProvider`, `GestureHandlerRootView`, `RootNavigator`

**Navigation Switcher:**
- Location: `src/app/navigation/RootNavigator.tsx`
- Triggers: `useSession((s) => s.status)` state transitions (`booting` | `fatal` | `signedOut` | `locked` | `onboarding` | `signedIn`)
- Responsibilities: Strictly separates `AuthStack` (Welcome, SignIn, SignUp, UserSwitcher, PasswordRecovery, Restore) from `OnboardingStack` and authenticated `AppStack` + 4-tab `MainTabs` (`Home`, `Transactions`, `Analytics`, `Settings`)

**Android Background Entry Points:**
- Location: `modules/paisa-android/android/src/main/AndroidManifest.xml`
- Triggers: OS notification posted (`PaisaNotificationListenerService`), WorkManager timer (`ReconcileReminderWorker`), device reboot/time change (`ReconcileBootReceiver`)

## Error Handling

**Strategy:** Expected domain, validation, lock-out, and conflict failures return `Result<T, AppError>`; unexpected SQLite/I/O failures reject promises and surface via `ErrorState` or `Banner` in UI (`src/app/useQuery.ts`, `src/app/useSubmit.ts`).

**Patterns:**
- Field-level form validation errors use `{ code: 'validation', fieldErrors: Record<string, string> }`
- Auth failures equalize timing via dummy Argon2id runs for unknown phone numbers and enforce exponential lockout (`lockoutMs` in `src/domain/auth/credentials.ts`)
- Destructive operations (`restoreReplace`, `resetForgottenUser`) build and verify new vault files before swapping registry pointers or deleting old files

## Cross-Cutting Concerns

**Validation:** Zod v4 schemas in `src/application/schemas.ts` + branded types (`Paise`, `LocalDate`, `PhoneE164`)

**Security & Privacy:** Zero plaintext keys at rest, `wipe()` zeroization on `Uint8Array` key buffers (`src/shared/bytes.ts`), privacy mode masking (`MoneyText`), and optional `FLAG_SECURE`

**Accessibility & Motion:** `usePreferences` supports `reduceMotion` (`src/design-system/motion.ts`), 48dp touch targets, and semantic `accessibilityLabel` / `accessibilityRole` props

---

*Architecture analysis: 2026-12-02*
*Update when major patterns change*
