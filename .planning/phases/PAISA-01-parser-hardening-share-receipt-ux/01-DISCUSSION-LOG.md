# Phase 1: Parser Hardening & Share Receipt UX - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-02
**Phase:** 01-Parser Hardening & Share Receipt UX
**Areas discussed:** Observation Amount Extraction, Receipt Amount & Ambiguity Scoring, Receipt Date Forwarding, Share Receipt Date Control, Non-Completed Receipt Status Handling

---

## Decided autonomously

[auto] [Observation Amount Extraction] — Q: "How should observationParsers.ts avoid matching Avl Bal or INR-prefixed reference tokens as transaction amounts?" → Selected: "Strip balance spans and reference/UTR spans before candidate scanning, enforce token boundaries so INR123456789012 is rejected as currency, and rank amounts adjacent to debit/credit verbs above promo/cashback clauses" (reversible technical — decided autonomously: Pure helper logic inside src/domain/connectivity/observationParsers.ts with zero schema impact)
[auto] [Receipt Amount & Ambiguity Scoring] — Q: "How should receiptParser.ts handle receipts containing multiple currency values or non-completed statuses?" → Selected: "Prioritize verb-anchored amounts (Paid, Received, Debited, Credited, Amount), exclude balance/promo amounts, expose ambiguousAmount: boolean on ParsedReceipt, and cap confidence below 70 when ambiguousAmount is true or status is pending/failed/reversed" (reversible technical — decided autonomously: Internal domain return fields consumed only by ingestion.ts and ShareReceiptScreen.tsx)
[auto] [Receipt Date Forwarding] — Q: "How should ShareReceiptScreen pass the user-confirmed LocalDate into services.ingestion.ingestObservation?" → Selected: "Accept optional localDate?: LocalDate on ObservationInput in src/application/use-cases/ingestion.ts (computing occurredAt via noonOf(localDate, tz) when occurredAt is omitted)" (reversible technical — decided autonomously: Additive optional field on a single internal TypeScript input type)
[auto] [Share Receipt Date Control] — Q: "Which component and bounds should ShareReceiptScreen use for editing the receipt date?" → Selected: "Reuse design-system DateField initialized to parsed.localDate ?? today" (reversible technical — decided autonomously: Single field addition in ShareReceiptScreen.tsx using an existing design-system primitive)
[auto] [Non-Completed Receipt Status Handling] — Q: "How should ShareReceiptScreen handle receipts parsed as pending, failed, or reversed?" → Selected: "Preserve detected pending/failed/reversed status instead of coercing to completed at >=70 confidence, and surface status/ambiguity details in the warning Banner" (reversible technical — decided autonomously: Local state and banner logic in ShareReceiptScreen.tsx)

## the agent's Discretion

None.

## Deferred Ideas

None.
