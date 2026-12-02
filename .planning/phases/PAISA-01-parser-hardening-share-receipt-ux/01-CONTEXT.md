# Phase 1: Parser Hardening & Share Receipt UX - Context

**Gathered:** 2026-12-02
**Status:** Ready for planning

<domain>
## Phase Boundary

Harden Android payment notification, bank SMS, and shared receipt/OCR parsers (`src/domain/connectivity/observationParsers.ts`, `src/domain/connectivity/receiptParser.ts`) so account balances, promotional cashback strings, and `INR`-prefixed reference/UTR identifiers are never misread as transaction amounts, and upgrade `ShareReceiptScreen` (`src/features/collection/ShareReceiptScreen.tsx`) + `ingestObservation` (`src/application/use-cases/ingestion.ts`) so users can verify/edit the receipt `LocalDate` and see explicit status/ambiguity warnings before saving.

</domain>

<decisions>
## Implementation Decisions

### Decided autonomously
- [Observation Amount Extraction] Q: 'How should observationParsers.ts avoid matching Avl Bal or INR-prefixed reference tokens as transaction amounts?' → Selected: 'Strip balance spans and reference/UTR spans before candidate scanning, enforce token boundaries so INR123456789012 is rejected as currency, and rank amounts adjacent to debit/credit verbs above promo/cashback clauses' — Pure helper logic inside src/domain/connectivity/observationParsers.ts with zero schema impact
- [Receipt Amount & Ambiguity Scoring] Q: 'How should receiptParser.ts handle receipts containing multiple currency values or non-completed statuses?' → Selected: 'Prioritize verb-anchored amounts (Paid, Received, Debited, Credited, Amount), exclude balance/promo amounts, expose ambiguousAmount: boolean on ParsedReceipt, and cap confidence below 70 when ambiguousAmount is true or status is pending/failed/reversed' — Internal domain return fields consumed only by ingestion.ts and ShareReceiptScreen.tsx
- [Receipt Date Forwarding] Q: 'How should ShareReceiptScreen pass the user-confirmed LocalDate into services.ingestion.ingestObservation?' → Selected: 'Accept optional localDate?: LocalDate on ObservationInput in src/application/use-cases/ingestion.ts (computing occurredAt via noonOf(localDate, tz) when occurredAt is omitted)' — Additive optional field on a single internal TypeScript input type
- [Share Receipt Date Control] Q: 'Which component and bounds should ShareReceiptScreen use for editing the receipt date?' → Selected: 'Reuse design-system DateField initialized to parsed.localDate ?? today' — Single field addition in ShareReceiptScreen.tsx using an existing design-system primitive
- [Non-Completed Receipt Status Handling] Q: 'How should ShareReceiptScreen handle receipts parsed as pending, failed, or reversed?' → Selected: 'Preserve detected pending/failed/reversed status instead of coercing to completed at >=70 confidence, and surface status/ambiguity details in the warning Banner' — Local state and banner logic in ShareReceiptScreen.tsx

### the agent's Discretion
None — all grey areas were resolved via project requirements and reversible technical decisions.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `DateField` (`src/design-system/components/DateField.tsx`): Existing native Android date picker accepting `label`, `value: LocalDate`, `onChange`, and optional `maximumDate`
- `Banner`, `Card`, `SelectField`, `TextField`, `Button` (`src/design-system/index.ts`): Already used in `ShareReceiptScreen.tsx`
- `parsePaise`, `paiseToInput`, `formatPaise` (`src/domain/money/paise.ts`): Authoritative integer-paise parser/formatter
- `isLocalDate`, `toLocalDate` (`src/domain/dates/localDate.ts`) and `noonOf` (`src/application/use-cases/reconciliation.ts`): Timezone-safe `LocalDate` utilities

### Established Patterns
- Domain parsers (`src/domain/connectivity/*.ts`) are pure, zero-dependency TypeScript modules enforced by `eslint.config.js`
- `ShareReceiptScreen.tsx` never auto-posts uncertain OCR as `completed`; low confidence (`< 70`) posts `status: 'unknown'` and keeps transactions `needsReview: true` in `ingestion.ts`

### Integration Points
- `src/domain/connectivity/observationParsers.ts` -> consumed by `src/application/use-cases/ingestion.ts` and `src/domain/__tests__/` / `src/application/__tests__/detectionAndReconciliation.test.ts`
- `src/domain/connectivity/receiptParser.ts` -> consumed by `src/application/use-cases/ingestion.ts` and `src/features/collection/ShareReceiptScreen.tsx`
- `src/features/collection/ShareReceiptScreen.tsx` -> calls `services.ingestion.ingestObservation(...)`

</code_context>

<specifics>
## Specific Ideas

No specific requirements — open to standard approaches that satisfy `PARS-01`, `PARS-02`, and `PARS-03`.

</specifics>

<deferred>
## Deferred Ideas

None — discussion stayed within phase scope.

</deferred>
