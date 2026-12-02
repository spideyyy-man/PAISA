---
phase: "1"
slug: "parser-hardening-share-receipt-ux"
status: approved
shadcn_initialized: false
preset: none
created: "2026-12-02"
---

# Phase 1 — UI Design Contract

> Visual and interaction contract for `ShareReceiptScreen` (`src/features/collection/ShareReceiptScreen.tsx`). Grounded in Paisa's existing React Native design system (`src/design-system/`).

---

## Design System

| Property | Value |
|----------|-------|
| Tool | Custom React Native design system (`src/design-system/`) |
| Preset | not applicable |
| Component library | Paisa primitives (`src/design-system/components/*`) |
| Icon library | `lucide-react-native` `^1.83.0` (strictly accessed via `src/design-system/icons.tsx` `<Icon>`) |
| Font | `Urbanist` (`400Regular`, `500Medium`, `600SemiBold`, `700Bold`) |

---

## Component Inventory

Enumerated by `Get-ChildItem src/design-system/components` — 10 component modules — `paisa@1.0.0` — 2026-12-02.

| Component | Import path | Notes |
|-----------|-------------|-------|
| `Screen`, `ScreenHeader`, `Card` | `../../design-system` | Page scaffold with sticky footer, back action, and elevated `#202020` surface cards |
| `DateField` | `../../design-system` | Native Android calendar picker (`DateTimePickerAndroid`) taking `label`, `value: LocalDate`, `onChange`, and optional `maximumDate` |
| `TextField` | `../../design-system` | Single-line dark input (`#1C1C1C`, height `54dp`, radius `12dp`) for Amount, Merchant, and UTR |
| `SelectField` | `../../design-system` | Modal sheet selector for Direction, Account, and Category |
| `Banner` | `../../design-system` | Contextual status callout (`tone`: `'info' \| 'warning' \| 'danger'`) for extraction confidence, non-completed status, and multi-amount ambiguity |
| `Button` | `../../design-system` | Primary (`lime`), `secondary`, and `ghost` footer actions (`48dp+` touch height) |
| `SkeletonRows`, `ErrorState` | `../../design-system` | Loading skeleton and retryable/discardable empty-payload error state |

---

## Spacing Scale

Declared values from `src/design-system/tokens.ts` (all multiples of 4):

| Token | Value | Usage |
|-------|-------|-------|
| xs | 4px | Caption-to-preview text gap |
| sm | 8px | Footer button stack gap, field label-to-input gap |
| md | 12px | Form field stack gap inside `Card` |
| lg | 16px | Input horizontal padding (`paddingHorizontal: space.lg`) |
| xl | 24px | Screen horizontal padding (`pagePadding = 24`) |
| xxl | 32px | Major section breaks |
| x4 | 48px | Minimum interactive touch target (`size.touch = 48`) |

Exceptions: Form control height is `54dp` (`size.control = 54`) per `DESIGN_SYSTEM.md` §4.

---

## Typography

Declared values from `src/design-system/tokens.ts`:

| Role | Size | Weight | Line Height |
|------|------|--------|-------------|
| Body (`type.body` / `type.bodyMedium`) | 14px | 400 / 500 | 20px (`1.43`) |
| Label (`type.captionMedium`) | 12px | 500 | 16px (`1.33`) |
| Heading (`type.page` / `type.cardTitle`) | 27px / 16px | 700 / 600 | 34px / 22px |
| Button (`type.button`) | 15px | 600 | 20px (`1.33`) |

---

## Color

Declared values from `src/design-system/tokens.ts`:

| Role | Value | Usage |
|------|-------|-------|
| Dominant (60%) | `#131313` (`colors.bg`) | Screen background canvas |
| Secondary (30%) | `#202020` (`colors.card`) / `#1C1C1C` (`colors.input`) | Form container cards and interactive input fields |
| Accent (10%) | `#CFF008` (`colors.lime`, text `#131313`) | Primary footer CTA button (`Save receipt` / `Save & classify`) only |
| Warning | `#E0B341` (`colors.warning`) | Low-confidence (`< 70%`), multi-amount ambiguity, or `pending`/`reversed` status banner |
| Destructive | `#E5674F` (`colors.danger`) | Validation error banner and failed-payment warning callout |

Accent reserved for: Primary save CTA button in `ShareReceiptScreen` footer only.

---

## Copywriting Contract

| Element | Copy |
|---------|------|
| Primary CTA | `Save & classify` (when category selected) / `Save receipt` (when left unclassified) |
| Secondary CTA | `Skip for now (classify later)` |
| Dismiss CTA | `Discard` |
| Empty/missing share heading | Handled via `ErrorState`: `No shared receipt was found.` |
| High-confidence banner (`>= 70%`, completed, unambiguous) | `Extracted with {confidence}% confidence. Review the date and details below before saving.` |
| Ambiguous / low-confidence banner (`< 70%` or `ambiguousAmount`) | `Multiple amounts or uncertain text detected ({confidence}% confidence). Verify the amount, date, and direction carefully.` |
| Non-completed status banner (`pending` / `failed` / `reversed`) | `Receipt status appears {status}. Verify before saving — non-completed items do not change confirmed balances.` |
| Validation error state | `Enter a valid amount.` |

---

## UI Considerations

Applicable state considerations resolved: 4 covered, 0 backstop, 0 unresolved

| Category | Element(s) | Status | Resolution / Reason |
|----------|------------|--------|---------------------|
| loading | `ShareReceiptScreen` initial share + OCR read | ✅ covered | While `loading` or `accState.status === 'loading'`, `ShareReceiptScreen` renders `<SkeletonRows count={5} />` inside `<Screen>` |
| error | Missing or invalid shared payload (`validateSharePayload` fails) | ✅ covered | When `!pending` or `!check.ok` or amount input is invalid, `ShareReceiptScreen` renders `<ErrorState>` or `<Banner tone="danger">` without crashing or auto-posting |
| partial | Shared receipt missing an explicit date or having multiple candidate amounts | ✅ covered | `DateField` defaults to today's `LocalDate` when `parsed.localDate` is `null`, pre-fills `parsed.localDate` when extracted, and `<Banner tone="warning">` alerts the user when `ambiguousAmount` is true or `confidence < 70` |
| long-text | Multi-line OCR receipt text preview | ✅ covered | Extracted OCR preview card truncates cleanly at `numberOfLines={6}` and merchant/reference inputs enforce `maxLength={60}` and `maxLength={64}` |

---

## Registry Safety

| Registry | Blocks Used | Safety Gate |
|----------|-------------|-------------|
| none (local `src/design-system` only) | none | not required |

---

## Checker Sign-Off

- [x] Dimension 1 Copywriting: PASS
- [x] Dimension 2 Visuals: PASS
- [x] Dimension 3 Color: PASS
- [x] Dimension 4 Typography: PASS
- [x] Dimension 5 Spacing: PASS
- [x] Dimension 6 Registry Safety: PASS
- [x] Dimension 7 Inventory Provenance: PASS

**Approval:** approved 2026-12-02
