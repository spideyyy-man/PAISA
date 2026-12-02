# Security Audit

- **Encryption:** Per-user SQLCipher vaults keyed by a 32-byte DEK wrapped with Argon2id (password & recovery code). Registry key and remembered DEK stored in Android Keystore via `expo-secure-store`.
- **Fail-Closed:** Missing Keystore key or wrong password never falls back to plaintext (`authService.ts`).
- **User Isolation:** Each local user has an isolated encrypted `.db` file checked by `assertVaultOwner(db, userId)`.
- **No Banking Secrets:** Paisa never requests or stores internet banking passwords, UPI PINs, OTPs, or card PINs.
