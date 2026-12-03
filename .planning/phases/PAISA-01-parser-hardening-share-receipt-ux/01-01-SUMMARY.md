---
phase: PAISA-01
plan: "01"
subsystem: connectivity-receipt-share
tags: [parser, ocr, share-intent, react-native, security]
requires: []
provides:
  - Hardened parseReceiptText with verb-anchored scoring, balance/UTR/promo masking, ambiguousAmount, and <70 confidence cap on ambiguity or non-completed status
  - ObservationInput.localDate forwarding in ingestionUseCases via noonOf(localDate, tz)
  - Editable DateField and UI-SPEC warning/danger/info banners on ShareReceiptScreen with preserved non-completed TxStatus
affects: [ingestion, collection, share-receipt]
key-files:
  modified:
    - src/domain/connectivity/receiptParser.ts
    - src/application/use-cases/ingestion.ts
    - src/features/collection/ShareReceiptScreen.tsx
    - src/application/__tests__/detectionAndReconciliation.test.ts
  created:
    - src/domain/__tests__/receiptParser.test.ts
    - src/features/collection/__tests__/ShareReceiptScreen.test.tsx
requirements-completed: [PARS-02, PARS-03]
completed: 2026-12-03
---

# Phase 1 Plan 01: Receipt Parser Hardening & ShareReceiptScreen UX Summary

**Hardened receipt/OCR amount & status extraction against balance/UTR/promo collisions and wired editable `DateField` + `01-UI-SPEC.md` status/ambiguity banners in `ShareReceiptScreen`.**

## Accomplishments

- **Receipt Parser (`src/domain/connectivity/receiptParser.ts`):** Masked reference/UTR spans, `Avl Bal`/`Balance`/`Credit Limit` spans, glued `INR`/`RS` alphanumeric tokens, and promotional cashback clauses prior to currency scanning; scored verb-anchored amounts (`Paid`, `Received`, `Debited`, `Credited`, `Amount`, `Total`) above standalone numbers and convenience fees; added `ambiguousAmount: boolean` when `>= 2` distinct candidate amounts exist; prioritized `failed`/`reversed`/`pending` statuses over `Paid`/`Received`; and capped `confidence <= 65` (`< 70`) on ambiguity or non-completed status.
- **Ingestion Date & Status Preservation (`src/application/use-cases/ingestion.ts`):** Added optional `localDate?: LocalDate | null` to `ObservationInput` computing `occurredAt` via `noonOf(localDate, tz)` and incorporating `localDate` into `dedupeKey`, and preserved explicit `input.structured.status` (`pending`, `failed`, `reversed`, `unknown`) so uncertain/non-completed shared receipts never mutate confirmed balances.
- **ShareReceiptScreen UX (`src/features/collection/ShareReceiptScreen.tsx`):** Added `DateField` (`label="Receipt date"`, `maximumDate={today}`) prefilled from `parsed.localDate ?? today`, rendered deterministic priority banners (`failed` -> `danger`, `pending`/`reversed` -> `warning`, `ambiguousAmount || confidence < 70` -> `warning`, else `info`), and forwarded `localDate` + preserved status to `ingestObservation`.
- **Verification:** Passed `receiptParser.test.ts` (6 tests), `ShareReceiptScreen.test.tsx` (5 RTL + SQLite vault tests), `detectionAndReconciliation.test.ts` (5 tests), `tsc --noEmit`, and `eslint`.
