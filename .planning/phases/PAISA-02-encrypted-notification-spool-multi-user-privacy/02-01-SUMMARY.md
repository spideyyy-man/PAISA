---
phase: PAISA-02
plan: "01"
subsystem: native-android-notification-spool
tags: [android, keystore, aes-gcm, kotlin, security]
requires: [PARS-01]
provides:
  - Pure-JVM NotificationSpoolStore backed in production by AndroidKeyStore AES-256-GCM (paisa_notification_spool.enc) with ownerUserId AAD
  - Automatic legacy plaintext paisa_notification_spool.jsonl purge
  - Owner-gated native bridge methods on PaisaAndroidModule and modules/paisa-android/index.ts
affects: [modules-paisa-android, notification-listener]
key-files:
  modified:
    - modules/paisa-android/android/src/main/java/expo/modules/paisaandroid/NotificationSpool.kt
    - modules/paisa-android/android/src/main/java/expo/modules/paisaandroid/PaisaAndroidModule.kt
    - modules/paisa-android/index.ts
requirements-completed: [SEC-01, SEC-02]
completed: 2026-12-03
---

# Phase 2 Plan 01: Native AES-256-GCM Notification Spool & Owner Gate Summary

**Replaced plaintext JSONL notification spooling with Android Keystore 256-bit `AES/GCM/NoPadding` encryption bound to `ownerUserId` via GCM AAD.**

## Accomplishments

- **Encrypted Spool (`NotificationSpool.kt`):** Extracted pure-JVM `NotificationSpoolStore` using binary length-prefixed UTF-8 framing (`DataOutputStream`/`DataInputStream`), 12-byte cipher-generated IV, 128-bit GCM authentication tag, and `"paisa-spool-v1:$ownerUserId"` AAD stored in `paisa_notification_spool.enc`. Automatically deletes any legacy `paisa_notification_spool.jsonl` file and safely skips tampered or unreadable lines.
- **Native Owner Isolation (`NotificationSpool.kt`, `PaisaAndroidModule.kt`, `modules/paisa-android/index.ts`):** Persists `ownerUserId` in `paisa_notification_owner.txt`, drops incoming `NotificationListenerService` notifications when unowned, wipes existing ciphertext whenever ownership changes or clears, and requires matching `userId` on `drainNotificationSpool(userId)` and `acknowledgeNotificationSpool(userId, eventIds)`.
