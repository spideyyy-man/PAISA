# Navigation Specification

Status: **Proposed** · Library: React Navigation 7 (`@react-navigation/native`, `native-stack`, `bottom-tabs`) · Last updated: 2026-11-28

## 1. Tree

```
NavigationContainer (dark theme from tokens)
└─ RootStack (native-stack, headerShown: false)
   ├─ [no session]        AuthStack
   │    Welcome → SignIn → PasswordRecovery
   │            → SignUp → RecoveryCode
   │            → Restore (from backup, P2)
   │    AccountSwitcher (modal sheet; also from SignIn)
   ├─ [locked]            Lock
   ├─ [signed in, onboarding incomplete]  OnboardingStack
   │    Intro → Accounts (+AccountForm) → PaymentSources → Collection → Review → Done
   └─ [signed in]         AppStack
        ├─ MainTabs (bottom-tabs, custom TabBar)
        │    Home · Transactions · [Add button: not a route] · Accounts · Analytics
        ├─ AddTransaction (presentation: 'modal' stack: type → Entry | Transfer | Refund)
        ├─ TransactionDetails · EditTransaction
        ├─ AccountDetails · AccountForm · Reconcile
        ├─ Analytics/Category · Analytics/Income · Analytics/Trends · Analytics/Accounts
        ├─ Notifications · Review · Review/Unmatched · Review/Duplicates
        ├─ Import/Select · Import/Mapping · Import/Preview · Import/Reconcile · Import/History
        ├─ Settings · Settings/* · Backup · Restore
        └─ Sheets (transparentModal): TransactionFilters · CategoryPicker · AccountPicker · DateRange · CategoryForm · CorrectOpeningBalance · AccountSwitcher
```

## 2. Auth gating [D]

- The root renders branches **conditionally** from `useSessionStore().status` (`booting | signedOut | locked | onboarding | signedIn`), following React Navigation's auth-flow pattern.
- After sign-in no code calls `navigate('Main')`. The state change swaps the tree. As a result the hardware back button can never return to auth screens or show another user's screens.
- User switch: sign out → stores reset → AuthStack (SignIn pre-filled with the chosen user's masked phone).
- When someone already uses Paisa on this phone, AuthStack starts at SignIn; its Back arrow opens Welcome.

## 3. Tab bar

- Five items; the centre **Add** is a 56dp lime button. `tabPress` is intercepted, `AddTransaction` opens as a modal, and the plus rotates 45°. Long-press opens quick-type shortcuts (Expense/Income/Transfer). [D]
- Visible only on the four tab roots. Hidden on all pushed screens (they are AppStack siblings above the tabs, not nested inside tabs).
- Each tab keeps its scroll position. Re-tapping the active tab scrolls to top.

## 4. Back behaviour (Android)

| Where | Hardware/gesture back |
|---|---|
| Pushed screen | pop |
| Open sheet/dialog | close it first |
| Form with unsaved changes | "Discard changes?" dialog |
| Transactions opened from an Analytics figure | back to Analytics, while that link's filters are on |
| Tab other than Home | switch to Home |
| Home | exit app (OS default) |
| Onboarding step | previous step; on Intro → "Sign out?" dialog |
| Auth Welcome | exit app |
| Recovery code on screen | stays, with "Save this code first"; after saving it as a file, continues |
| While a save is in progress | ignored until the result arrives (prevents a double submit and a half-known state) |

## 5. Route params (typed in `src/app/navigation/routes.ts`)

```ts
type AppStackParams = {
  MainTabs: NavigatorScreenParams<TabParams>;
  AddTransaction: { type?: 'expense'|'income'|'transfer'|'refund'; accountId?: string; refundOfId?: string } | undefined;
  TransactionDetails: { id: string };
  EditTransaction: { id: string };
  AccountDetails: { id: string };
  AccountForm: { id?: string; context?: 'onboarding'|'app' };
  Reconcile: { accountId: string };
  'Analytics/Category': { range: LocalDateRange; categoryId?: string };
  Review: undefined; 'Review/Unmatched': undefined; 'Review/Duplicates': undefined;
  'Import/Select': { accountId?: string }; 'Import/Preview': { batchId: string }; /* … */
};
type TabParams = {
  Home: undefined;
  Transactions: { filters?: TransactionFilterParams } | undefined;   // deep-link target from charts/accounts
  Accounts: undefined;
  Analytics: { range?: LocalDateRange } | undefined;
};
```

Params carry IDs and filter values only, never entity objects (screens load fresh data by ID).

## 6. Cross-screen deep navigation

| From | Action | Goes to |
|---|---|---|
| Home metric "Expenses" | tap | Transactions tab, `filters: { type: ['expense','refund'], range: thisMonth }` |
| Home account summary row | tap | AccountDetails `{id}` |
| Home "See all" (recent) | tap | Transactions tab (no filter) |
| Home spending breakdown | tap | Analytics/Category `{range: thisMonth}` |
| Home collection health card | tap | Settings/CollectionHealth |
| Home review banner | tap | Review |
| Analytics chart segment | tap | Transactions tab `filters: { categoryId, range, type: ['expense','refund'] }` |
| AccountDetails "Add transaction" | tap | AddTransaction `{accountId}` |
| TransactionDetails "Record refund" | tap | AddTransaction `{type:'refund', refundOfId}` |
| Notification item | tap | its target screen |

Deep navigation into a tab passes params with `navigate('MainTabs', { screen: 'Transactions', params: { filters } })` from a tab, and with `popTo` from a pushed screen: in React Navigation 7 `navigate` would open a second copy of the tabs there. The Transactions screen treats incoming params as a **replacement** of its filter state and shows a visible "Filtered: …" chip row with a clear action.

## 7. Transitions

- Stack push/pop: native-stack Android default (`slide_from_right`, ~350ms). Under reduced motion: `animation: 'none'` or `'fade'`.
- Modal (Add): `slide_from_bottom`.
- Sheets: our BottomSheet component, drag-to-dismiss.
- External deep links (URLs): **none**. There is no linking config, so other apps cannot open screens inside Paisa. [D]
