# Requirements: Paisa

**Defined:** 2026-12-02
**Core Value:** Financial correctness and cryptographic per-user data isolation at rest — balances must never be invented or misattributed, and one local user must never see or ingest another user's financial data.

## v1 Requirements

Active requirements for the **v1.1 Security Hardening & Release Readiness** milestone on the onboarded Paisa codebase.

### Parser Accuracy & Share Receipt UX

- [x] **PARS-01**: Notification and SMS parsers (`src/domain/connectivity/observationParsers.ts`) extract the true transaction amount even when `Avl Bal` / `Balance` precedes the transaction amount, when promotional cashback text is present, or when alphanumeric `INR`-prefixed reference/UTR tokens appear
- [x] **PARS-02**: Receipt/OCR parser (`src/domain/connectivity/receiptParser.ts`) avoids matching reference IDs or balances as the primary transaction amount and surfaces explicit uncertainty/conflict flags when multiple candidate amounts or non-completed statuses (`pending`, `failed`, `reversed`) are detected
- [x] **PARS-03**: `ShareReceiptScreen` (`src/features/collection/ShareReceiptScreen.tsx`) displays and allows editing the extracted `LocalDate` (`DateField`), warns clearly on low-confidence or non-completed statuses, and passes the confirmed date (`localDate` / `occurredAt`) into `services.ingestion.ingestObservation`

### Notification Spool Encryption & Multi-User Isolation

- [x] **SEC-01**: `NotificationSpool.kt` (`modules/paisa-android`) encrypts queued notification records at rest using an Android Keystore `AES/GCM/NoPadding` 256-bit key instead of plaintext UTF-8 JSONL, failing closed or safely discarding unreadable legacy/tampered lines without crashing
- [x] **SEC-02**: Notification spool capture and drain enforce explicit single-user ownership (`userId`) on the device so signing in as a second local user never drains, displays, or acknowledges notifications belonging to another local user
- [x] **SEC-03**: Daily reconciliation OS notifications (`src/application/use-cases/reminders.ts`, `src/features/home/HomeScreen.tsx`, and reminder settings) automatically detect when `>1` local user exists on the device and omit private account names from OS notification text

### Native Test Coverage & Release Verification

- [x] **QUAL-01**: `modules/paisa-android` includes Kotlin JUnit unit tests covering `NotificationSpool` allow-list/OTP filtering, AES-GCM encryption/decryption round-trips, tamper handling, and owner `userId` isolation, alongside Jest integration tests for parser hardening and multi-user reminder redaction
- [x] **QUAL-02**: Project documentation (`AGENTS.md`, `GEMINI.md`, `docs/SECURITY_AUDIT.md`) accurately reflects `@react-navigation/*` routing and the hardened spool/privacy architecture, and all automated verification gates (`npm test`, `npm run typecheck`, `npm run lint`, `npx expo-doctor`) pass with zero errors

## v2 Requirements

Deferred to future milestones. Tracked here so they are not lost.

### Biometrics & Extended Automation

- **BIO-01**: Optional biometric / fingerprint unlock for Remember Me sessions via `expo-secure-store` `requireAuthentication`
- **E2E-01**: Automated Maestro / Android emulator E2E test flows covering onboarding, CSV import, share-to-Paisa OCR, user switching, and `.paisabackup` round-trip (`W8`)
- **PDF-01**: On-device password-protected bank PDF statement parsing

## Out of Scope

Explicitly excluded to preserve Paisa's offline security model and scope boundaries.

| Feature | Reason |
|---------|--------|
| Cloud sync or remote auth/key escrow | Breaks 100% offline zero-escrow guarantee (`D-005`, `D-006`, `D-031`) |
| Shared/family multi-user ledgers | Local profiles on one device are strictly isolated by product contract |
| Direct `READ_SMS` / `RECEIVE_SMS` permissions | Blocked in `app.json`; notifications + CSV + Share Receipt cover collection safely |
| Live RBI Account Aggregator network client | Requires regulated AA/FIU entity credentials |
| Floating-point currency arithmetic | All INR math must remain integer `Paise` |

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| PARS-01 | Phase 1 | Complete |
| PARS-02 | Phase 1 | Complete |
| PARS-03 | Phase 1 | Complete |
| SEC-01 | Phase 2 | Complete |
| SEC-02 | Phase 2 | Complete |
| SEC-03 | Phase 2 | Complete |
| QUAL-01 | Phase 3 | Complete |
| QUAL-02 | Phase 3 | Complete |

**Coverage:**
- v1 requirements: 8 total
- Mapped to phases: 8
- Unmapped: 0 ✓

---
*Requirements defined: 2026-12-02*
*Last updated: 2026-12-02 after GSD brownfield onboarding*
