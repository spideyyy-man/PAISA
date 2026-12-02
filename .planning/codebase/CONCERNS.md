---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# Codebase Concerns, Security Findings & Technical Debt

**Analysis Date:** 2026-12-02

## High-Priority Security & Multi-User Isolation Gaps

These four unfinished security/correctness items were identified during the security audit and prior hardening session (`docs/SECURITY_MODEL.md` vs live code in `modules/paisa-android/` and `src/`):

1. **Plaintext Notification Spool on Disk (`modules/paisa-android/android/src/main/java/expo/modules/paisaandroid/NotificationSpool.kt`):**
   - **Issue:** `NotificationSpool.append()` writes captured payment notification titles, bodies, amounts, and UTRs in **plaintext UTF-8 JSONL** (`paisa_notification_spool.jsonl`) inside `context.filesDir`.
   - **Impact:** Violates Paisa's core "no plaintext financial data at rest" guarantee (`docs/PRODUCT_REQUIREMENTS.md` §3, `docs/SECURITY_MODEL.md`) on rooted devices or physical filesystem extractions before the spool is drained.
   - **Fix Direction:** Encrypt spool records with an Android Keystore-backed `AES/GCM/NoPadding` secret key (`AndroidKeyStore`) so queued notifications are sealed at rest before vault ingestion.

2. **Cross-User Notification Spool Leakage (`modules/paisa-android/.../NotificationSpool.kt`, `src/application/use-cases/reminders.ts`, `src/features/home/HomeScreen.tsx`):**
   - **Issue:** Paisa supports 2–3 independent local users on one phone (`docs/PRODUCT_REQUIREMENTS.md` §1), yet `NotificationSpool` has **no owner `userId` binding**. Whichever local user opens `HomeScreen` (`services.reminders.drainNativeNotifications` at `src/features/home/HomeScreen.tsx` line 42) drains and acknowledges all spooled OS payment notifications into *their* vault.
   - **Impact:** Breaks multi-user financial data isolation — User B signing in on a shared device can inadvertently ingest User A's payment notifications.
   - **Fix Direction:** Explicitly bind notification capture/drain to a single designated device notification owner (`userId`) recorded in native storage / registry, refusing to drain or acknowledge events for non-owner sessions.

3. **Multi-User Account Name Leak in Daily Reconciliation OS Notifications (`src/features/home/HomeScreen.tsx`, `src/features/settings/PreferencesAboutScreens.tsx`, `src/application/use-cases/reminders.ts`):**
   - **Issue:** `reminderUseCases.syncSchedule(opts?: { isMultiUserDevice?: boolean })` (`src/application/use-cases/reminders.ts` lines 62–68) supports redacting account names when `isMultiUserDevice` is `true`, **but callers (`src/features/home/HomeScreen.tsx` line 43 and settings toggles) invoke `syncSchedule()` with no arguments**.
   - **Impact:** On a multi-user device, OS lock-screen/shade reminders still name private accounts (`"Check HDFC Savings against today's balance"`), leaking one user's account names to another user holding the phone.
   - **Fix Direction:** Query local user count from `auth.listUsers()` (or pass multi-user flag from `sessionController` / `VaultContext`) so `isMultiUserDevice` is automatically enforced whenever more than one local profile exists on the device.

4. **Parser Amount Misattribution & Share Receipt UX Gaps (`src/domain/connectivity/observationParsers.ts`, `src/domain/connectivity/receiptParser.ts`, `src/features/collection/ShareReceiptScreen.tsx`):**
   - **Issue A (Parser regex collisions):** Both `observationParsers.ts` (line 23) and `receiptParser.ts` (line 57) use a naive first-match `AMOUNT_RE = /(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i`. When a bank message leads with `"Avl Bal: ₹45,210.00 ... Paid ₹250.00"`, promotional cashback text, or alphanumeric reference strings starting with `INR` + digits (`INR000012345678`), the parser can misread a balance or reference number as the transaction amount.
   - **Issue B (`ShareReceiptScreen` date & uncertainty handling):** `parseReceiptText` extracts `localDate` and `status`, yet `src/features/collection/ShareReceiptScreen.tsx` neither displays/edits the extracted `DateField` nor passes `occurredAt` / `localDate` to `services.ingestion.ingestObservation` (defaulting old shared receipts to today's timestamp), and does not surface explicit conflict/uncertainty warnings when status is failed/pending or multiple amounts appear.

## Architectural & Operational Concerns

5. **Navigation Convention Mismatch in `AGENTS.md` vs Codebase (`AGENTS.md` vs `src/app/navigation/`):**
   - `AGENTS.md` contains the boilerplate Expo template note mentioning Expo Router (`expo-router`), whereas Paisa intentionally uses `@react-navigation/native-stack` and `@react-navigation/bottom-tabs` in `src/app/navigation/RootNavigator.tsx` per `docs/NAVIGATION_SPEC.md` and `docs/ARCHITECTURE.md` (`expo-router` is not installed in `package.json`). Future agents must follow `@react-navigation/*` in `src/app/navigation/` unless a deliberate migration is requested.

6. **Missing Native Unit Tests for `modules/paisa-android`:**
   - While `modules/paisa-crypto` has JUnit coverage (`PaisaCryptoTest.kt`), `modules/paisa-android` (`NotificationSpool.kt`, `ShareIntentStore.kt`, `ReconcileReminderWorker.kt`) has no Kotlin JUnit test suite yet.

7. **Device Build & E2E Verification Gate (`W8` in `docs/PHASE_2_ROADMAP.md`):**
   - Jest tests exercise SQLite via `better-sqlite3` and crypto via `scrypt` in Node (`test/`), which validates SQL and domain logic thoroughly, but end-to-end verification of SQLCipher encryption, ML Kit OCR (`recognizeTextFromImage`), `NotificationListenerService`, and `WorkManager` reminders still requires an Android dev/release APK run on an emulator or physical device.

8. **Node Version Advisory (`docs/HANDOFF_FROM_GEMINI.md`):**
   - Expo SDK 58 packages prefer Node `>= 22.13.0` while workstation runs `22.12.0` (warnings only; builds and Jest pass).

---

*Concerns analysis: 2026-12-02*
*Update as security findings and technical debt items are resolved*
