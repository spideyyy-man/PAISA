---
last_mapped_commit: 673351588a2f048d1dfed16ff783b39cf43b4896
last_mapped_at: 2026-12-02
---
# Technology Stack

**Analysis Date:** 2026-12-02

## Languages

**Primary:**
- TypeScript `~6.0.3` (`strict: true`, `noUncheckedIndexedAccess: true`, `noFallthroughCasesInSwitch: true` in `tsconfig.json`) — All domain, application, data, security, platform, design-system, and UI feature code (`src/`, `test/`, `App.tsx`, `index.ts`)
- Kotlin (Android JVM / Expo Modules API) — Custom native crypto and Android OS integration modules (`modules/paisa-crypto/`, `modules/paisa-android/`)

**Secondary:**
- JavaScript (CommonJS) — Expo config plugin (`plugins/withShortCmakePaths.js`) and flat ESLint configuration (`eslint.config.js`)
- SQL (SQLite `STRICT` tables) — Forward-only schema migrations (`src/data/db/migrations/vault.ts`, `src/data/db/migrations/registry.ts`)

## Runtime

**Environment:**
- Expo SDK `~58.1.0` on React Native `0.88.1` and React `19.3.0` (`package.json`)
- Android-only target (`"platforms": ["android"]` in `app.json`, package `app.paisa.tracker`)
- Requires a custom development build (`expo-dev-client` `~58.0.22`) — **cannot run in Expo Go** due to SQLCipher (`useSQLCipher: true`) and custom Kotlin modules
- Node.js `22+` for CLI tooling, TypeScript checking, linting, and Node-backed SQLite Jest tests (`README.md`)

**Package Manager:**
- `npm` with `package-lock.json` committed at repository root

## Frameworks

**Core:**
- Expo `~58.1.0` & `expo-modules-core` `~58.2.0` — Native module bridging, font loading (`@expo-google-fonts/urbanist`), build configuration (`app.json`)
- React Navigation v7 (`@react-navigation/native` `^7.5.2`, `@react-navigation/native-stack` `^7.21.1`, `@react-navigation/bottom-tabs` `^7.22.0`) — Auth, onboarding, and 4-tab main navigation (`src/app/navigation/RootNavigator.tsx`)
- Zustand `^5.1.0` — Lightweight reactive stores for active session (`src/app/state/session.ts`) and per-user UI preferences (`src/app/state/preferences.ts`)

**Testing:**
- Jest `~30.5.2` with `jest-expo` `~58.0.16` — Unit, integration, scale, and component tests (`package.json`, `test/`)
- `@testing-library/react-native` `^14.1.0` — Component and screen rendering tests (`test/renderUi.tsx`)
- `better-sqlite3` `^12.11.1` — Real SQLite execution in Node tests (`test/sqliteNode.ts`, `test/vaultHarness.ts`)
- `fast-check` `^4.11.0` — Property-based invariant testing (`src/domain/`, `src/application/__tests__/`)
- JUnit `4.13.2` — Native Kotlin crypto unit tests incl. RFC 9106 Argon2id vectors (`modules/paisa-crypto/android/src/test/java/expo/modules/paisacrypto/PaisaCryptoTest.kt`)

**Build/Dev:**
- TypeScript `~6.0.3` (`npm run typecheck` -> `tsc --noEmit`)
- ESLint `^9.39.5` + `eslint-config-expo` `^58.0.4` (`npm run lint` -> `expo lint`) with architectural layer-boundary enforcement (`eslint.config.js`)
- Prettier `^3.10.1` (`npm run format`)
- Gradle / Android SDK + JDK 17 + CMake path-shortening plugin (`plugins/withShortCmakePaths.js`) for Windows 260-char Ninja path safety

## Key Dependencies

**Critical:**
- `expo-sqlite` `~58.0.18` (configured with `useSQLCipher: true` in `app.json`) — Encrypted SQLite storage for `registry.db` and per-user `vault_<userId>.db` (`src/platform/expoPlatform.ts`)
- `expo-secure-store` `~58.0.3` — Android Keystore-backed key storage for `paisa.registry.key` and Remember Me DEKs (`src/security/authService.ts`)
- `org.bouncycastle:bcprov-jdk18on:1.80` — Pure JVM Argon2id KDF in `modules/paisa-crypto/android/build.gradle`
- `com.google.mlkit:text-recognition:16.0.1` & `androidx.work:work-runtime-ktx:2.10.0` — On-device receipt OCR and daily reconciliation reminder scheduling in `modules/paisa-android/android/build.gradle`
- `zod` `^4.6.7` — Boundary input validation across use cases and backup payloads (`src/application/schemas.ts`, `src/security/backupFormat.ts`)
- `papaparse` `^5.7.1` — Bank CSV statement parsing (`src/application/use-cases/imports.ts`)
- `@shopify/flash-list` `~2.3.2` — Virtualized high-volume transaction lists (`src/features/transactions/`)
- `react-native-reanimated` `4.7.1`, `react-native-gesture-handler` `~3.3.0`, `react-native-svg` `15.16.0`, `lucide-react-native` `^1.83.0` — Charts, animations, gestures, and icon primitives (`src/design-system/`)

**Infrastructure & Device Utilities:**
- `expo-file-system` `~58.0.15`, `expo-document-picker` `~58.0.5`, `expo-sharing` `~58.0.24` — SAF `.paisabackup` export/import and CSV statement picking (`src/platform/expoFiles.ts`)
- `expo-screen-capture` `~58.0.6` — `FLAG_SECURE` screenshot and Recents thumbnail blocking (`src/platform/expoFiles.ts`)
- `expo-crypto` `~58.0.9` — Cryptographic UUIDs and CSPRNG bytes (`src/platform/expoPlatform.ts`)

## Configuration

**Environment:**
- 100% offline local-first runtime — zero runtime `.env` secrets or cloud endpoints bundled in the client (`docs/SECURITY_MODEL.md`, `docs/RESEND_EMAIL_REMINDERS.md`)
- Sensitive Android permissions (`READ_SMS`, `RECEIVE_SMS`, `READ_CALL_LOG`, `READ_CONTACTS`, `ACCESS_FINE_LOCATION`, `RECORD_AUDIO`, `CAMERA`) are explicitly blocked in `app.json` (`expo.android.blockedPermissions`), and `android:allowBackup` is `false`

**Build:**
- `app.json` — Expo app manifest, SQLCipher plugin, ProGuard/R8 release minification (`enableMinifyInReleaseBuilds: true`), ABI splits (`arm64-v8a`, `armeabi-v7a`), Urbanist fonts, and `./plugins/withShortCmakePaths`
- `tsconfig.json` — Extends `expo/tsconfig.base` with strict compiler flags
- `eslint.config.js` — Enforces clean architecture import boundaries across `src/domain`, `src/features`, `src/design-system`, and `src/data`

## Platform Requirements

**Development:**
- Windows / macOS / Linux with Node.js `22+`, JDK `17`, and Android SDK / emulator or USB-debugging device
- On Windows, `plugins/withShortCmakePaths.js` injects `-DCMAKE_OBJECT_PATH_MAX=250` to avoid Ninja path-length failures during native builds

**Production:**
- Distributed as a private Android APK (`app.paisa.tracker`) with release minification enabled and Android Auto Backup disabled (`app.json`, `docs/HANDOFF_FROM_GEMINI.md`)

---

*Stack analysis: 2026-12-02*
*Update after major dependency changes*
