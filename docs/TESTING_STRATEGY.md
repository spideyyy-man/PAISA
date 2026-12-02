# Testing Strategy

Status: **Proposed** · Last updated: 2026-11-28

## 1. Layers and tools

| Layer | Tool | Runs where | What |
|---|---|---|---|
| Domain | Jest (Node) | CI + local | Pure TS: money, ledger builders, status machine, matching scorer, metrics, CSV row normalizer. Includes **property tests** (`fast-check`, dev-only) for ledger invariants |
| Application | Jest + in-memory repositories | CI + local | Use cases end to end against memory repos: validation errors, invariants, events emitted |
| Data (SQL) | Jest + `better-sqlite3` (dev-only) running the **same migration SQL** | CI + local | Constraints, FKs, indexes used (`EXPLAIN QUERY PLAN`), repositories, unit-of-work rollback, migrations from every past version |
| Native crypto | JUnit in `modules/paisa-crypto/android` | Gradle | Argon2id RFC 9106 test vectors, AES-GCM round-trip/tamper, calibration bounds |
| Components | Jest + React Native Testing Library 14 (`jest-expo` preset) | CI + local | Rendering, interaction, a11y roles/labels, loading/empty/error states, reduced-motion paths |
| Screens | RNTL with a memory-repo container and a real navigator | CI + local | Flows: sign up → onboarding → add account → add expense → Home shows it |
| Device | Dev build on an emulator plus a physical phone | Manual checklist in Phase 1; Maestro flows in Phase 2 [proposed] | SQLCipher really on, Keystore, process death, fonts, gestures, TalkBack, font scale 200% |

Static checks on every change: `tsc --noEmit` (strict), ESLint (including import-boundary rules), Prettier check, Jest. Android: `./gradlew assembleDebug` via `npx expo run:android`.

`better-sqlite3` tests SQL semantics, not encryption. Anything SQLCipher-specific (keying, `cipher_version`, wrong key) is covered only by the device suite. [L]

## 2. Required test cases

### Domain
- Money: parse `"1,25,000.50"` → 12500050; reject `"1.005"`, `"abc"`, `"1e3"`, `"-"`; format round-trips; safe-integer overflow raises an error; `percentOf` integer bps.
- Transfers: sum-zero; self-transfer rejected; net position unchanged; not in income/expense.
- Cash withdrawal/deposit: kind constraints; not income/expense.
- Refunds: partial, multiple partial up to the full amount; exceeding is rejected; offsets the category of the original; refund-of-refund rejected; delete-original-with-refunds rejected.
- Credit card: purchase increases outstanding and counts as an expense; payment is a transfer (no double count); overpayment shows as card credit.
- Balances: opening + completed only; pending shown separately; failed/reversed/unknown/deleted excluded; entries before the opening date excluded from the balance but included in analytics.
- Status transitions: every allowed pair passes, every other pair fails.
- Matching: score table cases; auto-link only under the exact rule; ambiguity → review; amount mismatch → no candidate.
- Period metrics: month boundaries by local date; IST 23:30 stays on the same day; refunds in the period.

### Database
FK enforcement on · RESTRICT on history · each CHECK · `UNIQUE(transaction_id, account_id)` · idempotent evidence insert · rollback on injected failure · migrations: fresh == upgraded schema · the premigration copy is restored on failure · `vault_meta` mismatch aborts.

### UI
Each component: renders tokens, has a role and label, every state, press feedback disabled when `disabled`. Forms: Zod errors shown per field, the save button disabled while submitting, success only after `ok`. Navigation: auth gating (no back into auth), the tab bar hidden on pushed screens, deep-link params apply filters. Lists: loading → data → pagination → end, no results, error retry.

### Security
Argon2id vectors · wrong password counts and lockout schedule · uniform error · unwrap tamper → fail · user A's DEK cannot open B's vault · sign-out removes the secure-store item · switching user resets stores · the logger redacts · `cipher_version` fail-closed.

### Device scenarios (checklist, Phase 1 manual)
Multiple local users on one device · process death mid-form (draft lost safely, nothing half-saved) · process death during save (either committed or not; never partial) · app restart with/without Remember Me · low storage (migration/backup refuse with a clear message) · airplane mode (everything works) · OS font scale 200% · TalkBack labels · reduced motion · upgrade install with a pending migration. In Phase 2 with SMS: dual SIM, missing SIM metadata, permission denied, no SMS access.

## 3. Rules

- Tests are written with or before the code (TDD for domain and use cases).
- No snapshot tests for screens (brittle). Use explicit assertions on text, roles and state.
- A test run is reported only with its real output. Skipped suites are reported as skipped. [R]
- Coverage targets: domain ≥ 95% lines, application ≥ 90%, components: every state rendered at least once.
