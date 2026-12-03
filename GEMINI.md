<!-- GSD:project-start source:PROJECT.md -->

## Project

**Paisa**

Paisa is a 100% offline, local-first Android personal finance tracker and financial control centre built for 2–3 independent users sharing a single phone. Each local user gets a physically separate SQLCipher-encrypted vault (`vault_<userId>.db`), integer-paise INR accounting, deterministic ledger balances, CSV statement import, evidence matching, statement reconciliation, and encrypted `.paisabackup` archives without any cloud backend.

**Core Value:** Financial correctness and cryptographic per-user data isolation at rest — balances must never be invented or misattributed, and one local user must never see or ingest another user's financial data.

### Constraints

- **Tech Stack**: Expo SDK 58 (`~58.1.0`), React Native `0.88.1`, TypeScript `~6.0.3` (`strict: true`, `noUncheckedIndexedAccess: true`), `@react-navigation/*` v7, SQLCipher via `expo-sqlite`, Kotlin Expo Modules — preserve clean architecture boundaries enforced by `eslint.config.js`
- **Financial Precision**: All money values must use branded integer `Paise` (`src/domain/money/paise.ts`); floating-point currency math is forbidden
- **Database Safety**: Forward-only migrations in `src/data/db/migrations/vault.ts` and `registry.ts`; never edit applied migrations (`v1`–`v3`)
- **Native Generation**: `android/` is gitignored and generated via CNG; all native changes must live in `modules/paisa-android/`, `modules/paisa-crypto/`, `plugins/`, or `app.json`
- **Security**: Zero plaintext secrets, keys, or spooled financial text on disk; zero runtime network permissions required for core finance tracking

<!-- GSD:project-end -->

<!-- GSD:stack-start source:codebase/STACK.md -->

## Technology Stack

## Languages

- TypeScript `~6.0.3` (`strict: true`, `noUncheckedIndexedAccess: true`, `noFallthroughCasesInSwitch: true` in `tsconfig.json`) — All domain, application, data, security, platform, design-system, and UI feature code (`src/`, `test/`, `App.tsx`, `index.ts`)
- Kotlin (Android JVM / Expo Modules API) — Custom native crypto and Android OS integration modules (`modules/paisa-crypto/`, `modules/paisa-android/`)
- JavaScript (CommonJS) — Expo config plugin (`plugins/withShortCmakePaths.js`) and flat ESLint configuration (`eslint.config.js`)
- SQL (SQLite `STRICT` tables) — Forward-only schema migrations (`src/data/db/migrations/vault.ts`, `src/data/db/migrations/registry.ts`)

## Runtime

- Expo SDK `~58.1.0` on React Native `0.88.1` and React `19.3.0` (`package.json`)
- Android-only target (`"platforms": ["android"]` in `app.json`, package `app.paisa.tracker`)
- Requires a custom development build (`expo-dev-client` `~58.0.22`) — **cannot run in Expo Go** due to SQLCipher (`useSQLCipher: true`) and custom Kotlin modules
- Node.js `22+` for CLI tooling, TypeScript checking, linting, and Node-backed SQLite Jest tests (`README.md`)
- `npm` with `package-lock.json` committed at repository root

## Frameworks

- Expo `~58.1.0` & `expo-modules-core` `~58.2.0` — Native module bridging, font loading (`@expo-google-fonts/urbanist`), build configuration (`app.json`)
- React Navigation v7 (`@react-navigation/native` `^7.5.2`, `@react-navigation/native-stack` `^7.21.1`, `@react-navigation/bottom-tabs` `^7.22.0`) — Auth, onboarding, and 4-tab main navigation (`src/app/navigation/RootNavigator.tsx`)
- Zustand `^5.1.0` — Lightweight reactive stores for active session (`src/app/state/session.ts`) and per-user UI preferences (`src/app/state/preferences.ts`)
- Jest `~30.5.2` with `jest-expo` `~58.0.16` — Unit, integration, scale, and component tests (`package.json`, `test/`)
- `@testing-library/react-native` `^14.1.0` — Component and screen rendering tests (`test/renderUi.tsx`)
- `better-sqlite3` `^12.11.1` — Real SQLite execution in Node tests (`test/sqliteNode.ts`, `test/vaultHarness.ts`)
- `fast-check` `^4.11.0` — Property-based invariant testing (`src/domain/`, `src/application/__tests__/`)
- JUnit `4.13.2` — Native Kotlin unit tests covering RFC 9106 Argon2id vectors & AES-GCM (`modules/paisa-crypto/android/src/test/java/expo/modules/paisacrypto/PaisaCryptoTest.kt`) and encrypted notification spool / OTP filtering / multi-user owner isolation (`modules/paisa-android/android/src/test/java/expo/modules/paisaandroid/NotificationSpoolTest.kt`)
- TypeScript `~6.0.3` (`npm run typecheck` -> `tsc --noEmit`)
- ESLint `^9.39.5` + `eslint-config-expo` `^58.0.4` (`npm run lint` -> `expo lint`) with architectural layer-boundary enforcement (`eslint.config.js`)
- Prettier `^3.10.1` (`npm run format`)
- Gradle / Android SDK + JDK 17 + CMake path-shortening plugin (`plugins/withShortCmakePaths.js`) for Windows 260-char Ninja path safety

## Key Dependencies

- `expo-sqlite` `~58.0.18` (configured with `useSQLCipher: true` in `app.json`) — Encrypted SQLite storage for `registry.db` and per-user `vault_<userId>.db` (`src/platform/expoPlatform.ts`)
- `expo-secure-store` `~58.0.3` — Android Keystore-backed key storage for `paisa.registry.key` and Remember Me DEKs (`src/security/authService.ts`)
- `org.bouncycastle:bcprov-jdk18on:1.80` — Pure JVM Argon2id KDF in `modules/paisa-crypto/android/build.gradle`
- `com.google.mlkit:text-recognition:16.0.1` & `androidx.work:work-runtime-ktx:2.10.0` — On-device receipt OCR and daily reconciliation reminder scheduling in `modules/paisa-android/android/build.gradle`
- `zod` `^4.6.7` — Boundary input validation across use cases and backup payloads (`src/application/schemas.ts`, `src/security/backupFormat.ts`)
- `papaparse` `^5.7.1` — Bank CSV statement parsing (`src/application/use-cases/imports.ts`)
- `@shopify/flash-list` `~2.3.2` — Virtualized high-volume transaction lists (`src/features/transactions/`)
- `react-native-reanimated` `4.7.1`, `react-native-gesture-handler` `~3.3.0`, `react-native-svg` `15.16.0`, `lucide-react-native` `^1.83.0` — Charts, animations, gestures, and icon primitives (`src/design-system/`)
- `expo-file-system` `~58.0.15`, `expo-document-picker` `~58.0.5`, `expo-sharing` `~58.0.24` — SAF `.paisabackup` export/import and CSV statement picking (`src/platform/expoFiles.ts`)
- `expo-screen-capture` `~58.0.6` — `FLAG_SECURE` screenshot and Recents thumbnail blocking (`src/platform/expoFiles.ts`)
- `expo-crypto` `~58.0.9` — Cryptographic UUIDs and CSPRNG bytes (`src/platform/expoPlatform.ts`)

## Configuration

- 100% offline local-first runtime — zero runtime `.env` secrets or cloud endpoints bundled in the client (`docs/SECURITY_MODEL.md`, `docs/RESEND_EMAIL_REMINDERS.md`)
- Sensitive Android permissions (`READ_SMS`, `RECEIVE_SMS`, `READ_CALL_LOG`, `READ_CONTACTS`, `ACCESS_FINE_LOCATION`, `RECORD_AUDIO`, `CAMERA`) are explicitly blocked in `app.json` (`expo.android.blockedPermissions`), and `android:allowBackup` is `false`
- `app.json` — Expo app manifest, SQLCipher plugin, ProGuard/R8 release minification (`enableMinifyInReleaseBuilds: true`), ABI splits (`arm64-v8a`, `armeabi-v7a`), Urbanist fonts, and `./plugins/withShortCmakePaths`
- `tsconfig.json` — Extends `expo/tsconfig.base` with strict compiler flags
- `eslint.config.js` — Enforces clean architecture import boundaries across `src/domain`, `src/features`, `src/design-system`, and `src/data`

## Platform Requirements

- Windows / macOS / Linux with Node.js `22+`, JDK `17`, and Android SDK / emulator or USB-debugging device
- On Windows, `plugins/withShortCmakePaths.js` injects `-DCMAKE_OBJECT_PATH_MAX=250` to avoid Ninja path-length failures during native builds
- Distributed as a private Android APK (`app.paisa.tracker`) with release minification enabled and Android Auto Backup disabled (`app.json`, `docs/HANDOFF_FROM_GEMINI.md`)

<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->

## Conventions

## Naming Patterns

- UI screens and design-system components use `PascalCase.tsx` (`src/features/home/HomeScreen.tsx`, `src/design-system/components/DateField.tsx`)
- Domain modules, application use cases, SQL repositories, and shared utilities use `camelCase.ts` (`src/domain/money/paise.ts`, `src/application/use-cases/reconciliation.ts`, `src/data/repositories/vaultRepositories.ts`)
- Test suites are co-located in `__tests__/*.test.ts` or `__tests__/*.test.tsx` next to the layer they exercise
- Monetary and temporal primitives use TypeScript branded types (`Paise` in `src/domain/money/paise.ts`, `LocalDate` and `EpochMs` in `src/domain/dates/localDate.ts`, `PhoneE164` in `src/domain/auth/credentials.ts`)
- Prefer `type` aliases over `interface` across `src/` (`export type VaultHandle = ...`, `export type ParsedObservation = ...`)
- Repository contracts end in `Repository` (`AccountRepository`, `TransactionRepository` in `src/application/ports/repositories.ts`); hardware/OS boundary contracts end in `Port` (`CryptoPort`, `SecureStorePort`, `FilePort` in `src/application/ports/platform.ts`)
- Use-case modules export factory functions named `<domain>UseCases(ctx: VaultContext)` (`accountUseCases`, `transactionUseCases`, `ingestionUseCases`, `reminderUseCases`) returning plain object bags of async methods
- Pure domain predicates start with `is` (`isLocalDate`, `isWellFormedRecoveryCode`), parsers start with `parse` (`parsePaise`, `parseReceiptText`, `parseNotificationObservation`), and invariant guards start with `assert` (`assertPaise`, `assertVaultOwner`)

## Code Style

- `strict: true`
- `noUncheckedIndexedAccess: true` — indexed array/record reads always return `T | undefined` and must be guarded explicitly
- `noFallthroughCasesInSwitch: true`
- Prettier `^3.10.1` via `npm run format` (`prettier --write "src/**/*.{ts,tsx}" "test/**/*.ts"`)
- Single quotes, trailing commas, semicolons, concise file sizes (~50–350 lines per module per `docs/PRODUCT_REQUIREMENTS.md` §3)

## Architectural Import Rules (`eslint.config.js`)

## Financial & Domain Invariants

- **Never use floating-point rupee math:** Store, sum, and compare all INR amounts as integer `Paise` (`MAX_PAISE = 999_999_999_999_999`). Only `parsePaise` and `paiseToInput` / `formatPaise` convert at UI/CSV boundaries (`src/domain/money/paise.ts`)
- **Calculated balances only:** Account balances, assets, credit card liabilities, and net position are always computed via `buildLedger` (`src/domain/ledger/buildLedger.ts`), never stored as mutable running totals
- **Immutable applied migrations:** Never edit an existing migration entry in `src/data/db/migrations/vault.ts` or `registry.ts`; always append a new `version: N` step and keep `docs/DATABASE_SCHEMA.md` synchronized

## Error Handling & Async Patterns

- Expected business, validation, conflict, auth, and invariant errors return `ok(value)` or `err(appError)` rather than throwing
- `AppError` is a discriminated union (`validation` | `not_found` | `conflict` | `invariant` | `auth_failed` | `locked_out` | `storage`)
- Boundary inputs are validated through Zod schemas in `src/application/schemas.ts` + `validate()` (`src/application/validate.ts`)
- Reads use `useQuery(fetcher, topics)` (`src/app/useQuery.ts`), which subscribes to per-vault `EventBus` topics and handles loading, error, pull-to-refresh, and unmount cancellation
- Writes use `useSubmit` (`src/app/useSubmit.ts`) and `ctx.uow.run(...)` so multi-table writes commit or roll back atomically before emitting `events.emit(...)`
- Temporary `Uint8Array` keys/DEKs/salts in `src/security/authService.ts` and `PaisaCryptoModule.kt` are zeroed in `finally` blocks (`wipe(dek)` / `bytes.fill(0)`)
- Async session transitions check `sessionEpoch` (`src/app/sessionController.ts`) after `await` boundaries to avoid leaking stale vault handles

<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->

## Architecture

## Pattern Overview

- **Four enforced dependency layers** (`domain` -> `application` -> `data` / `security` / `platform` -> `features` / `app`), mechanically guarded by `eslint.config.js`
- **Dual-database isolation:** One device-wide encrypted `registry.db` (users, wrapped keys, sessions) and one physically separate SQLCipher database `vault_<userId>.db` per local user (`src/security/authService.ts`)
- **Integer-paise financial ledger:** All monetary amounts are branded integer `Paise` (`src/domain/money/paise.ts`); account balances are derived deterministically from opening balances and ledger rules (`src/domain/ledger/buildLedger.ts`), never mutated via ad-hoc counters
- **Epoch-fenced session lifecycle:** Monotonic `sessionEpoch` in `src/app/sessionController.ts` prevents stale async operations from leaking state across lock, sign-out, or user switches

## Layers

- Purpose: Pure, deterministic financial and parsing rules with zero framework or I/O dependencies
- Contains: Branded `Paise` math (`src/domain/money/paise.ts`), `LocalDate` utilities (`src/domain/dates/localDate.ts`), ledger calculation (`src/domain/ledger/buildLedger.ts`), duplicate/evidence matching (`src/domain/matching/matchScore.ts`), period analytics (`src/domain/metrics/periodMetrics.ts`), credential rules (`src/domain/auth/credentials.ts`), and notification/SMS/receipt parsers (`src/domain/connectivity/`)
- Depends on: Pure TypeScript only (`eslint.config.js` forbids `react`, `react-native`, `expo*`, `data`, `application`, `features`)
- Used by: Application, Data, Security, and Features (for pure formatting/parsing helpers)
- Purpose: Use-case orchestration, Zod input validation, unit-of-work transaction boundaries, and port interfaces
- Contains: Port contracts (`src/application/ports/repositories.ts`, `platform.ts`, `connectivity.ts`), Zod schemas (`src/application/schemas.ts`), and cohesive use-case factories (`src/application/use-cases/accounts.ts`, `transactions.ts`, `ingestion.ts`, `imports.ts`, `reconciliation.ts`, `review.ts`, `summaries.ts`, `catalog.ts`, `connectivity.ts`, `notifications.ts`, `reminders.ts`)
- Depends on: `src/domain/`, `src/shared/`, `zod`, and `modules/paisa-android` (in `reminders.ts`)
- Used by: Composition root (`src/app/composition.ts`), `sessionController.ts`, and UI screens via `useServices()`
- Purpose: Implement application ports over SQLCipher/SQLite, Android Keystore, SAF files, and Kotlin native modules
- Contains: SQL migrations (`src/data/db/migrations/`), SQL repositories and `vaultUnitOfWork` (`src/data/repositories/`), snapshot serializer (`src/data/db/vaultSnapshot.ts`), `createAuthService` & `.paisabackup` codec (`src/security/`), Expo adapters (`src/platform/`), and Kotlin bridges (`modules/paisa-crypto/`, `modules/paisa-android/`)
- Depends on: `src/application/ports/`, `src/domain/`, `src/shared/`, and Expo/React Native SDKs
- Used by: `App.tsx`, `src/app/sessionController.ts`, `src/app/composition.ts`, and test harnesses (`test/`)
- Purpose: Dark-mode UI primitives, screen flows, navigation stacks, and reactive query/session hooks
- Contains: Design tokens & components (`src/design-system/`), screen modules (`src/features/`), React Navigation stacks (`src/app/navigation/RootNavigator.tsx`), Zustand stores (`src/app/state/`), and event-driven query invalidation (`src/app/useQuery.ts`)
- Depends on: `src/application/` use cases (via `useServices()`), `src/domain/` value formatters, and `src/design-system/` (`eslint.config.js` forbids direct `src/data/` or `expo-sqlite` imports)

## Data Flow

## Key Abstractions

- Purpose: Explicit, typed failure handling for domain/validation/auth/conflict errors without throwing exceptions across use-case boundaries
- Purpose: Capability-based access control — financial repositories and use cases can only be instantiated by holding an unlocked `VaultHandle`
- Purpose: Uniform async SQL contract (`run`, `get`, `all`, `exec`, `inTransaction`) shared identically by `expo-sqlite` (SQLCipher on Android) and `better-sqlite3` (in Jest tests)
- Purpose: Scoped per-vault pub/sub (`'accounts' | 'transactions' | 'categories' | 'imports' | 'review' | 'settings' | 'collection'`) driving `useQuery` cache invalidation and cleared on vault close

## Entry Points

- Location: `index.ts` -> `App.tsx`
- Triggers: Android app launch
- Responsibilities: Adapter composition root, `boot()`, `watchAppState()` auto-lock listener, `SafeAreaProvider`, `GestureHandlerRootView`, `RootNavigator`
- Location: `src/app/navigation/RootNavigator.tsx`
- Triggers: `useSession((s) => s.status)` state transitions (`booting` | `fatal` | `signedOut` | `locked` | `onboarding` | `signedIn`)
- Responsibilities: Strictly separates `AuthStack` (Welcome, SignIn, SignUp, UserSwitcher, PasswordRecovery, Restore) from `OnboardingStack` and authenticated `AppStack` + 4-tab `MainTabs` (`Home`, `Transactions`, `Analytics`, `Settings`)
- Location: `modules/paisa-android/android/src/main/AndroidManifest.xml`
- Triggers: OS notification posted (`PaisaNotificationListenerService`), WorkManager timer (`ReconcileReminderWorker`), device reboot/time change (`ReconcileBootReceiver`)

## Error Handling

- Field-level form validation errors use `{ code: 'validation', fieldErrors: Record<string, string> }`
- Auth failures equalize timing via dummy Argon2id runs for unknown phone numbers and enforce exponential lockout (`lockoutMs` in `src/domain/auth/credentials.ts`)
- Destructive operations (`restoreReplace`, `resetForgottenUser`) build and verify new vault files before swapping registry pointers or deleting old files

## Cross-Cutting Concerns

<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->

## Project Skills

No project skills found. Add skills to any of: `.agents/skills/`, `.agents/skills/`, `.cursor/skills/`, `.github/skills/`, or `.codex/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->

## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `/gsd-fast` for a trivial task inline, with no subagents and no PLAN.md
- `/gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `/gsd-debug` for investigation and bug fixing
- `/gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.
<!-- GSD:workflow-end -->

<!-- GSD:profile-start -->

## Developer Profile

> Profile not yet configured. Run `/gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
