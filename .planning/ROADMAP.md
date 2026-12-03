# Roadmap: Paisa

## Overview

Paisa's core four-layer architecture, SQLCipher multi-user vaults, ledger rules, CSV import, reconciliation, analytics, and `.paisabackup` flows are already implemented. This milestone (**v1.1 Security Hardening & Release Readiness**) closes the remaining security audit and parser accuracy gaps across three focused phases: hardening payment text/OCR parsers and the Share Receipt screen, encrypting the native Android notification spool with strict multi-user privacy isolation, and locking in Kotlin + Jest regression suites and release verification gates.

## Phases

**Phase Numbering:**
- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (1.1, 2.1): Urgent insertions (marked with INSERTED)

- [x] **Phase 1: Parser Hardening & Share Receipt UX** - Eliminate balance/reference amount misattribution in notification, SMS, and OCR parsers and add date + uncertainty controls to Share Receipt
- [x] **Phase 2: Encrypted Notification Spool & Multi-User Privacy** - Seal queued Android notifications with Android Keystore AES-256-GCM and enforce strict per-user spool ownership and OS reminder redaction
- [x] **Phase 3: Native Test Suite & Release Verification** - Add Kotlin JUnit coverage for `paisa-android`, synchronize developer/security docs, and pass full quality gates

## Phase Details

### Phase 1: Parser Hardening & Share Receipt UX
**Goal**: Payment notifications, bank SMS strings, and shared receipts accurately distinguish transaction amounts from balances and reference IDs, and users can verify/edit extracted receipt dates and uncertainty warnings before saving.
**Depends on**: Nothing (first phase)
**Requirements**: [PARS-01, PARS-02, PARS-03]
**UI hint**: yes
**Success Criteria** (what must be TRUE):
  1. Notification and SMS messages where `Avl Bal` / `Balance` appears before the transaction amount or where `INR`-prefixed reference/UTR strings appear always extract the actual transaction amount (or return `null` rather than a balance/UTR).
  2. Receipt/OCR parser prioritizes explicit payment verbs (`Paid`, `Received`, `Debited`, `Credited`) over balance/promo lines and flags multi-amount ambiguity or `pending`/`failed`/`reversed` statuses in confidence/metadata.
  3. `ShareReceiptScreen` renders an editable `DateField` prefilled from `parsed.localDate` (defaulting to today when absent), displays clear status/low-confidence warnings, and forwards the chosen date into `services.ingestion.ingestObservation`.
**Plans**: 2 plans

Plans:
- [x] 01-01: Harden receipt/OCR parser, add localDate ingestion support, and wire ShareReceiptScreen DateField & status/ambiguity banners
- [x] 01-02: Harden notification and bank SMS observation parsers against balance, UTR, and promotional cashback collisions

### Phase 2: Encrypted Notification Spool & Multi-User Privacy
**Goal**: Queued Android payment notifications are encrypted at rest with Android Keystore AES-256-GCM and isolated to a single designated local user, while OS reconciliation reminders never leak private account names on multi-user devices.
**Depends on**: Phase 1
**Requirements**: [SEC-01, SEC-02, SEC-03]
**UI hint**: yes
**Success Criteria** (what must be TRUE):
  1. `NotificationSpool.kt` stores queued notification entries encrypted with an Android Keystore `AES/GCM/NoPadding` key (no plaintext notification bodies or UTRs written to disk) and safely skips tampered or legacy unreadable entries.
  2. Notification spool capture/drain is bound to an explicit owner `userId` (configured in Collection settings / session sync) so another local user signing in on the same device receives zero spooled events and cannot acknowledge or delete the owner's queue.
  3. Whenever `auth.listUsers()` reports more than one local user on the device, `syncSchedule` automatically omits account names from Android daily reconciliation notifications across `HomeScreen` and reminder settings.
**Plans**: 2 plans

Plans:
- [x] 02-01: Encrypt NotificationSpool.kt with Android Keystore AES-256-GCM + ownerUserId AAD and expose native owner bridge
- [x] 02-02: Wire per-user spool ownership lifecycle and automatic multi-user OS reminder redaction with Jest tests

### Phase 3: Native Test Suite & Release Verification
**Goal**: `modules/paisa-android` has automated JUnit unit tests, developer/security documentation matches the live React Navigation and security implementation, and all repository verification checks pass cleanly.
**Depends on**: Phase 2
**Requirements**: [QUAL-01, QUAL-02]
**UI hint**: no
**Success Criteria** (what must be TRUE):
  1. JUnit tests under `modules/paisa-android/android/src/test/` verify allow-list/OTP filtering, AES-256-GCM spool seal/unseal round-trips, tamper rejection, and owner `userId` gating.
  2. `AGENTS.md`, `GEMINI.md`, and `docs/SECURITY_AUDIT.md` accurately document `@react-navigation/*` navigation and the hardened notification/reminder security posture without stale boilerplate conflicts.
  3. `npm test`, `npm run typecheck`, `npm run lint`, and `npx expo-doctor` (plus Gradle unit tests if local Android/JDK toolchain is configured) pass with zero errors.
**Plans**: 1 plan

Plans:
- [x] 03-01: Add NotificationSpoolTest.kt JUnit suite, align AGENTS.md/GEMINI.md/SECURITY_AUDIT.md, and pass release verification gates

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Parser Hardening & Share Receipt UX | 2/2 | Complete | 2026-12-03 |
| 2. Encrypted Notification Spool & Multi-User Privacy | 2/2 | Complete | 2026-12-03 |
| 3. Native Test Suite & Release Verification | 1/1 | Complete | 2026-12-03 |
