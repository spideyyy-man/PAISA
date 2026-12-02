# Phase 1 Roadmap — Foundation

Status: **Complete (Toolchain + Phase 1 & Phase 2 W1–W6 implemented)** · Last updated: 2026-12-01

Goal: a complete, maintainable foundation that is real where it matters (auth, encryption, accounts, manual transactions, balances, dashboard, list) and honestly "not yet available" elsewhere. No screen is thrown away in Phase 2.

## Milestones (dependency-ordered; each ends with its checks green)

| # | Milestone | Deliverables | Done when |
|---|---|---|---|
| **M0** | Toolchain | Install the JDK version required by SDK 58 (verify; 17 or 21), Android Studio + SDK + an emulator (Pixel, API 35/36), and optionally a physical device with USB debugging. `git init` (your call) | `npx expo run:android` builds the template app on the emulator |
| **M1** | Project skeleton | Expo SDK 58 TS app, folder structure (ARCHITECTURE §3), ESLint boundary rules, Prettier, Jest (`jest-expo`), path aliases, config plugins (expo-sqlite SQLCipher, expo-font Urbanist, allowBackup=false) | `tsc`, lint, an empty test suite and the Android build all pass |
| **M2** | Domain core (TDD) | money, dates, account rules, ledger builders, status machine, period metrics, matching scorer, errors | ≥ 95% domain coverage, invariant property tests pass |
| **M3** | Data layer | SQL executor port, migrations v1 (registry + vault), unit of work, SQLite + memory repositories, mappers, seed | SQL tests in Node pass; constraint/FK/migration tests pass |
| **M4** | Security | `modules/paisa-crypto` (Kotlin: Argon2id BC, AES-GCM, calibrate), vault key manager, session manager, fail-closed SQLCipher open, registry | JUnit vectors pass; device check: vault bytes encrypted, wrong key fails |
| **M5** | Design system | tokens, Urbanist, all components in DESIGN_SYSTEM §7, motion presets with reduced motion, GeometricBackground, charts; a dev-only component gallery screen | each component has state + a11y tests; visual check on emulator at phone and small-phone widths |
| **M6** | Navigation shell | All routes from SCREEN_INVENTORY, auth gating, custom TabBar, sheets, back handling; each screen renders its specced placeholder *state* (not fake data) | navigation tests pass; every route reachable |
| **M7** | Pages (spec → build → test, one at a time, in PAGE_SPECIFICATIONS order P-01 … P-35) | Live pages wired to use cases; "States" pages show real empty/unavailable states with contracts | each page's acceptance checklist ticked |
| **M8** | Verification & docs | full test run, Android release build, device checklist (TESTING_STRATEGY §2), accessibility pass, docs synced, known-gaps list | all checks reported with real output |

Critical path: M0 → M1 → (M2 ∥ M5) → M3 → M4 → M6 → M7 → M8. M2 and M5 can run in parallel.

## Status (2026-11-29)

| # | Milestone | Status |
|---|---|---|
| M0 | Toolchain | ❌ **Not done.** No JDK or Android SDK on this PC, so nothing has been built or run on Android yet (R-02) |
| M1 | Project skeleton | ✅ Expo SDK 58 app, folder structure, ESLint with boundary rules, Jest, config plugins (SQLCipher, Urbanist, allowBackup=false, blocked permissions) |
| M2 | Domain core | ✅ money, dates, accounts, ledger, status machine, metrics, matching, credentials, with tests incl. property tests |
| M3 | Data layer | ✅ executor, migrations v1 (registry + vault), repositories, seed; SQL tests on better-sqlite3 |
| M4 | Security | 🟡 auth service (envelope keys, Remember Me, lockout, recovery, password change) tested in Node; Kotlin module written with JUnit tests but **not compiled or run**; fail-closed SQLCipher opener written but **not run on a device** |
| M5 | Design system | ✅ tokens, motion with reduced motion, components and charts with tests. The dev-only component gallery was skipped |
| M6 | Navigation shell | ✅ all routes, auth gating, custom tab bar, back behaviour via native stack |
| M7 | Pages | ✅ Live pages wired to use cases; Phase 2 features show the honest Deferred screen. Per-page A–L specs not written (see PAGE_SPECIFICATIONS) |
| M8 | Verification | 🟡 typecheck, lint and Jest run (see the final report for exact results). Android build, device checklist, TalkBack and font-scale checks **not done** (need M0) |

## Phase 1 "Live" scope (real data)

Auth (sign up, sign in, Remember Me, lock, recovery code, password recovery, change password, user switching) · onboarding · accounts CRUD/archive/opening-balance correction · payment sources · categories · manual transactions of all types incl. refunds and fees · edit/status/delete/restore with audit · transaction list/search/filters/pagination · Home dashboard · Analytics overview + category · settings · derived notifications · collection health (manual/CSV) · Review Centre counts · import history list.

## Phase 1 "States" scope (UI + contract, function in Phase 2)

CSV import flow · unmatched/duplicate review actions · reconciliation · backup/restore · delete my data · advanced analytics (income, trends, accounts) · regenerate recovery code. Each shows an honest screen ("Statement import arrives in the next phase. Nothing is imported yet."), with no button that pretends to act.

## Risk and dependency register

| ID | Risk | Likelihood | Impact | Mitigation | Owner/when |
|---|---|---|---|---|---|
| R-01 | Play rejects the SMS permission declaration (or the channel is undecided) | High | Med (manual + CSV still work) | No SMS dependency anywhere; gate in INTEGRATION_LIMITATIONS §2.4 | You (channel decision) before P2 |
| R-02 | **No JDK / Android SDK on this PC**, so nothing can be built or run | Certain now | High (blocks M0) | Install per M0, or approve EAS cloud builds | You, before M0 |
| R-03 | SQLCipher silently not compiled in → plaintext DB | Low | Critical | `PRAGMA cipher_version` fail-closed check + device test | M4 |
| R-04 | BouncyCastle Argon2 too slow on low-end phones | Med | Med | Per-device calibration with the OWASP floor; fallback to argon2kt (JNI) | M4 |
| R-05 | User loses password and recovery code | Med | High (data loss) | Forced recovery-code confirmation, clear warnings, backups (P2) | M7/P2 |
| R-06 | Keystore entry lost (OS update/restore quirks) → Remember Me fails | Low | Low (password still works) | Treat a missing secure-store item as "session expired" | M4 |
| R-07 | Bank CSV variety breaks imports | High | Med | User column mapping + preview; no auto-guessing | P2 |
| R-08 | Library incompatibility on the New Architecture / RN 0.88 | Med | Med | Only SDK-pinned packages; minimal native deps | M1 |
| R-09 | OEM-specific SIM metadata | High | Low (SMS is gated) | User-confirmed mapping; unknown → review | P2 |
| R-10 | Android developer verification makes private APK installs harder (2027) | Med | Med for a private channel | Decide channel early; ADB install path remains | You |
| R-11 | DEK present in JS memory (expo-sqlite takes the key as a string) | Low | Med | Threat model excludes rooted devices; wipe on sign-out/lock | Accepted [L] |
| R-12 | Low storage during migration/backup | Low | High | Free-space precheck, premigration copy, refuse with a clear message | M3/P2 |
| R-13 | Duplicate-matching false positives | Med | Med | Exact-only auto-link; everything else goes to review | P2 |
| R-14 | Scope size (35 page specs) | High | Med | Strict page order; "States" pages are cheap and honest | M7 |
| R-15 | TypeScript 7 / tooling mismatch | Med | Low | Use the template's TS pin (D-024) | M1 |
| R-16 | Expo SDK upgrade cadence (~3/year) | Certain | Low | Upgrade only between phases; follow the official changelog | ongoing |

## Open questions for approval (only the ones that change the product)

1. **Distribution channel:** Google Play, or a private APK for your 2–3 users? (This decides the SMS/notification path.)
2. **Toolchain:** install the JDK + Android Studio locally (recommended), or use EAS cloud builds (needs an Expo account)?
3. **Per-user vault design (D-005/D-006):** OK to proceed? It makes forgotten-password-and-recovery-code data loss permanent by design.
