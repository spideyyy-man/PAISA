---
phase: PAISA-01
plan: "02"
subsystem: connectivity-observation-parsers
tags: [parser, notifications, sms, ingestion, paise]
requires: []
provides:
  - Hardened parseNotificationObservation and parseBankSmsObservation immune to leading Avl Bal/Balance/Limit spans, INR-prefixed UTRs, and promotional cashback copy
  - End-to-end SQLite vault and domain boundary regression suites
affects: [domain-connectivity, ingestion]
key-files:
  modified:
    - src/domain/connectivity/observationParsers.ts
  created:
    - src/domain/__tests__/observationParsers.test.ts
    - src/application/__tests__/observationIngestion.test.ts
requirements-completed: [PARS-01]
completed: 2026-12-03
---

# Phase 1 Plan 02: Notification & Bank SMS Parser Hardening Summary

**Upgraded `observationParsers.ts` to disambiguate transaction amounts and directions from leading account balances, `INR` reference tokens, and promotional cashback teasers while preserving observed `bankBalance` updates.**

## Accomplishments

- **Observation Amount & Direction Disambiguation (`src/domain/connectivity/observationParsers.ts`):** Normalized NBSP/narrow-NBSP spaces, stripped speculative promotional cashback/reward clauses before evaluating direction and amount, masked balance/credit-limit and UTR/reference spans before scanning currency tokens, enforced strict non-alphanumeric currency boundaries (`INR123456789012`, `INR1234AB`, `WINR 500`, `3+` decimals rejected), scored verb-adjacent amounts (`+40`), and preserved `extractBalance(full)` for `available` vs `ledger` balance tracking.
- **Verification:** Passed `observationParsers.test.ts` (4 comprehensive boundary/precision/promo/UTR test groups) and `observationIngestion.test.ts` (3 end-to-end SQLite vault tests), plus `tsc --noEmit` and `eslint`.
