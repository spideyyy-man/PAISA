# Security Audit

Last verified: 2026-12-03 (`v1.1 Security Hardening & Release Readiness`)

- **Vault & Registry Encryption:** Per-user SQLCipher vaults (`vault_<userId>.db`) keyed by a 32-byte DEK wrapped with Argon2id (password & Crockford Base32 recovery code) and AES-256-GCM (`modules/paisa-crypto`). Device `registry.db` key and optional Remember Me DEKs are stored in Android Keystore via `expo-secure-store`.
- **Fail-Closed Storage:** Missing Keystore key, tampered ciphertext, or wrong password never falls back to plaintext (`src/security/authService.ts`, `src/security/backupFormat.ts`).
- **Encrypted Notification Spool (`SEC-01`):** Optional Android `NotificationListenerService` payment alerts (`modules/paisa-android/.../NotificationSpool.kt`) are encrypted at rest in `paisa_notification_spool.enc` using an `AndroidKeyStore` 256-bit `AES/GCM/NoPadding` key with `ownerUserId` bound as GCM AAD. Legacy plaintext `.jsonl` files are automatically purged, and OTP/CVV/MPIN/UPI-PIN messages and non-financial chats are rejected before spooling.
- **Strict Multi-User Isolation (`SEC-02`, `SEC-03`):**
  - Each local user has a physically separate SQLCipher `.db` file verified on open via `assertVaultOwner(db, userId)`.
  - Device notification spool capture, drain, and acknowledgement are bound to a single designated local `ownerUserId`; other local profiles cannot hijack, read, or acknowledge the owner's queue, and deleting or `ERASE`-resetting the owner wipes the binding and spool.
  - Android daily reconciliation notifications (`src/application/use-cases/reminders.ts`) automatically omit private account names whenever `auth.listUsers()` reports more than one local user on the device.
- **Parser & Share Hardening (`PARS-01`, `PARS-02`, `PARS-03`):** Notification, SMS, and OCR/Share parsers strip balance/credit-limit/UTR/promo spans before extracting integer `Paise` amounts, flag multi-amount ambiguity, preserve `pending`/`failed`/`reversed` statuses without mutating confirmed ledger balances, and require user confirmation on `ShareReceiptScreen`.
- **No Banking Secrets or Unnecessary Permissions:** Paisa never requests or stores internet banking passwords, UPI PINs, OTPs, or card PINs, and blocks `READ_SMS`, `RECEIVE_SMS`, `READ_CONTACTS`, `READ_CALL_LOG`, `ACCESS_FINE_LOCATION`, `RECORD_AUDIO`, and `CAMERA` in `app.json`.
