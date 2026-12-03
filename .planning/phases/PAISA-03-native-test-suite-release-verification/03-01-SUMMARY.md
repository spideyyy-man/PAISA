---
phase: PAISA-03
plan: "01"
subsystem: native-tests-and-release-docs
tags: [junit, kotlin, documentation, verification, security-audit]
requires: [SEC-01, SEC-02, SEC-03]
provides:
  - NotificationSpoolTest.kt pure-JVM JUnit test suite for modules/paisa-android
  - Synchronized AGENTS.md (@react-navigation/* v7), GEMINI.md, docs/SECURITY_AUDIT.md, and .planning/codebase/CONCERNS.md
affects: [modules-paisa-android, docs]
key-files:
  created:
    - modules/paisa-android/android/src/test/java/expo/modules/paisaandroid/NotificationSpoolTest.kt
  modified:
    - AGENTS.md
    - GEMINI.md
    - docs/SECURITY_AUDIT.md
    - .planning/codebase/CONCERNS.md
requirements-completed: [QUAL-01, QUAL-02]
completed: 2026-12-03
---

# Phase 3 Plan 01: Native JUnit Suite & Documentation Alignment Summary

**Added pure-JVM JUnit coverage for `modules/paisa-android` (`NotificationSpoolTest.kt`) and aligned repository developer & security documentation with the hardened codebase.**

## Accomplishments

- **Kotlin JUnit Coverage (`NotificationSpoolTest.kt`):** Added 4 focused JUnit tests verifying `shouldCapture` package allow-listing, OTP/CVV/MPIN/UPI-PIN blocking, private WhatsApp chat rejection, AES-256-GCM encryption at rest (verifying zero plaintext merchant/amount/UTR bytes in `paisa_notification_spool.enc`), legacy `.jsonl` deletion, tamper/wrong-key resilience, and multi-user `ownerUserId` gating + wipe-on-owner-switch.
- **Documentation Sync (`AGENTS.md`, `GEMINI.md`, `docs/SECURITY_AUDIT.md`, `.planning/codebase/CONCERNS.md`):** Replaced stale Expo Router template boilerplate in `AGENTS.md` with Paisa's `@react-navigation/*` v7 conventions and documented the v1.1 security hardening controls across `SECURITY_AUDIT.md`, `GEMINI.md`, and `CONCERNS.md`.
