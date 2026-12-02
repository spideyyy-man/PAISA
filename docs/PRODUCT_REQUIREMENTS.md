# Product Requirements — Paisa

Status: **Summary of the confirmed brief + proposed interpretations** · Last updated: 2026-11-28

Labels: **[R]** confirmed requirement · **[D]** engineering decision · **[A]** assumption · **[X]** deferred · **[L]** technical limitation.

## 1. Product

- [R] Paisa is a local-first Android personal finance tracker and financial control centre. Currency INR.
- [R] 2–3 independent local users on one device. Each has their own login, accounts, transactions, categories, preferences, summaries, and backup/recovery. **No** shared or family workspace.
- [R] Priority: financial correctness over visual convenience. Never invent balances, confirmations or collection success.
- [R] Works fully offline. No cloud backend, Firebase/Supabase auth or remote sync.

## 2. Functional requirements

| # | Requirement | Phase |
|---|---|---|
| F1 | Local sign-up / sign-in with phone number + password; Remember Me; rate-limited failures | P1 |
| F2 | Offline password recovery (recovery code) | P1 |
| F3 | Switch between local users; data isolated | P1 |
| F4 | Onboarding: accounts, payment-source mapping, collection preferences, review | P1 |
| F5 | Accounts: savings, current, wallet, cash, credit card; add, edit, archive; opening balance with auditable correction; calculated balance | P1 |
| F6 | Transactions: expense, income, own-account transfer, refund (incl. partial), cash withdrawal, cash deposit, balance adjustment; statuses pending, completed, failed, reversed, unknown | P1 |
| F7 | Transfer fee; credit card payment without double counting | P1 |
| F8 | Transaction list: search (merchant, description, category, account, reference/UTR), filters (date, account, category, type, status, source, amount range), grouped by date, paginated | P1 |
| F9 | Transaction details, edit (audited), status change, soft delete / restore | P1 |
| F10 | Home dashboard: net position, month income/expenses/net/count, accounts, spending breakdown, recent, collection health, quick actions, privacy toggle | P1 |
| F11 | Analytics: overview, income vs expenses, net cash flow, category breakdown; trends, account comparison, monthly history; custom range; chart → filtered transactions | P1 basic / P2 full |
| F12 | Settings: profile, security, preferences, categories, collection, imports, backup, user switching, data deletion, about | P1 (backup/delete: P2) |
| F13 | CSV statement import with column mapping, preview, duplicate detection, idempotency, history | P2 |
| F14 | Evidence model + duplicate/unmatched review (Review Centre) | P2 (schema and screens: P1) |
| F15 | Reconciliation of calculated vs statement balance | P2 |
| F16 | Encrypted backup and restore (local file) | P2 |
| F17 | SMS and notification collection, only if lawful and approved (gate) | P2 gate |
| F18 | Fingerprint unlock | [X] later |

## 3. Non-functional requirements

| Area | Requirement |
|---|---|
| Correctness | Integer paise; deterministic arithmetic; DB constraints; atomic writes; invariant tests [R] |
| Security | Encrypted DB (SQLCipher), keys protected by Android Keystore, Argon2id-based password verification, no plaintext secrets [R] |
| Privacy | No network use; no analytics SDKs; a privacy mode that hides amounts [D] |
| Performance | Home first meaningful paint ≤ 1.5 s after unlock on a mid-range device with 10k transactions; list scroll at 60 fps; search ≤ 150 ms p95 [A targets] |
| Accessibility | 48dp targets, TalkBack labels, contrast AA, 200% font scale on forms, reduced motion [D] |
| Maintainability | Layered architecture, files < ~300 lines, docs in sync, migrations from v1 [R] |
| Compatibility | minSdk = Expo SDK 58 default [A: verify at M0]; target the latest SDK required by Play |

## 4. Assumptions (please correct any that are wrong)

- [A1] Users are mostly in India (IST, `+91` default), but other country codes are allowed.
- [A2] Devices are reasonably modern (Android 10+). The exact minimum follows Expo SDK 58.
- [A3] Each user has one Cash account (suggested in onboarding, not forced).
- [A4] **Distribution channel is not decided** (Google Play vs a private APK for 2–3 people). This decides SMS feasibility. See [INTEGRATION_LIMITATIONS.md](INTEGRATION_LIMITATIONS.md).
- [A5] The English UI copy is final-quality English; there is no localisation in Phase 1 ([X] Hindi etc.).
- [A6] Month = calendar month; week starts Monday (a setting).
- [A7] Expenses are shown net of refunds (FINANCIAL_RULES §4).

## 5. Out of scope

Budgets/goals, bill reminders, investments/stocks, loans/EMI schedules, multi-currency, cloud sync, shared/family views, iOS, web. ([X] Phase 3+ candidates: budgets, recurring transactions, smart categorisation, PDF statements, fingerprint.)
