---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# Codebase Concerns, Security Findings & Technical Debt

**Analysis Date:** 2026-12-02

## Resolved in v1.1 Security Hardening & Release Readiness (2026-12-03)

The four security/parser audit items and native test/documentation gaps identified at onboarding have been resolved:

1. **Notification Spool Encrypted at Rest (`SEC-01` — Resolved):** `NotificationSpool.kt` now seals queued notifications with an `AndroidKeyStore` 256-bit `AES/GCM/NoPadding` key (`paisa_notification_spool.enc` with `ownerUserId` AAD) and purges any legacy plaintext `.jsonl` file.
2. **Per-User Notification Spool Ownership (`SEC-02` — Resolved):** `NotificationSpool`, `PaisaAndroidModule`, `catalog.ts`, `reminders.ts`, `sessionController.ts`, and `CollectionScreen.tsx` bind capture/drain/acknowledge to a single designated `ownerUserId` and wipe ownership on profile deletion or `ERASE` reset.
3. **Multi-User Reconciliation Reminder Redaction (`SEC-03` — Resolved):** `reminders.ts`, `sessionController.ts`, `HomeScreen.tsx`, and `PreferencesAboutScreens.tsx` automatically omit private account names from OS notifications whenever `auth.listUsers().length > 1`.
4. **Parser Disambiguation & `ShareReceiptScreen` Date/Status Controls (`PARS-01`–`PARS-03` — Resolved):** `observationParsers.ts` and `receiptParser.ts` strip balance, UTR, and promotional spans before integer `Paise` extraction, flag `ambiguousAmount`, preserve `pending`/`failed`/`reversed` statuses, and wire `DateField` + `01-UI-SPEC.md` banners in `ShareReceiptScreen.tsx`.
5. **Navigation Docs & `paisa-android` JUnit Suite (`QUAL-01`, `QUAL-02` — Resolved):** `AGENTS.md` documents `@react-navigation/*` v7 accurately and `NotificationSpoolTest.kt` covers allow-list/OTP filtering, AES-GCM encryption, tamper rejection, and owner isolation.

## Remaining Operational Notes

7. **Device Build & E2E Verification Gate (`W8` in `docs/PHASE_2_ROADMAP.md`):**
   - Jest tests exercise SQLite via `better-sqlite3` and crypto via `scrypt` in Node (`test/`), which validates SQL and domain logic thoroughly, but end-to-end verification of SQLCipher encryption, ML Kit OCR (`recognizeTextFromImage`), `NotificationListenerService`, and `WorkManager` reminders still requires an Android dev/release APK run on an emulator or physical device.

8. **Node Version Advisory (`docs/HANDOFF_FROM_GEMINI.md`):**
   - Expo SDK 58 packages prefer Node `>= 22.13.0` while workstation runs `22.12.0` (warnings only; builds and Jest pass).

---

*Concerns analysis: 2026-12-02*
*Update as security findings and technical debt items are resolved*
