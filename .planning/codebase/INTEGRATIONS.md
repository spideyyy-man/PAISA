---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# External Integrations & Device Boundaries

**Analysis Date:** 2026-12-02

## Overview

Paisa is an intentionally **100% offline, zero-backend** local-first Android application (`docs/PRODUCT_REQUIREMENTS.md`, `docs/SECURITY_MODEL.md`). It makes **no runtime HTTP/cloud API calls**, embeds no analytics or crash-reporting SDKs, and stores all financial data inside per-user SQLCipher databases on the device. All integrations are local Android OS, hardware security, or file-format boundaries.

## Databases & Local Persistence

**SQLCipher Encrypted SQLite (`expo-sqlite`):**
- Configured via `["expo-sqlite", { "useSQLCipher": true }]` in `app.json`
- Adapter: `src/platform/expoPlatform.ts` (`expoDatabaseOpener`) runs `PRAGMA key = "x'...'"` immediately upon opening, followed by `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL`
- **Device Registry DB (`registry.db`):** Stores local user profiles, Argon2id salts/parameters, wrapped DEKs, Remember Me session metadata, and `device_settings` (`src/data/db/migrations/registry.ts`, `src/data/repositories/registryRepositories.ts`)
- **Per-User Vault DB (`vault_<userId>.db`):** Physically separate SQLCipher database per local user (`src/security/authService.ts`), migrated via `src/data/db/migrations/vault.ts` (currently v1–v3)
- **Node Test Substitute (`better-sqlite3`):** `test/sqliteNode.ts` implements `SqlExecutor` over in-memory/temp `better-sqlite3` databases so repository and use-case tests execute real SQLite `STRICT` queries and migrations in Jest

## Hardware Security & Cryptography

**Android Keystore (`expo-secure-store`):**
- Adapter: `src/platform/expoPlatform.ts` (`expoSecureStore`)
- Stores `paisa.registry.key` (hex-encoded 32-byte key for `registry.db`) and optional Remember Me keys `paisa.dek.<userId>` (`src/security/authService.ts`)
- Detects Keystore wipe while vault files exist and fails closed without overwriting encrypted user vaults (`src/security/authService.ts`)

**Native Kotlin Crypto (`modules/paisa-crypto`):**
- Bridge: `modules/paisa-crypto/index.ts` -> `PaisaCryptoModule.kt` -> `PaisaCrypto.kt`
- Argon2id key derivation (`org.bouncycastle:bcprov-jdk18on:1.80`) with device calibration (`calibrate(700)`) and OWASP minimum floor (`m = 19456 KiB, t = 2, p = 1`)
- AES-256-GCM authenticated key wrapping/unwrapping (`javax.crypto.Cipher`, 12-byte random nonce, 128-bit auth tag) for DEKs and `.paisabackup` archives
- Node test double: `test/platformNode.ts` substitutes `node:crypto` `scryptSync` + `aes-256-gcm` for fast unit/integration tests

## Android OS Integrations (`modules/paisa-android`)

**Payment Notification Listener (`PaisaNotificationListenerService.kt` + `NotificationSpool.kt`):**
- Android `NotificationListenerService` bound with `BIND_NOTIFICATION_LISTENER_SERVICE` (`modules/paisa-android/android/src/main/AndroidManifest.xml`)
- Filters notifications strictly to an allow-list of 14 Indian payment and bank packages (Google Pay, PhonePe, Paytm, FamApp, BHIM, WhatsApp, Amazon Pay, SBI, HDFC, ICICI, Axis, Kotak, IDFC FIRST) in `NotificationSpool.kt`
- Rejects OTP/MPIN/CVV messages (`OTP_OR_PRIVATE_REGEX`) and non-financial chat messages (`CURRENCY_OR_TX_REGEX`), spools events to `paisa_notification_spool.jsonl`, and drains idempotently into `services.ingestion.ingestObservation` via `src/application/use-cases/reminders.ts`

**Share-to-Paisa Receipt & On-Device OCR (`ShareIntentStore.kt` + ML Kit):**
- Receives shared payment text or receipt screenshots (`text/plain`, `image/*` up to 10 MB) validated by `src/domain/connectivity/receiptParser.ts`
- Runs **on-device** Latin OCR via `com.google.mlkit:text-recognition:16.0.1` (`recognizeTextFromImage` in `PaisaAndroidModule.kt`) — no image leaves the device
- Surfaces extracted fields in `src/features/collection/ShareReceiptScreen.tsx` for human confirmation before posting

**Daily Reconciliation Reminders (`ReconcileReminderWorker.kt` + `ReconcileBootReceiver`):**
- Uses AndroidX `WorkManager` (`OneTimeWorkRequestBuilder`) to post local notifications at the user's configured daily reminder time (default 21:00)
- Reschedules across `BOOT_COMPLETED`, `TIMEZONE_CHANGED`, and `TIME_SET` broadcasts (`modules/paisa-android/android/src/main/AndroidManifest.xml`)
- Falls back to an in-app banner on `HomeScreen.tsx` when `POST_NOTIFICATIONS` is disabled

**Screen Capture Protection (`expo-screen-capture`):**
- Adapter: `src/platform/expoFiles.ts` (`expoScreenSecurity`) toggles Android `FLAG_SECURE` per user preference (`block_screenshots` in `src/app/sessionController.ts`)

## File Import / Export Boundaries

**Encrypted `.paisabackup` Archives:**
- Format defined in `src/security/backupFormat.ts` and snapshot serializer in `src/data/db/vaultSnapshot.ts`
- Exported via Android Storage Access Framework (`FileSystem.StorageAccessFramework` in `src/platform/expoFiles.ts`) and imported via `expo-document-picker`

**CSV Bank Statements:**
- Picked via `expo-document-picker` (`src/platform/expoFiles.ts`), parsed via `papaparse` (`src/application/use-cases/imports.ts`), scored for duplicate/evidence matching (`src/domain/matching/matchScore.ts`), and committed atomically per unit of work

## Explicitly Excluded / Gated External Services

- **RBI Account Aggregator (AA):** Modeled as a port/consent state (`bank_consents` table and `src/application/use-cases/connectivity.ts`), but live network AA FIP fetching is unavailable without an RBI-regulated AA/FIU entity (`docs/ACCOUNT_CONNECTIVITY_ARCHITECTURE.md`, `docs/INTEGRATION_LIMITATIONS.md`)
- **Direct SMS Reading (`READ_SMS` / `RECEIVE_SMS`):** Explicitly blocked in `app.json`; SMS parser (`parseBankSmsObservation` in `src/domain/connectivity/observationParsers.ts`) is pure domain code only (`docs/INTEGRATION_LIMITATIONS.md`)
- **Outbound Email / Resend (`docs/RESEND_EMAIL_REMINDERS.md`, `docs/HANDOFF_FROM_GEMINI.md`):** Documented as an optional external pattern never bundled in the APK; password recovery uses offline recovery codes or confirmed `ERASE` vault reset (`D-031`)

---

*Integrations analysis: 2026-12-02*
*Update when native modules, OS permissions, or external boundaries change*
