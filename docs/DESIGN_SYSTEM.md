# Design System

Status: **Brand confirmed by brief; tokens and component specs proposed** · Last updated: 2026-11-28

The brand is fixed (black, lime, white, grey, Urbanist, geometric). This document turns it into tokens and component rules. Material 3 / Android guidelines are used for **usability and accessibility** (touch targets, back behaviour, system bars), not for visual style.

## 1. Colour tokens

### 1.1 Primitives [R]

| Token | Hex |
|---|---|
| `black.900` main background | `#131313` |
| `black.800` card | `#202020` |
| `black.850` input | `#1C1C1C` |
| `grey.700` divider | `#303030` |
| `grey.400` secondary | `#8F8F8F` |
| `white` | `#FFFFFF` |
| `lime.500` primary | `#CFF008` |

### 1.2 Added muted status colours [D, used sparingly]

| Token | Hex | Use |
|---|---|---|
| `status.warning` | `#E0B341` | pending, unreconciled difference, needs review |
| `status.danger` | `#E5674F` | failed, errors, destructive actions |
| `status.info` | `#8F8F8F` (grey) | unknown status |
| `grey.550` disabled text | `#5C5C5C` | disabled labels only |
| `lime.500 @ 12%` | `rgba(207,240,8,0.12)` | selected chip fill, radial glow |

Success is shown with lime and a check icon, never green. Income vs expense is **not** red/green: income = lime `+₹`, expense = white `−₹`, transfer = grey `⇄`. The sign and icon always carry the meaning, so colour is never the only cue.

### 1.3 Semantic tokens

`bg.screen #131313` · `bg.card #202020` · `bg.input #1C1C1C` · `bg.elevated #202020 + 1px border #303030` · `text.primary #FFF` · `text.secondary #8F8F8F` · `text.onAccent #131313` · `text.disabled #5C5C5C` · `accent #CFF008` · `border.subtle #303030` · `border.focus #CFF008` · `border.error #E5674F` · `money.income #CFF008` · `money.expense #FFFFFF` · `money.transfer #8F8F8F`.

### 1.4 Contrast (measured with the WCAG 2 formula)

| Pair | Ratio | Result |
|---|---|---|
| White on #131313 / #202020 | 18.6 / 16.3 | AAA |
| Grey #8F8F8F on #131313 / #202020 / #1C1C1C | 5.75 / 5.04 / 5.27 | AA body text |
| Lime on #131313 / #202020 | 14.3 / 12.5 | AAA |
| #131313 on lime (button label) | 14.3 | AAA |
| Danger #E5674F on #202020 | 4.95 | AA |
| Warning #E0B341 on #202020 | 8.30 | AAA |
| Divider #303030 on #131313 | 1.41 | decorative only |

**Accessibility consequence [D]:** the divider colour is too faint (1.41:1, WCAG non-text minimum is 3:1) to be the only boundary of an input or control. Inputs are identified by their always-visible label above the field. The focused state adds a 1.5dp lime border, and the error state adds a danger border plus a text message.

## 2. Typography [R sizes]

Font: **Urbanist**, embedded at build time through the `expo-font` config plugin: weights 400 Regular, 500 Medium, 600 SemiBold, 700 Bold. Text scales with the OS font size (`allowFontScaling` on). `maxFontSizeMultiplier = 1.6` on dense rows only, to protect layout.

| Token | Size / line height (sp) | Weight | Use |
|---|---|---|---|
| `display.money` | 34 / 40 | 700 | main financial value (32–36) |
| `heading.page` | 27 / 34 | 700 | screen title (26–28) |
| `heading.section` | 19 / 26 | 600 | section heading (18–20) |
| `title.card` | 15.5 → **16** / 22 | 600 | card title (15–16) |
| `body` | 14 / 20 | 400/500 | body |
| `body.money` | 14 / 20 | 600, tabular figures | row amounts |
| `caption` | 12 / 16 | 400/500 | secondary text |
| `label.nav` | 10.5 → **11** / 14 | 500 | tab labels (10–11) |
| `label.button` | 15 / 20 | 600 | buttons |

Money uses `fontVariant: ['tabular-nums']` so amounts align in lists. [verify Urbanist has tabular figures at M5; if not, right-align and accept proportional figures]

## 3. Spacing, size, radius [R]

| Token | Value |
|---|---|
| `space.unit` | 8dp (scale: 4, 8, 12, 16, 24, 32, 40, 48) |
| `page.paddingX` | 24dp |
| `radius.card` | 16dp |
| `radius.button` | 14dp |
| `radius.input` | 12dp |
| `radius.badge` | 8dp |
| `size.input`, `size.button` | 54dp height |
| `size.touchMin` | 48dp (Android minimum touch target; small icons get `hitSlop`) |
| `size.icon` | 20dp (in rows) / 24dp (headers, nav) |
| `size.tabBar` | 64dp + bottom safe-area inset |
| `size.addButton` | 56dp circle, lime |
| Card internal padding | 16dp (metric cards), 20dp (hero balance card) |
| Section gap | 24dp · item gap in a list 8dp · row height 64dp (transaction), 72dp (account) |

## 4. Background [R]

- Base `#131313`.
- `GeometricBackground` (react-native-svg, rendered once and memoised): a sparse grid of 1px lines at 6% white opacity, 48dp pitch, plus 2–3 thin diagonal or concentric-arc accents in the top-right quadrant only.
- One radial lime glow: centre top-right, radius ≈ 60% of screen width, lime at 10% fading to 0.
- Used on: Welcome, Sign In/Up, onboarding and the Home header region. Content screens (lists, forms) use plain `#131313` for legibility.
- No fluid shapes, blobs, gradients across content, or glassmorphism.

## 5. Icons [R]

- Lucide only, via `src/design-system/icons.ts` (an allow-list re-export; ESLint blocks direct `lucide-react-native` imports elsewhere).
- `strokeWidth` 1.75 everywhere. Inactive = `grey.400` or white per context; active = lime.
- Category icons are an allow-listed subset (utensils, shopping-cart, car, fuel, shopping-bag, receipt, home, heart-pulse, graduation-cap, clapperboard, plane, sparkles, gift, landmark, circle-help, briefcase, building-2, percent, hand-coins, wallet, banknote, credit-card, arrow-left-right).

## 6. Motion system [R behaviours]

### 6.1 Tokens

| Token | Duration | Easing | Use |
|---|---|---|---|
| `motion.press` | 140ms | `Easing.out(Easing.quad)` | button/card compress (scale 0.97 / 0.98) |
| `motion.icon` | 200ms | `Easing.inOut(Easing.cubic)` | chevron, plus, arrow nudge, toggle thumb |
| `motion.reveal` | 250ms | `Easing.out(Easing.cubic)` | card/list reveal (opacity 0→1, translateY 8→0) |
| `motion.page` | 350ms | native-stack default slide (Android) | page transitions |
| `motion.success` | 500ms | spring (damping 18, stiffness 220) | lime check reveal |
| `motion.shake` | 300ms | 4 oscillations ±6dp, decaying | error shake |
| `motion.count` | 600ms | `Easing.out(Easing.cubic)` | number count-up |

### 6.2 Behaviours

| Interaction | Animation |
|---|---|
| Continue / Enter | arrow translateX 0→4→0 on press |
| Back | arrow translateX 0→−4→0 |
| Add (tab centre) | plus rotates 0→45° while the Add sheet is open, back on close |
| Save | press compress → spinner while the use case runs → **only on `ok: true`** morph to a lime check → navigate. On error: shake + message |
| Search | the search icon button expands to the full-width field (width + opacity) |
| Dropdown | chevron rotates 0→180° |
| Checkbox | tick path draws (strokeDashoffset) |
| Toggle | thumb slides, track colour cross-fades grey→lime |
| Refresh | icon rotates 360° per cycle while refreshing |
| Card press | scale 0.98 |
| Number count-up | from 0 to the real value **only after data has loaded**. While loading, show a skeleton, never a "0" [R] |

### 6.3 Rules

- Animate only `transform` and `opacity` (GPU-friendly). Animations run on the UI thread (Reanimated worklets).
- Every animation is interruptible. A new press cancels and restarts it.
- **Reduced motion:** when the OS "Remove animations" setting is on (Reanimated `useReducedMotion()`), all durations become 0 except opacity fades (≤ 100ms). Count-up shows the final value immediately, and shake becomes a static danger border. An in-app override lives in App preferences.
- Success animation only follows a resolved `Result.ok`. Never optimistic for financial writes. [R]
- The Home loading animation (coins falling into a wallet, sorted into three trays) is decorative. It shows during first load only and never shows numbers or transaction-like labels, and its caption reads "Loading your data…", not "Processing transactions". [R]

## 7. Component inventory (specs in each component's file header + tests)

| Component | Key spec |
|---|---|
| `PrimaryButton` | 54dp, radius 14, lime bg, `#131313` label 15/600, optional trailing arrow. States: default, pressed (0.97), loading (spinner, label kept for width), success (check), disabled (lime @ 30%, label #131313 @ 60%) |
| `SecondaryButton` | 54dp, radius 14, transparent, 1px `#303030` border, white label. Destructive variant: danger label/border |
| `IconButton` | 48dp hit area, 24dp icon, optional badge dot (lime) or count (`#E0B341` bg). An `accessibilityLabel` is required by type |
| `TextField` | label 12/500 grey above; 54dp, radius 12, `#1C1C1C`; focus border lime 1.5dp; error border danger + helper text; supports prefix (`₹`, `+91`) |
| `PasswordField` | TextField + eye toggle (48dp), `secureTextEntry`, `autoComplete="password"` / `new-password` |
| `SearchField` | collapsed IconButton → expands to TextField with a clear button; debounce 250ms |
| `AmountInput` | large 34sp entry with ₹ prefix; numeric keyboard; string-based paise parsing; rejects a third decimal |
| `Card` | radius 16, `#202020`, padding 16; pressable variant with scale feedback |
| `MetricCard` | Card + caption label, value (`display` 20/700 in grid), optional delta line. Used in the 2×2 grid |
| `AccountCard` | institution icon/initial, name, kind, `••1234`, calculated balance, reconciliation badge |
| `TransactionRow` | 64dp: category icon tile (40dp, radius 12, `#202020`), description, caption "Category · Account · 14:32", trailing amount with sign, `StatusBadge` if not completed, review dot |
| `FilterChip` | 36dp height (48dp hit), radius 18 (pill), unselected `#202020` with grey text; selected lime @ 12% fill + lime text + lime border |
| `StatusBadge` | radius 8, 20dp, caption 11/600: Pending (warning), Failed (danger), Reversed (grey, amount struck), Unknown (grey), Needs review (warning dot) |
| `BottomSheet` | custom (Reanimated + Gesture Handler): snap points, drag to dismiss, backdrop 60% black, radius 16 top. Android back closes it |
| `Dialog` | centred card, title 19/600, body 14, 1–2 buttons. Destructive confirm puts the danger action on the right |
| `Dropdown` | TextField look + chevron; opens a BottomSheet list (Android-friendly, no tiny popover) |
| `Checkbox` | 24dp box radius 6, lime fill when checked, tick draws |
| `Toggle` | 52×32 track, 24dp thumb; role `switch` |
| `EmptyState` | 64dp line icon in a lime-ringed circle, title 16/600, body 14 grey, optional primary action |
| `ErrorState` | danger icon, a plain-language message, "Try again" secondary button, optional details (never stack traces) |
| `Skeleton` | `#202020` blocks with an opacity pulse 0.5↔1 (1.2s); static under reduced motion |
| `SectionHeader` | 19/600 title + optional trailing link ("See all ›", lime 14/600) |
| `MoneyText` | the only way amounts render: formats paise, applies sign, colour token, privacy mask, tabular figures, and the accessibility label "minus 450 rupees" |
| `TabBar` | 5 items; centre lime 56dp Add circle raised 12dp; labels 11sp; active lime icon + label, inactive grey |
| `ScreenHeader` | back IconButton (arrow-left), title, optional trailing actions; 56dp |

## 8. Accessibility rules

- Every interactive element has an `accessibilityRole` and a label. IconButton makes the label a required prop.
- Touch targets ≥ 48dp. Spacing between adjacent targets ≥ 8dp.
- MoneyText speaks amounts in words with sign and status ("Pending expense, 999 rupees, Amazon").
- Charts include an accessible summary plus a "View as list" table alternative.
- Focus order follows visual order. After saving, focus moves to the success message.
- Supports font scale up to 200% on forms. Layouts wrap instead of truncating money values.
- Privacy mode masks amounts for screen readers too ("amount hidden").
