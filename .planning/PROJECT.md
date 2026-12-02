# Paisa

## What This Is

Paisa is a 100% offline, local-first Android personal finance tracker and financial control centre built for 2–3 independent users sharing a single phone. Each local user gets a physically separate SQLCipher-encrypted vault (`vault_<userId>.db`), integer-paise INR accounting, deterministic ledger balances, CSV statement import, evidence matching, statement reconciliation, and encrypted `.paisabackup` archives without any cloud backend.

## Core Value

Financial correctness and cryptographic per-user data isolation at rest — balances must never be invented or misattributed, and one local user must never see or ingest another user's financial data.

## Requirements

### Validated

- ✓ Local multi-user sign-up/sign-in with E.164 phone + password, Argon2id KDF, AES-256-GCM wrapped DEKs, Remember Me via Android Keystore, and exponential lockout — existing (`src/security/authService.ts`, `modules/paisa-crypto/`)
- ✓ Offline password recovery via Crockford Base32 recovery code + confirmed `ERASE` fresh-vault reset (`D-031`) — existing (`src/security/authService.ts`, `src/features/auth/`)
- ✓ Accounts (savings, current, wallet, cash, credit card) with auditable opening balances and deterministic integer-paise ledger calculation — existing (`src/domain/money/paise.ts`, `src/domain/ledger/buildLedger.ts`)
- ✓ Full transaction lifecycle (expense, income, transfer with fee, credit card settlement, refund, cash withdrawal/deposit, adjustment) with search, filtering, and soft delete — existing (`src/application/use-cases/transactions.ts`, `src/features/transactions/`)
- ✓ CSV bank statement import with per-account column mapping, duplicate/candidate preview, idempotent re-import, and statement balance reconciliation — existing (`src/application/use-cases/imports.ts`, `src/application/use-cases/reconciliation.ts`)
- ✓ Review Centre queues for unclassified transactions, unmatched evidence, duplicate candidates, and open reconciliation differences — existing (`src/features/review/`)
- ✓ Analytics overview, income vs expenses, net cash flow, category breakdown, line trends, custom date ranges, and list toggle — existing (`src/features/analytics/`)
- ✓ Encrypted `.paisabackup` SAF export, header inspection, dry-run `verifyBackup`, restore-replace, restore-as-new-user, `FLAG_SECURE` screenshot blocking, and per-user data deletion — existing (`src/security/backupFormat.ts`, `src/app/sessionController.ts`)

### Active

- [ ] **PARS-01**: Harden notification and SMS observation parsers (`observationParsers.ts`) against balance-before-amount, promotional text, and `INR`-prefixed reference/UTR amount collisions
- [ ] **PARS-02**: Harden receipt/OCR text parser (`receiptParser.ts`) to prioritize explicit transaction amounts over balances/references and surface conflict/uncertainty signals
- [ ] **PARS-03**: Expose editable receipt date (`DateField`) and low-confidence/non-completed status warnings in `ShareReceiptScreen.tsx`, forwarding user-confirmed date into ingestion
- [ ] **SEC-01**: Encrypt `NotificationSpool.kt` (`paisa_notification_spool.jsonl`) at rest using an Android Keystore AES-256-GCM key instead of plaintext UTF-8 JSONL
- [ ] **SEC-02**: Enforce explicit local-user ownership (`userId`) on the Android notification spool so non-owner profiles on a multi-user phone cannot drain or acknowledge queued notifications
- [ ] **SEC-03**: Automatically redact private account names in OS daily reconciliation notifications whenever multiple local users exist on the device (`isMultiUserDevice`)
- [ ] **QUAL-01**: Add native Kotlin JUnit tests for `modules/paisa-android` (`NotificationSpool` filtering, encryption round-trip, and owner isolation) and full Jest regression tests for all parser and multi-user privacy edge cases
- [ ] **QUAL-02**: Align repository developer docs (`AGENTS.md` / `GEMINI.md`) with the actual `@react-navigation/*` architecture and pass full project quality gates (`test`, `typecheck`, `lint`, `expo-doctor`)

### Out of Scope

- Cloud sync, Firebase/Supabase auth, or server-side key escrow — violates the 100% offline, zero-backend security model (`D-005`, `D-006`, `D-031`)
- Shared or family multi-user workspaces — local users on one device are strictly isolated (`docs/PRODUCT_REQUIREMENTS.md` §1)
- Direct `READ_SMS` / `RECEIVE_SMS` runtime permissions — explicitly blocked in `app.json` (`docs/INTEGRATION_LIMITATIONS.md`)
- Live RBI Account Aggregator FIP network calls — requires regulated AA/FIU licensing (`docs/ACCOUNT_CONNECTIVITY_ARCHITECTURE.md`)
- iOS and Web targets, multi-currency ledgers, budgets/goals, investments, and EMI calculators — deferred beyond current Android INR release (`docs/PRODUCT_REQUIREMENTS.md` §5)

## Context

- **Brownfield State:** Phase 1 and Phase 2 W1–W6 functional screens, SQLite migrations (`v1`–`v3`), Kotlin `paisa-crypto` module, and 11+ Jest suites are already built and passing (`docs/HANDOFF_FROM_GEMINI.md`, `docs/OVERNIGHT_ENGINEERING_AUDIT.md`).
- **Remaining Gap:** Security audit identified four unfinished hardening items across `observationParsers.ts`, `receiptParser.ts`, `ShareReceiptScreen.tsx`, `NotificationSpool.kt`, and multi-user reminder/spool isolation (`CONCERNS.md`), plus missing JUnit tests in `modules/paisa-android`.
- **Distribution:** Private Android APK (`app.paisa.tracker`) for 2–3 local users on a single device (`docs/HANDOFF_FROM_GEMINI.md`).

## Constraints

- **Tech Stack**: Expo SDK 58 (`~58.1.0`), React Native `0.88.1`, TypeScript `~6.0.3` (`strict: true`, `noUncheckedIndexedAccess: true`), `@react-navigation/*` v7, SQLCipher via `expo-sqlite`, Kotlin Expo Modules — preserve clean architecture boundaries enforced by `eslint.config.js`
- **Financial Precision**: All money values must use branded integer `Paise` (`src/domain/money/paise.ts`); floating-point currency math is forbidden
- **Database Safety**: Forward-only migrations in `src/data/db/migrations/vault.ts` and `registry.ts`; never edit applied migrations (`v1`–`v3`)
- **Native Generation**: `android/` is gitignored and generated via CNG; all native changes must live in `modules/paisa-android/`, `modules/paisa-crypto/`, `plugins/`, or `app.json`
- **Security**: Zero plaintext secrets, keys, or spooled financial text on disk; zero runtime network permissions required for core finance tracking

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Physical per-user SQLCipher vaults (`vault_<userId>.db`) + `registry.db` | Prevents cross-user SQL query leaks by construction | ✓ Good |
| Integer `Paise` + calculated `buildLedger` balances | Eliminates IEEE-754 rounding drift and stale cached balances | ✓ Good |
| Offline recovery code + confirmed `ERASE` reset (`D-031`) | Preserves 100% offline zero-escrow guarantee without paid SMS/OTP backends | ✓ Good |
| Private APK distribution (`D-030`) | Avoids Play Store SMS/NotificationListener policy friction for personal/2–3 user deployment | ✓ Good |
| Encrypt `NotificationSpool` with Android Keystore AES-256-GCM + single-owner `userId` binding | Closes plaintext spool and cross-user notification drain vulnerabilities while `VaultHandle` is locked | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-02 after GSD brownfield onboarding*
