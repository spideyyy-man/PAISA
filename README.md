# Paisa

Local-first Android personal finance tracker for 2–3 independent users on one phone. React Native + TypeScript on Expo SDK 58, Kotlin native module for crypto, SQLCipher-encrypted SQLite, INR stored as integer paise.

**Download:** [latest release](https://github.com/spideyyy-man/PAISA/releases/latest).

- `paisa-<version>.apk`: install from your phone's browser. No SMS or notification capture.
- `paisa-<version>-autocapture.apk`: bank SMS and payment-notification capture. Install over USB (`adb install`), because Play Protect blocks it when sideloaded.

Both are signed with the same key, so one can replace the other without losing data.

Start with [docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md).

## Requirements

- Node 22+ (tested on 22.12)
- For Android builds: JDK 17 and Android Studio with an SDK and an emulator (or a USB-debugging phone). **Expo Go cannot run Paisa**, because SQLCipher and the Kotlin crypto module need a development build.

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install dependencies |
| `npm test` | All Jest tests (domain, use cases on real SQL via better-sqlite3, auth, components, Home screen) |
| `npm run typecheck` | `tsc --noEmit` (strict) |
| `npm run lint` | ESLint incl. layer-boundary rules |
| `npm run android` | Build the dev client and install it on the emulator/phone (`expo run:android`) |
| `npm start` | Metro for the installed dev client |
| `cd android && ./gradlew :paisa-crypto:testDebugUnitTest` | Kotlin crypto unit tests (RFC 9106 Argon2id vector), after the first `npm run android` generates `android/` |

## Layout

`src/domain` (pure rules) · `src/application` (use cases, ports, Zod schemas) · `src/data` (SQL, migrations, repositories) · `src/security` (auth and keys) · `src/platform` (Expo adapters) · `src/design-system` · `src/features` (screens) · `src/app` (navigation, session) · `modules/paisa-crypto` (Kotlin) · `test/` (harnesses). Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
