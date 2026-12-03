# Phase 2: Encrypted Notification Spool & Multi-User Privacy - Context

**Gathered:** 2026-12-03
**Status:** Ready for planning

<domain>
## Phase Boundary

Eliminate plaintext notification spool storage on disk by encrypting queued Android payment notifications in `NotificationSpool.kt` with an Android Keystore `AES/GCM/NoPadding` 256-bit key (`SEC-01`), bind notification capture/drain/acknowledge to a single designated local `userId` so another local user on the same phone never ingests or clears the owner's queue (`SEC-02`), and automatically redact private account names from Android daily reconciliation OS notifications whenever more than one local user exists on the device (`SEC-03`).

</domain>

<decisions>
## Implementation Decisions

### Decided autonomously
- [Spool Encryption Format & Testability] Q: 'How should NotificationSpool.kt seal records with Android Keystore AES-256-GCM while remaining unit-testable on the JVM?' → Selected: 'Extract pure-JVM NotificationSpoolStore(dir: File, keyProvider: () -> SecretKey) using Cipher AES/GCM/NoPadding (cipher-generated 12-byte IV + 128-bit tag + ownerUserId AAD, hex-encoded lines in paisa_notification_spool.enc, deleting any legacy plaintext .jsonl file), backed in production by AndroidKeyStore alias paisa.notification.spool.aes256.v1' — Satisfies Android Keystore randomized-IV enforcement and enables deterministic JUnit tests without Robolectric
- [Spool Owner Binding] Q: 'Where should the device notification owner userId be stored and enforced?' → Selected: 'Persist owner userId natively in NotificationSpoolStore (paisa_notification_owner.txt), drop incoming NotificationListenerService events when no owner is set, require matching userId on drainNotificationSpool(userId) and acknowledgeNotificationSpool(userId, eventIds), bind/unbind owner via CollectionScreen + sessionController cleanup on user delete/reset' — Enforces isolation both in native storage (including AES-GCM AAD) and JS session orchestration
- [Multi-User Reminder Redaction] Q: 'How should syncSchedule know whether >1 local user exists on the device?' → Selected: 'Check auth.listUsers().length > 1 via VaultContext.isMultiUserDevice provider and screen callers (HomeScreen, PreferencesScreen), defaulting opts?.isMultiUserDevice ?? resolvedMultiUser so OS notifications omit account names whenever multiple profiles exist' — Covers both full boot/enterVault sessions and component-level renders without changing SQLite schemas

### the agent's Discretion
None — all security invariants and multi-user rules are directly specified by `SEC-01`, `SEC-02`, `SEC-03`, and `docs/SECURITY_MODEL.md`.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `PaisaCrypto.kt` (`modules/paisa-crypto/.../PaisaCrypto.kt`): Establishes pure-JVM `AES/GCM/NoPadding` `GCMParameterSpec(128, ...)` pattern for JUnit testability
- `reminderUseCases.syncSchedule` (`src/application/use-cases/reminders.ts`): Already accepts `opts?: { isMultiUserDevice?: boolean }` and formats generic `'Open Paisa to reconcile your accounts for today.'` when `true`
- `auth.listUsers()` (`src/security/authService.ts`): Returns all local users registered in `registry.db` without opening any user's vault

### Integration Points
- `modules/paisa-android/android/src/main/java/expo/modules/paisaandroid/NotificationSpool.kt`
- `modules/paisa-android/android/src/main/java/expo/modules/paisaandroid/PaisaNotificationListenerService.kt`
- `modules/paisa-android/android/src/main/java/expo/modules/paisaandroid/PaisaAndroidModule.kt`
- `modules/paisa-android/index.ts`
- `src/application/use-cases/context.ts`, `src/app/composition.ts`, `src/app/sessionController.ts`
- `src/application/use-cases/reminders.ts`, `src/application/use-cases/catalog.ts`
- `src/features/collection/CollectionScreen.tsx`, `src/features/home/HomeScreen.tsx`, `src/features/settings/PreferencesAboutScreens.tsx`

</code_context>
