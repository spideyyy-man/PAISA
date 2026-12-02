# Phase 2 Roadmap — Full Functional Implementation

Status: **Implemented (W1–W6 live; W7 SMS/Notifications intentionally gated off per D-030/D-032)** · Last updated: 2026-12-01

Phase 2 completes behaviour behind the Phase 1 contracts. UI structure, routes, DTOs and schema v1 stay. Schema changes go through new migrations.

| # | Workstream | Scope | Depends on |
|---|---|---|---|
| W1 | CSV import | Parse → column mapping (saved per account) → preview (errors, duplicates, candidates) → commit (one unit of work) → history; idempotent re-import; statement period + closing balance capture | P1 data layer |
| W2 | Matching & Review Centre | Scorer wired to evidence; auto-link exact rule; unmatched (create/link/ignore); duplicate decisions; undo link from Transaction details | W1 |
| W3 | Reconciliation | Reconcile screen; difference resolution (find, adjust, accept); badges on accounts; import-driven reconciliation | W1 |
| W4 | Analytics complete | Income analysis, trends/monthly history, account comparison, custom ranges, list alternatives, performance on 10k+ rows | P1 metrics |
| W5 | Backup & restore | `.paisabackup` export via SAF, inspect, restore as new or replace (confirmed), integrity checks, backup reminders in notifications | P1 security |
| W6 | Security completion | Regenerate recovery code, FLAG_SECURE toggle, delete my data, optional fingerprint unlock (secure-store `requireAuthentication`), release-build hardening (no INTERNET if verified) | P1 security |
| W7 | Collection integrations (**gated**) | Only if INTEGRATION_LIMITATIONS §2.4 / §3 pass: `paisa-telephony` (subscriptions, SMS receiver with a sender allow-list) and/or a notification listener with a package allow-list → evidence → review. Collection health shows real permission state | Your channel decision; Play approval or device tests |
| W8 | Hardening & E2E | Maestro flows for the main journeys, device scenario suite (dual SIM if W7, process death, low storage, upgrade migrations), performance profiling, accessibility audit with TalkBack | all |

Exit criteria: every page in PAGE_SPECIFICATIONS is `Verified`; every "States" placeholder is replaced by working behaviour or explicitly re-deferred in the decision log; full test suite and the device checklist pass with recorded output.
