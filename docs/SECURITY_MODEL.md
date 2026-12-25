# Security Model

Status: **Proposed — awaiting approval** · Last updated: 2026-11-28

## 1. Threat model

| Protects against | Does **not** protect against [L] |
|---|---|
| Another local Paisa user on the same phone reading your data | A rooted/compromised device, malware with root, or a debugger attached to the app process |
| Someone with the unlocked phone opening Paisa while you are signed out | Someone using the phone while **you are signed in** with Remember Me (mitigated by auto-lock, §5) |
| Copying the app's files off the device (ADB backup, file extraction) | Shoulder-surfing and screen recording by the device owner |
| Brute-forcing a password through the UI | Offline brute-force of a weak password against a stolen vault plus registry (slowed by Argon2id, not prevented) |
| Accidental cross-user queries in code | Loss of both the password and the recovery key (data is unrecoverable by design) |

Local phone-number login is **not identity verification**. The phone number is a label the user types; it is never checked by OTP or a server. Two people could even register the same person's number on two phones. [L]

## 2. Keys

| Key | What it is | Where it lives |
|---|---|---|
| **DEK** (per user) | 32 random bytes (`expo-crypto`) used as the SQLCipher raw key of `vault_<userId>.db` | Never stored in plaintext. Stored wrapped (below) |
| **Password KEK** | `Argon2id(password, password_salt, params)` → 32 bytes | Derived on demand, then discarded |
| **Recovery KEK** | `Argon2id(recoveryCode, recovery_salt, params)` → 32 bytes | Derived on demand, then discarded |
| Wrapped DEKs | `AES-256-GCM(KEK, DEK)` = nonce‖ciphertext‖tag | `registry.users` (and inside backups) |
| **Session DEK copy** | The DEK, stored only when Remember Me is on | `expo-secure-store` item `paisa.dek.<userId>`. Encrypted by an Android Keystore key, not extractable |
| **Registry key** | 32 random bytes, SQLCipher key for `registry.db` | `expo-secure-store` item `paisa.registry.key` |

Notes:
- The password is verified by a successful GCM unwrap. Nothing that works as a password hash is stored outside the Argon2 boundary. [D]
- Changing the password re-wraps the **same DEK** with a new salt. The vault is not re-encrypted, so it is fast and cannot lose data.
- Argon2id params: calibrated once per device at sign-up by `calibrateKdf(target ≈ 700 ms)`, starting at m = 64 MiB, t = 3, p = 1. The floor is the OWASP minimum m = 19 MiB, t = 2, p = 1. Params are stored per user, so a later device or param change still verifies. [D]
- AES-GCM uses a 12-byte random nonce per wrap. Keys are only ever used to wrap 32-byte DEKs, so nonce reuse risk is negligible.

## 3. Sign-up

1. Validate phone (E.164, India default `+91`), name, and password policy: ≥ 8 chars, not all digits, not the phone number, not in a bundled top-10k common-password list.
2. Generate the DEK, `password_salt`, `recovery_salt`, and the **recovery code**: 128 random bits shown as 26 Crockford-Base32 characters in groups of 4/5 (e.g. `7KQ2-…`).
3. Derive both KEKs and wrap the DEK twice.
4. Create and migrate the vault, write `vault_meta`, seed categories.
5. Insert the `users` row in **one registry transaction**. If any step fails, delete the half-created vault file.
6. Show the recovery code once. The user must save it as a text file through the system folder picker, or re-type its 3rd group before continuing. If neither happens, the encrypted registry remembers only that the code is unsaved, and Paisa asks for the password and makes a new code at the next start. While the code shows, FLAG_SECURE is always on. The app never displays it again (regenerating one requires the password).

## 4. Sign-in, Remember Me, rate limiting

- Sign-in: look up by phone. If `locked_until > now` → `LockedOut` with a countdown. Otherwise derive the KEK and unwrap. On failure, `failed_attempts++`. On success, reset the counter.
- Delay schedule after consecutive failures: 1–4 → none; 5 → 30 s; 6 → 1 min; 7 → 5 min; 8 → 15 min; ≥ 9 → 1 h each. The lock lives in the registry, so restarting the app doesn't clear it. The message says how long to wait, also on the attempt that starts the lock. [L] An attacker with root can reset it; Argon2 cost is the real defence.
- Wrong recovery codes have their own counter with the same schedule, so a locked password never blocks recovery. Mistyped codes (wrong length or letters) are not counted.
- Unknown phone and wrong password give the **same** message ("Phone number or password is incorrect") and take similar time (a dummy Argon2 run for an unknown phone).
- **Remember Me on:** store the DEK copy in secure store, plus a `user_sessions` row with a 30-day expiry that slides on use. Launch: a valid session → unlock without the password.
- **Remember Me off:** the DEK is only in memory. Process death → sign-in required.
- Sign-out: wipe the DEK from memory, delete the secure-store item, revoke the session, close the vault.
- Fingerprint (later): the same secure-store item, re-saved with `requireAuthentication: true`. [X]

## 5. App lock and privacy

- Auto-lock: after 5 minutes in background (setting: 1/5/15/30 min) the app returns to a lock screen. With Remember Me the lock screen offers "Continue as <name>" (one tap, P1; fingerprint later). Without it, password. [D]
- Privacy mode hides all amounts (`₹ ••••`) across the app. It is toggled from Home and persisted per user.
- Hide app content in Recents (FLAG_SECURE) is a setting, **off by default**; screenshots are also blocked while it is on. It is always on while a recovery code shows. [D, P2 native toggle; documented in Settings]
- Capture files on this phone: the `.seen` file beside each profile's queue holds only SHA-256 ids of caught events and is deleted with the profile. `paisa_capture_sources.txt` holds only which sources are on. Amounts used to pair two announcements of one payment are removed once older than 2 minutes, at the next capture or next queue read, and on profile deletion.
- Logs: the logger redacts amounts, phone numbers, references and raw evidence text. No analytics or crash SDKs that send data off device. [D]

## 6. Recovery (offline) [R]

| Situation | Outcome |
|---|---|
| Forgot password, has recovery code | Password recovery → enter the phone and recovery code → unwrap the DEK with the recovery KEK → set a new password (re-wrap) → signed in. The recovery code stays valid (optional regeneration, P2) |
| Forgot password, signed in with Remember Me | Settings → Security → Change password needs the current password **or** the recovery code. (The Remember Me DEK alone is not accepted for a password change, so a borrowed unlocked phone cannot take over the account.) |
| Lost both password and recovery code, no active session | **Encrypted data cannot be decrypted.** In Forgot Password → *Lost recovery code*, typing `ERASE` permanently deletes only that phone number's locked vault file and creates a fresh encrypted space + new recovery code (other local users on the phone are untouched) |
| New phone / reinstall | Restore from a backup file (§7) with that backup's password or recovery code |

## 7. Backups [R, P2 implementation; format fixed now]

- File `paisa-<name>-<YYYYMMDD-HHmm>.paisabackup`, written where the user picks through the Android Storage Access Framework. Paisa has no cloud; the user is responsible for copying it off the phone. [L]
- Layout: `MAGIC "PAISABK1"` ‖ `uint32 headerLength` ‖ header JSON (format version, schema version, app version, created_at, display name, kdf params, salts, `dek_wrapped_by_password`, `dek_wrapped_by_recovery`, payload sha256) ‖ payload = a consistent copy of the encrypted vault (SQLCipher `sqlcipher_export` into a keyed attached DB; [verify at P2]).
- The payload stays encrypted with the DEK. Restore needs the password or recovery code **that was valid when the backup was made**. A later password change does not change old backups (documented in the Backup screen).
- Restore never overwrites silently: it creates a new local user, or replaces an existing one after an explicit confirmation that names what will be lost.

## 8. Android platform settings

- `android:allowBackup="false"` (Expo `android.allowBackup: false`). Keystore-bound data cannot move to another device anyway, and auto-backup would copy vault files to Google Drive.
- No `INTERNET` permission is strictly required at runtime. Expo dev builds add it for Metro. [verify at M0 whether a release build can remove it via config plugin; target: release build has no INTERNET permission, so the app is provably offline] [D]
- No SMS, call log, contacts or location permissions in Phase 1. [R]
- Release builds: R8/minify on, no debuggable flag, signing key kept outside the repo.

## 9. User isolation summary

1. Separate vault files, each encrypted with that user's DEK.
2. The DEK is reachable only through that user's password, recovery code or their own Remember Me secure-store item.
3. `vault_meta.user_id` is checked on open (detects a wrong file mapping).
4. Use cases are built per vault (`container.forVault`). No vault API accepts a user ID.
5. Switching user closes the current vault and clears all view-model caches and Zustand stores before showing the next user.
6. The account-switcher shows display names and masked phones (`+91 ••••• •3210`) only, never balances.

## 10. Security tests

Argon2id KAT vectors (RFC 9106 test vectors) through the Kotlin module · wrap/unwrap round-trip and tamper → null · wrong-password lockout schedule · uniform error message · vault bytes are not plaintext SQLite · a wrong key cannot open · `cipher_version` check fails closed in a build without SQLCipher · user A's DEK cannot open B's vault · sign-out removes the secure-store item · switching user clears stores (component test) · the logger redacts sensitive fields.
