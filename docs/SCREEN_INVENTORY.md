# Screen Inventory

Status: **Implemented (Phase 1)** · Last updated: 2026-11-29 · Phase 2 "States" screens share one route, `Deferred` (D-029) · Navigation: [NAVIGATION_SPEC.md](NAVIGATION_SPEC.md) · Specs: [PAGE_SPECIFICATIONS.md](PAGE_SPECIFICATIONS.md)

**Phase 1 column:** **Live** = connected to real local data in Phase 1 · **States** = full UI with real empty/unavailable states and a defined contract; the function itself is completed in Phase 2 (no fake results) · **—** = not a screen (sheet/dialog inside a parent).

Main navigation: five tab-bar items (Home, Transactions, **Add**, Accounts, Analytics). **Settings** is the sixth primary destination, reached from the profile avatar on Home. [R]

| ID | Screen | Route | Kind | Phase 1 |
|---|---|---|---|---|
| **Boot / Auth** |||||
| S00 | Boot / lock gate | `Boot` | root | Live |
| S01 | Welcome | `Auth/Welcome` | stack | Live |
| S02 | Sign In | `Auth/SignIn` | stack | Live |
| S03 | Sign Up (details → password) | `Auth/SignUp` | stack | Live |
| S03b | Recovery code (show + confirm) | `Auth/RecoveryCode` | stack | Live |
| S04 | Password recovery | `Auth/PasswordRecovery` | stack | Live |
| S05 | Account switching (local users) | `AccountSwitcher` | modal sheet | Live |
| S06 | Lock screen (auto-lock) | `Lock` | root overlay | Live |
| **Onboarding** (first sign-in per user) |||||
| S10 | Setup introduction | `Onboarding/Intro` | stack | Live |
| S11 | Add accounts | `Onboarding/Accounts` | stack (uses S41 form) | Live |
| S12 | Payment source mapping | `Onboarding/PaymentSources` | stack | Live |
| S13 | Collection preferences | `Onboarding/Collection` | stack | Live (manual + CSV; SMS/notification shown as unavailable) |
| S14 | Review configuration | `Onboarding/Review` | stack | Live |
| S15 | Setup completion | `Onboarding/Done` | stack | Live |
| **Home** |||||
| S20 | Home dashboard | `Main/Home` | tab | Live |
| S21 | Notifications | `Notifications` | stack | Live (derived items) |
| **Transactions** |||||
| S30 | Transaction list (search, period, type chips) | `Main/Transactions` | tab | Live |
| S31 | Advanced filters | `TransactionFilters` | bottom sheet | Live |
| S32 | Transaction details | `TransactionDetails` | stack | Live |
| S33 | Edit transaction | `EditTransaction` | stack | Live |
| — | Change status / delete confirm | — | dialogs in S32 | Live |
| **Accounts** |||||
| S40 | Accounts overview | `Main/Accounts` | tab | Live |
| S41 | Add / edit account | `AccountForm` | stack | Live |
| S42 | Account details (incl. its transactions) | `AccountDetails` | stack | Live |
| S43 | Balance reconciliation | `Reconcile` | stack | States (P2) |
| S44 | Correct opening balance | `CorrectOpeningBalance` | bottom sheet | Live |
| — | Archive account confirm | — | dialog in S42 | Live |
| **Add Transaction** |||||
| S50 | Transaction type selection | `AddTransaction` (step 1) | modal stack | Live |
| S51 | Expense / Income entry | `AddTransaction/Entry` | modal stack | Live |
| S52 | Transfer entry (incl. cash withdrawal/deposit, card payment, fee) | `AddTransaction/Transfer` | modal stack | Live |
| S53 | Refund entry (pick original → amount) | `AddTransaction/Refund` | modal stack | Live |
| S54 | Category picker | `CategoryPicker` | bottom sheet | Live |
| S55 | Account picker | `AccountPicker` | bottom sheet | Live |
| S56 | Date & time picker | — | native Android picker | Live |
| S57 | Possible-duplicate warning | — | dialog | Live |
| **Analytics** |||||
| S60 | Analytics overview (income vs expenses, net cash flow) | `Main/Analytics` | tab | Live (overview, category) |
| S61 | Spending by category | section of `Main/Analytics` | section | Live |
| S62 | Income analysis | section of `Main/Analytics` | section | Live |
| S63 | Expense trends / monthly history | section of `Main/Analytics` | section | Live |
| S64 | Account analysis | section of `Main/Analytics` | section | Live |
| S65 | Date range selection | `DateRange` | bottom sheet | Live |
| **Settings** |||||
| S70 | Settings hub | `Settings` | stack | Live |
| S71 | Profile | `Settings/Profile` | stack | Live |
| S72 | Security (password, recovery, Remember Me, auto-lock) | `Settings/Security` | stack | Live (regenerate recovery: P2) |
| S73 | Change password | `Settings/ChangePassword` | stack | Live |
| S74 | Categories | `Settings/Categories` | stack | Live |
| S75 | Category form | `CategoryForm` | bottom sheet | Live |
| S76 | Collection preferences | `Settings/Collection` | stack (reuses S13 body) | Live |
| S77 | Collection health | `Settings/CollectionHealth` | stack | Live |
| S78 | App preferences (privacy default, reduced motion, auto-lock, week start) | `Settings/Preferences` | stack | Live |
| S79 | About (version, local-only explanation, licences) | `Settings/About` | stack | Live |
| S7A | Delete my data | `Settings/DeleteData` | stack | States (P2) |
| S7B | Payment sources | `Settings/PaymentSources` | stack (reuses S12 body) | Live |
| **Review & import** |||||
| S80 | Review Centre | `Review` | stack | Live (shows real counts: 0 until imports exist) |
| S81 | Unmatched transaction review | `Review/Unmatched` | stack | States (P2) |
| S82 | Duplicate review | `Review/Duplicates` | stack | States (P2) |
| S83 | Import file selection | `Import/Select` | stack | States (P2) |
| S84 | Import column mapping | `Import/Mapping` | stack | States (P2) |
| S85 | Import preview | `Import/Preview` | stack | States (P2) |
| S86 | Import reconciliation | `Import/Reconcile` | stack | States (P2) |
| S87 | Import history | `Import/History` | stack | Live (lists real batches: empty) |
| **Backup** |||||
| S90 | Backup | `Backup` | stack | States (P2) |
| S91 | Restore / backup recovery | `Restore` | stack (also reachable from Welcome) | States (P2) |

**Count:** 63 entries: 59 routed screens and sheets, plus 4 dialogs or native pickers.

Added beyond the brief's list, with reason: S03b Recovery code (secure offline recovery needs a dedicated confirm step) · S06 Lock screen (auto-lock) · S44 Correct opening balance (auditable adjustment) · S57 Duplicate warning · S7A Delete my data (required by Settings §11) · S7B Payment sources (editing after onboarding) · S84 Column mapping (bank CSVs differ). No extra tab-bar destinations were added. [R]
