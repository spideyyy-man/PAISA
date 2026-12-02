# Paisa — Project Overview

Local-first Android personal finance tracker for 2–3 independent users on one device. React Native + TypeScript (Expo SDK 58 dev build), Kotlin native modules, SQLCipher-encrypted SQLite, INR in integer paise.

**Current phase:** Phase 1, Foundation. **Step:** foundation plan written (2026-11-28) and awaiting your approval. **No app code exists yet.**

## Document index

| Deliverable (brief Part 20) | Document |
|---|---|
| 1. Project & tool inspection, 2. Skills report | this file, §1–2 |
| 3. Technical research & sources | [DECISION_LOG.md](DECISION_LOG.md) |
| 4. Product requirements | [PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md) |
| 5. Screen inventory | [SCREEN_INVENTORY.md](SCREEN_INVENTORY.md) · [NAVIGATION_SPEC.md](NAVIGATION_SPEC.md) |
| 6. Financial domain model | [FINANCIAL_RULES.md](FINANCIAL_RULES.md) |
| 7. Database schema | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) · [ER_DIAGRAM.md](ER_DIAGRAM.md) |
| 8. Architecture | [ARCHITECTURE.md](ARCHITECTURE.md) |
| 9. Security & SMS feasibility | [SECURITY_MODEL.md](SECURITY_MODEL.md) · [INTEGRATION_LIMITATIONS.md](INTEGRATION_LIMITATIONS.md) |
| 10. Design system | [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) |
| 11. Page-by-page spec plan | [PAGE_SPECIFICATIONS.md](PAGE_SPECIFICATIONS.md) |
| 12–13. Roadmaps | [PHASE_1_ROADMAP.md](PHASE_1_ROADMAP.md) · [PHASE_2_ROADMAP.md](PHASE_2_ROADMAP.md) |
| 14. Risks & dependencies | [PHASE_1_ROADMAP.md § Risk register](PHASE_1_ROADMAP.md#risk-and-dependency-register) |
| Testing | [TESTING_STRATEGY.md](TESTING_STRATEGY.md) |

Labels used throughout: **[R]** confirmed requirement · **[D]** engineering decision · **[A]** assumption · **[X]** deferred · **[L]** technical limitation.

## 1. Inspection report (2026-11-28)

| Item | Finding |
|---|---|
| Project folder `D:\spideyy\Budget_App` | Empty except `docs/` (created now). Not a git repository |
| Existing design references | None found in the folder or the notes vault (no "Paisa"/"budget app" notes). The brand system is taken from the brief |
| Node / npm | Node 22.12.0, npm 10.9.0 (via fnm) ✅ |
| Git | Installed ✅ |
| Python | 3.13 (used only to check the proposed SQL; it ran on SQLite 3.50.4 and the constraint tests rejected the bad rows) |
| **JDK** | **Missing** ❌ |
| **Android SDK / adb / emulator** | **Missing** ❌ (`ANDROID_HOME` unset, no `%LOCALAPPDATA%\Android\Sdk`) |
| Kotlin / Gradle | Missing (comes with Android Studio + the Gradle wrapper) |
| MCP servers | Playwright and Serena **failed to connect** this session; Context7 and web search worked |
| Consequence | No Android build, emulator run or device test is possible until M0 is done (risk R-02) |

## 2. Skills report

Skills actually installed and relevant (from `C:\Users\GOD\.agents\skills` and the session skill list):

| Skill | Relevance | Used so far |
|---|---|---|
| `claude-model-router` | Required routing check | ✅ (route: D Critical, Opus 5.5 / high) |
| `vercel-react-native-skills` | RN/Expo performance rules: FlashList, Reanimated GPU properties, native stack, Pressable, safe areas, font config plugin | ✅ read; rules reflected in ARCHITECTURE and DESIGN_SYSTEM |
| `charles-ux-animation`, `gestures` | Motion and gesture craft | Planned for M5 (component motion) |
| `ui-ux-pro-max`, `impeccable`, `frontend-design`, `design-system` | Design review and token architecture | Planned for page specs (M7) and a design critique |
| `security-audit` (incl. DESKTOP-MOBILE-AND-LOCAL-IPC, DATA-ISOLATION) | Mobile/local security review | Planned as one focused review after M4 |
| `superpowers:test-driven-development`, `mattpocock-skills:tdd` | TDD loop (overlapping, so only one will be used) | Planned for M2–M3 |
| `superpowers:writing-plans`, `executing-plans` | Plan execution | Optional |
| `typescript-reviewer`, `react-reviewer`, `security-reviewer` agents | Review after substantial changes | Planned, one focused review per milestone |
| `claude_ai_Context7` | Current library docs | ✅ used (Expo SQLite SQLCipher) |

Not installed: Kotlin/Android-specific or SQLite-specific skills, and financial-domain skills. Official documentation and engineering judgement are used for those.

## 3. Repository layout (planned)

See [ARCHITECTURE.md §3](ARCHITECTURE.md). Code goes in `src/`, Kotlin modules in `modules/`, docs here.
