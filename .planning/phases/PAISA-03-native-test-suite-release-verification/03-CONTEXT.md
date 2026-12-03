# Phase 3: Native Test Suite & Release Verification - Context

**Gathered:** 2026-12-03
**Status:** Ready for planning

<domain>
## Phase Boundary

Add pure-JVM Kotlin JUnit unit tests for `modules/paisa-android` (`NotificationSpoolTest.kt`) covering package allow-list/OTP filtering, AES-256-GCM encryption/decryption round-trips, zero plaintext on disk, tamper rejection, legacy plaintext cleanup, and owner `userId` isolation (`QUAL-01`); synchronize `AGENTS.md`, `GEMINI.md`, and `docs/SECURITY_AUDIT.md` with the `@react-navigation/*` architecture and hardened notification/reminder security posture; and pass all repository verification checks (`npm test`, `npm run typecheck`, `npm run lint`, `npx expo-doctor`, and Gradle JUnit tests if JDK/Android SDK is available) (`QUAL-02`).

</domain>

<decisions>
## Implementation Decisions

### Decided autonomously
- [Pure JVM Native Testing] Q: 'How should NotificationSpoolTest.kt run fast and deterministically without an Android device?' → Selected: 'Exercise NotificationSpoolStore directly with TemporaryFolder / createTempDirectory and SecretKeySpec(ByteArray(32), "AES") alongside NotificationSpool.shouldCapture / computeEventId' — Matches modules/paisa-crypto/PaisaCryptoTest.kt pure-JVM JUnit pattern
- [Documentation Synchronization] Q: 'Which stale statements in AGENTS.md, GEMINI.md, and docs/SECURITY_AUDIT.md must be updated?' → Selected: 'Replace Expo Router boilerplate in AGENTS.md with Paisa React Navigation v7 conventions (src/app/navigation/RootNavigator.tsx), update docs/SECURITY_AUDIT.md and AboutScreen copy if needed to reflect encrypted notification spool + multi-user isolation, and sync GEMINI.md' — Resolves CONCERNS.md #5 and QUAL-02

</decisions>
