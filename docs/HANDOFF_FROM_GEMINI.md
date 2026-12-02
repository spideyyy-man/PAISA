# Handoff note for Claude (from Gemini, 2026-11-30)

## State found
- typecheck clean, lint 0 errors, Jest 113/113 passing (11 suites).
- Removed one unused `eslint-disable` in `src/application/__tests__/performance.test.ts`.
- Original Claude session transcript for this project could not be located; this note is based on docs/ and the roadmap.

## Owner decisions (2026-11-30)
1. **Toolchain:** install locally (JDK 17 + Android SDK command-line tools). Gemini is doing this now (M0).
2. **Distribution:** **private APK** (no Google Play). SMS/notification path decision follows from this: no Play SMS declaration needed.
3. **Forgot password:** the owner wants recovery by *creating another account with the same phone number*, with the data tied to the phone number.
   - **Conflict:** D-005/D-006 make each vault cryptographically bound to password/recovery code. Phone-number-based recovery would need a key path that does not depend on the password, which weakens the "no plaintext key at rest" model.
   - **Not implemented yet.** Needs a design decision (e.g. phone number as a vault identifier plus an on-device re-wrap flow) before code. Update D-005/D-006 and SECURITY_MODEL.md when settled.

## In progress
- M0: JDK 17 (Microsoft OpenJDK), Android SDK, then `npx expo run:android` / release APK build.
- Node is 22.12.0; Expo wants >= 22.13.0.

Do not duplicate M0 work; check this file and `git`/file timestamps first.

## Added 2026-11-30 15:41 - SMS verification for forgot password
Owner wants: forgot password -> verify by SMS code to the phone number -> create/restore account tied to that phone number.
- SMS **sending** needs an external provider (e.g. MSG91/Twilio) plus a small backend to hold the provider secret, issue/verify OTPs and rate-limit. The app is local-first with no backend today, and the provider key must never ship inside the APK.
- Because data is encrypted per user, an OTP alone cannot decrypt a vault. It needs either (a) a server-held escrow of the wrapped DEK released after OTP success, or (b) accepting that recovery creates a fresh empty vault. Owner must choose; (a) weakens D-005/D-006.
- Reading incoming SMS in the app is NOT needed and stays blocked (private APK, no SMS permission).
- Not started. Order of work: M0 toolchain and first APK build first, then this design (ADR in DECISION_LOG.md) once provider and escrow choice are made.

## Decision 2026-11-30 15:43 - OTP channel
Owner: use a free SMS option if one exists, otherwise email OTP via Resend.
- SMS in India is not realistically free: TRAI DLT registration is mandatory for OTP SMS, Twilio trial only texts verified numbers, Firebase phone auth SMS needs the paid Blaze plan beyond a tiny quota.
- **Chosen: email OTP via Resend** (free tier ~3,000 emails/month, 100/day). Caveat: Resend only sends to arbitrary recipients from a verified domain; without one it can only send to the account owner's own address (fine for testing).
- Needs a tiny backend (e.g. Cloudflare Worker / Vercel function) holding RESEND_API_KEY; the key must never be in the APK. OTP: 6 digits, hashed, 10 min expiry, 5 attempts, rate-limited.
- Phone number stays the account identifier; email is the recovery channel (collected at sign-up, verified once).
- Recovery still creates the "restore vs fresh vault" question (escrow weakens D-005/D-006). Default until the owner says otherwise: email OTP proves identity, then the user creates a new password and a fresh vault; old data is only restorable from a backup file or recovery code.

## Final Release Update (2026-12-01)
- **Owner confirmed offline `ERASE` reset (D-031):** Keeps Paisa 100% offline with zero server/escrow. Implemented `auth.resetForgottenUser` (`confirmPhrase: 'ERASE'`) and wired `PasswordRecoveryScreen` (*Have recovery code* / *Lost recovery code* + link to `.paisabackup` restore).
- **Phase 2 W1–W6 UI completed (D-032):** Wired `ImportStatementScreen`, `UnmatchedReviewScreen`, `DuplicateReviewScreen`, `ReconcileScreen`, `TransactionDetailsScreen` evidence unlinking, `BackupScreen`, `RestoreScreen`, `DeleteDataScreen`, `RecoveryCodeScreen` regeneration, `SecurityScreen` screenshot/Recents blocking (`FLAG_SECURE`), and `AnalyticsScreen` (`LineChart`, custom date range, vs-previous-period delta, *View as list* toggle).
