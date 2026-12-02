---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# Coding Conventions

**Analysis Date:** 2026-12-02

## Naming Patterns

**Files:**
- UI screens and design-system components use `PascalCase.tsx` (`src/features/home/HomeScreen.tsx`, `src/design-system/components/DateField.tsx`)
- Domain modules, application use cases, SQL repositories, and shared utilities use `camelCase.ts` (`src/domain/money/paise.ts`, `src/application/use-cases/reconciliation.ts`, `src/data/repositories/vaultRepositories.ts`)
- Test suites are co-located in `__tests__/*.test.ts` or `__tests__/*.test.tsx` next to the layer they exercise

**Types & Branded Values:**
- Monetary and temporal primitives use TypeScript branded types (`Paise` in `src/domain/money/paise.ts`, `LocalDate` and `EpochMs` in `src/domain/dates/localDate.ts`, `PhoneE164` in `src/domain/auth/credentials.ts`)
- Prefer `type` aliases over `interface` across `src/` (`export type VaultHandle = ...`, `export type ParsedObservation = ...`)
- Repository contracts end in `Repository` (`AccountRepository`, `TransactionRepository` in `src/application/ports/repositories.ts`); hardware/OS boundary contracts end in `Port` (`CryptoPort`, `SecureStorePort`, `FilePort` in `src/application/ports/platform.ts`)

**Functions:**
- Use-case modules export factory functions named `<domain>UseCases(ctx: VaultContext)` (`accountUseCases`, `transactionUseCases`, `ingestionUseCases`, `reminderUseCases`) returning plain object bags of async methods
- Pure domain predicates start with `is` (`isLocalDate`, `isWellFormedRecoveryCode`), parsers start with `parse` (`parsePaise`, `parseReceiptText`, `parseNotificationObservation`), and invariant guards start with `assert` (`assertPaise`, `assertVaultOwner`)

## Code Style

**TypeScript Compiler Strictness (`tsconfig.json`):**
- `strict: true`
- `noUncheckedIndexedAccess: true` — indexed array/record reads always return `T | undefined` and must be guarded explicitly
- `noFallthroughCasesInSwitch: true`

**Formatting (`package.json`):**
- Prettier `^3.10.1` via `npm run format` (`prettier --write "src/**/*.{ts,tsx}" "test/**/*.ts"`)
- Single quotes, trailing commas, semicolons, concise file sizes (~50–350 lines per module per `docs/PRODUCT_REQUIREMENTS.md` §3)

## Architectural Import Rules (`eslint.config.js`)

ESLint (`npm run lint` / `npx expo lint`) enforces strict clean-architecture boundaries:
1. **No raw SQLite outside adapters:** `expo-sqlite` is banned everywhere in `src/` except `src/data/db/` and `src/platform/`
2. **Single icon gateway:** `lucide-react-native` is banned everywhere except `src/design-system/icons.tsx` — all screens and components import `<Icon name="..." />` from `src/design-system`
3. **No data-layer bypass from UI:** `src/features/**` and `src/design-system/**` cannot import `**/data/**`; screens must call use cases via `useServices()` (`src/app/state/session.ts`)
4. **Pure domain layer:** `src/domain/**/*.ts` cannot import `react`, `react-native`, `expo*`, `**/data/**`, `**/application/**`, or `**/features/**`

## Financial & Domain Invariants

- **Never use floating-point rupee math:** Store, sum, and compare all INR amounts as integer `Paise` (`MAX_PAISE = 999_999_999_999_999`). Only `parsePaise` and `paiseToInput` / `formatPaise` convert at UI/CSV boundaries (`src/domain/money/paise.ts`)
- **Calculated balances only:** Account balances, assets, credit card liabilities, and net position are always computed via `buildLedger` (`src/domain/ledger/buildLedger.ts`), never stored as mutable running totals
- **Immutable applied migrations:** Never edit an existing migration entry in `src/data/db/migrations/vault.ts` or `registry.ts`; always append a new `version: N` step and keep `docs/DATABASE_SCHEMA.md` synchronized

## Error Handling & Async Patterns

**Explicit `Result<T, AppError>` (`src/shared/result.ts`, `src/domain/errors.ts`):**
- Expected business, validation, conflict, auth, and invariant errors return `ok(value)` or `err(appError)` rather than throwing
- `AppError` is a discriminated union (`validation` | `not_found` | `conflict` | `invariant` | `auth_failed` | `locked_out` | `storage`)
- Boundary inputs are validated through Zod schemas in `src/application/schemas.ts` + `validate()` (`src/application/validate.ts`)

**UI Data Fetching & Mutations:**
- Reads use `useQuery(fetcher, topics)` (`src/app/useQuery.ts`), which subscribes to per-vault `EventBus` topics and handles loading, error, pull-to-refresh, and unmount cancellation
- Writes use `useSubmit` (`src/app/useSubmit.ts`) and `ctx.uow.run(...)` so multi-table writes commit or roll back atomically before emitting `events.emit(...)`

**Cryptographic Hygiene:**
- Temporary `Uint8Array` keys/DEKs/salts in `src/security/authService.ts` and `PaisaCryptoModule.kt` are zeroed in `finally` blocks (`wipe(dek)` / `bytes.fill(0)`)
- Async session transitions check `sessionEpoch` (`src/app/sessionController.ts`) after `await` boundaries to avoid leaking stale vault handles

---

*Conventions analysis: 2026-12-02*
*Update when lint rules, error patterns, or architectural boundaries change*
