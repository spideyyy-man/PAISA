# Architecture

Status: **Implemented in Phase 1** · Last updated: 2026-11-29 · Decisions: [DECISION_LOG.md](DECISION_LOG.md)

## 1. Runtime stack (versions as pinned by Expo SDK 58 on 2026-11-28)

| Concern | Choice | Version |
|---|---|---|
| Framework | Expo SDK (Continuous Native Generation + **development build**; Expo Go cannot load SQLCipher or our Kotlin module) | `expo` 58.1.0 |
| React Native / React | New Architecture (required by Reanimated 4) | RN 0.88.1 · React 19.3.0 |
| Language | TypeScript strict (+ `noUncheckedIndexedAccess`); Kotlin for native modules (Expo Modules API) | TS ~6.0.3 (SDK 58 template pin) |
| Navigation | React Navigation 7: native-stack + bottom-tabs (custom tab bar) | native 7.5 · native-stack 7.21 · bottom-tabs 7.22 |
| State | Zustand (session, UI preferences, form drafts) | 5.1 |
| Validation | Zod 4 at every boundary | 4.6 |
| Database | `expo-sqlite` with `useSQLCipher: true` | ~58.0.18 |
| Secure storage | `expo-secure-store` (values encrypted with an Android Keystore key) | ~58.0.3 |
| Crypto (KDF, AES-GCM) | Kotlin Expo module `paisa-crypto`: BouncyCastle Argon2id + `javax.crypto` AES-256-GCM | bcprov-jdk18on ≥ 1.80 [verify at M4] |
| Random / UUID / SHA-256 | `expo-crypto` | ~58.0.9 |
| Animation / gestures | Reanimated 4 + Worklets + Gesture Handler | ~4.7.1 · ~0.13.0 · ~3.3.0 |
| Lists | `@shopify/flash-list` | ~2.3.2 |
| Icons | `lucide-react-native` on `react-native-svg` | 1.x · 15.16 |
| Charts | Own components on `react-native-svg` (donut, bars, line) | — |
| Font | Urbanist via `@expo-google-fonts/urbanist` + `expo-font` config plugin (embedded) | 0.4.2 · ~58.0.12 |
| Files | `expo-document-picker`, `expo-file-system`, `expo-sharing` | SDK 58 |
| CSV | `papaparse` | 5.7 |
| Tests | Jest (`jest-expo`), React Native Testing Library (async API), `better-sqlite3` 12 for Node SQL tests (13.x segfaults on Node 22.12) | jest-expo ~58.0.16 · RNTL 14.1 |

Rule: install native packages with `npx expo install <pkg>` so versions match the SDK. npm "latest" is often ahead of what the SDK supports (e.g. Reanimated 4.8 on npm vs 4.7.1 pinned).

## 2. Layers

```
┌───────────────────────────── Presentation (src/features, src/design-system, src/app) ─────────────┐
│ Screens · feature components · view-model hooks · Zustand UI/session stores                         │
│ May import: application (use cases, DTOs), design-system, shared. NEVER data/, NEVER expo-sqlite.  │
└──────────────────────────────────────────────┬─────────────────────────────────────────────────────┘
                                               │ calls use cases (via the container)
┌──────────────────────────────── Application (src/application) ─────────────────────────────────────┐
│ Use cases · input/output DTOs · Zod input schemas · ports (repository + platform interfaces)       │
│ May import: domain, shared. Defines interfaces; implements none of the infrastructure.             │
└──────────────────────────────────────────────┬─────────────────────────────────────────────────────┘
                                               │ uses
┌──────────────────────────────── Domain (src/domain) ───────────────────────────────────────────────┐
│ Entities · value objects (Paise, LocalDate, PhoneE164) · ledger rules · status machine · matching  │
│ · reconciliation · period metrics · domain errors.  Pure TypeScript: no React, no Expo, no I/O.    │
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
        ▲ implements ports                                         ▲ implements ports
┌───────┴────────────── Data (src/data) ─────────┐   ┌─────────────┴──── Integrations / Security / Native ─────┐
│ SQL executor over expo-sqlite · migrations ·   │   │ src/integrations: evidence sources (manual, csv; sms &  │
│ SQLite repositories · row mappers · unit of    │   │ notification = interface only) · src/security: vault    │
│ work · in-memory repositories (tests/dev)      │   │ key manager, session manager · modules/: Kotlin         │
└────────────────────────────────────────────────┘   └─────────────────────────────────────────────────────────┘
```

Enforced by ESLint `no-restricted-imports` boundaries (e.g. `src/features/**` cannot import `src/data/**` or `expo-sqlite`), plus a test that fails if `expo-sqlite` is imported outside `src/data/db`.

## 3. Folder structure

```
Budget_App/
├─ app.json / app.config.ts       Expo config: plugins (expo-sqlite useSQLCipher, expo-font, expo-build-properties), android.allowBackup=false
├─ index.ts                       registerRootComponent
├─ modules/
│  └─ paisa-crypto/               Expo module (Kotlin): argon2id(), aesGcmWrap/Unwrap(), calibrateKdf()
│     └─ android/src/main/java/…  (paisa-telephony is added only after the Phase 2 SMS decision)
├─ src/
│  ├─ app/
│  │  ├─ App.tsx                  providers: GestureHandlerRootView, SafeArea, Container, Navigation
│  │  ├─ composition.ts           builds repositories + use cases (the only place that knows implementations)
│  │  └─ navigation/              RootNavigator, AuthStack, OnboardingStack, MainTabs, TabBar, routes.ts (param types)
│  ├─ design-system/
│  │  ├─ tokens/                  colors.ts, typography.ts, spacing.ts, radii.ts, motion.ts
│  │  ├─ components/              Button/, IconButton/, TextField/, PasswordField/, SearchField/, Card/, MetricCard/,
│  │  │                           AccountCard/, TransactionRow/, FilterChip/, BottomSheet/, Dialog/, Dropdown/,
│  │  │                           Checkbox/, Toggle/, EmptyState/, ErrorState/, Skeleton/, SectionHeader/,
│  │  │                           MoneyText/, StatusBadge/, ScreenHeader/, GeometricBackground/
│  │  ├─ charts/                  DonutChart, BarChart, LineChart (react-native-svg)
│  │  ├─ icons.ts                 the only file importing lucide-react-native (allow-list)
│  │  └─ motion/                  useMotion() (reduced-motion aware presets), animated primitives
│  ├─ features/
│  │  ├─ auth/ onboarding/ home/ transactions/ add-transaction/ accounts/ analytics/
│  │  ├─ settings/ categories/ review/ import/ backup/ notifications/ collection/
│  │  │   each: screens/, components/, hooks/ (view models), index.ts (public surface)
│  ├─ application/
│  │  ├─ ports/                   repositories.ts, platform.ts (Clock, Ids, Crypto, SecureStore, Files, Telephony)
│  │  ├─ use-cases/               one file per area: accounts, transactions, summaries, catalog, notifications
│  │  ├─ dto/                     output models (DashboardSummary, TransactionListPage, …)
│  │  └─ schemas/                 Zod input schemas
│  ├─ domain/
│  │  ├─ money/ dates/ accounts/ transactions/ ledger/ matching/ reconciliation/ metrics/
│  │  └─ errors.ts
│  ├─ data/
│  │  ├─ db/                      executor.ts (serialised connection + transactions), migrate.ts, migrations/{registry,vault}.ts, seedVault.ts
│  │  └─ repositories/            SQLite repositories (mappers inline); tests run them on better-sqlite3, so there are no in-memory doubles
│  ├─ integrations/
│  │  ├─ evidence/                EvidenceSource port implementations: csv/, (sms/, notification/ in Phase 2)
│  │  └─ csv/                     parser, column-mapping profiles, row normalizer
│  ├─ security/                   authService.ts (sign-up/in, Remember Me, recovery, password change; envelope keys)
│  ├─ platform/                   expoPlatform.ts (SQLCipher opener, secure store, ids, clock: device adapters)
│  └─ shared/                     format/ (money, dates), result.ts, events.ts (data-changed bus), logger.ts (redacting)
├─ test/                          factories, fixtures (sample vaults), sql harness (better-sqlite3)
└─ docs/                          these documents
```

Rule: no file over ~300 lines; one component or one use case per file.

## 4. Composition and dependency injection

- `src/app/composition.ts` exports `createContainer(platform)`. It receives platform adapters (SQLite executor, secure store, crypto module, clock, ID generator, file access) and returns `{ useCases }`.
- Vault-scoped use cases are created **when a vault is unlocked** (`container.forVault(vaultHandle)`) and discarded on sign-out. A use case can never reach another user's vault because it only receives that vault's executor. The isolation is structural.
- React access: the session store holds the unlocked vault's services; screens call `useServices()`. Tests put a vault built on `better-sqlite3` into the same store.

## 5. Use-case contract

```ts
type Result<T, E extends AppError = AppError> = { ok: true; value: T } | { ok: false; error: E };

interface UseCase<I, O> { execute(input: I): Promise<Result<O>>; }   // input is Zod-parsed first
```

`AppError` union (in `domain/errors.ts`): `ValidationError{fieldErrors}` · `NotFoundError` · `ConflictError{kind:'duplicate_name'|'possible_duplicate'|…}` · `InvariantViolation{rule}` · `InvalidStatusTransition` · `AuthFailed` · `LockedOut{until}` · `EncryptionUnavailable` · `StorageError{cause}` · `PermissionDenied{permission}` · `FeatureUnavailable{feature, phase}` · `MoneyOverflow`.

Use cases never throw for expected failures; they return `Result`. Unexpected exceptions are caught at the hook boundary, logged with redaction, and shown as an ErrorState with retry.

### 5.1 Use-case catalogue

| Area | Use cases (Phase 1 = P1 implemented, P2 = contract only in Phase 1) |
|---|---|
| Auth | CreateUser P1 · AuthenticateUser P1 · ResumeSession P1 · SignOut P1 · ListLocalUsers P1 · ChangePassword P1 · RecoverWithRecoveryKey P1 · RegenerateRecoveryKey P2 · DeleteUserData P2 |
| Accounts | CreateAccount P1 · UpdateAccount P1 · ArchiveAccount P1 · UnarchiveAccount P1 · ListAccountsWithBalances P1 · GetAccountDetails P1 · CorrectOpeningBalance P1 · ManageAccountAliases P2 · MapAccountSubscription P2 |
| Payment sources | CreatePaymentSource P1 · MapPaymentSourceToAccount P1 · ListPaymentSources P1 |
| Categories | ListCategories P1 · CreateCategory P1 · UpdateCategory P1 · ArchiveCategory P1 |
| Transactions | CreateTransaction (expense/income) P1 · CreateTransfer (incl. cash withdrawal/deposit, fee) P1 · RecordRefund P1 · UpdateTransaction P1 · ChangeTransactionStatus P1 · DeleteTransaction / RestoreTransaction P1 · GetTransactionDetails P1 · SearchTransactions (search + filters + keyset pagination) P1 · CheckPossibleDuplicate P1 |
| Summaries | CalculateDashboardSummary P1 · CalculatePeriodSummary P1 · GetAnalytics (overview, category, trends, accounts, monthly) P1 basic / P2 complete |
| Import | ParseStatementFile P2 · PreviewImport P2 · CommitImport P2 · CancelImport P2 · ListImportHistory P2 |
| Review | ListReviewItems P2 · ResolveEvidence (link/create/ignore) P2 · DecideMatchCandidate P2 |
| Reconciliation | ReconcileAccount P2 · ResolveReconciliation P2 |
| Collection | GetCollectionHealth P1 (manual/csv only) · UpdateCollectionPreferences P1 |
| Backup | ExportBackup P2 · InspectBackup P2 · RestoreBackup P2 |
| Settings | GetSettings / UpdateSetting P1 |
| Notifications | ListNotifications (derived) P1 |

## 6. Repository interfaces (application/ports/repositories.ts, abridged)

```ts
interface AccountRepository {
  create(a: NewAccount): Promise<Account>;
  update(id: AccountId, patch: AccountPatch): Promise<Account>;
  archive(id: AccountId, at: EpochMs): Promise<void>;
  findById(id: AccountId): Promise<Account | null>;
  list(opts: { includeArchived: boolean; kinds?: AccountKind[] }): Promise<Account[]>;
  balances(opts: { asOf?: LocalDate }): Promise<Map<AccountId, { calculated: Paise; pending: Paise }>>;
}
interface TransactionRepository {
  insert(tx: NewTransaction, entries: NewLedgerEntry[]): Promise<Transaction>;
  replace(id: TransactionId, tx: TransactionPatch, entries: NewLedgerEntry[]): Promise<Transaction>;
  setStatus(id: TransactionId, status: TxStatus, at: EpochMs): Promise<void>;
  softDelete(id: TransactionId, reason: string, at: EpochMs): Promise<void>;
  restore(id: TransactionId): Promise<void>;
  findById(id: TransactionId): Promise<TransactionWithEntries | null>;
  search(q: TransactionQuery, page: KeysetCursor | null, limit: number): Promise<TransactionPage>;
  refundedTotal(originalId: TransactionId): Promise<Paise>;
  periodTotals(range: LocalDateRange): Promise<PeriodTotals>;
  categoryTotals(range: LocalDateRange): Promise<CategoryTotal[]>;
  findDuplicateCandidates(c: DuplicateProbe): Promise<Transaction[]>;
}
interface CategoryRepository { list(kind?: CategoryKind): Promise<Category[]>; create(…); update(…); archive(…); }
interface PaymentSourceRepository { … }
interface EvidenceRepository {
  insertIfAbsent(e: NewEvidence): Promise<{ inserted: boolean; evidence: Evidence }>;  // idempotent
  listNeedingReview(limit: number): Promise<Evidence[]>;
  link(id: EvidenceId, txId: TransactionId, method: LinkMethod, at: EpochMs): Promise<void>;
  …
}
interface MatchCandidateRepository, ImportBatchRepository, ReconciliationRepository,
          CollectionHealthRepository, SettingsRepository, BackupMetadataRepository, AuditRepository { … }
interface UnitOfWork { run<T>(fn: (repos: VaultRepositories) => Promise<T>): Promise<T>; }   // BEGIN IMMEDIATE … COMMIT/ROLLBACK
// Registry (not vault-scoped):
interface UserRepository, SessionRepository, DeviceSettingsRepository { … }
```

Note: **no vault repository method takes a `userId`**. Ownership is the vault itself.

## 7. Platform ports

```ts
interface CryptoPort {                       // backed by modules/paisa-crypto (Kotlin)
  argon2id(secret: string, salt: Uint8Array, p: KdfParams): Promise<Uint8Array>;   // 32 bytes
  aesGcmWrap(key: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
  aesGcmUnwrap(key: Uint8Array, blob: Uint8Array): Promise<Uint8Array | null>;      // null = auth tag failed
  calibrateKdf(targetMs: number): Promise<KdfParams>;
}
interface RandomPort { bytes(n: number): Uint8Array; uuid(): string; sha256Hex(data: string | Uint8Array): Promise<string>; }
interface SecureStorePort { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void>; remove(k: string): Promise<void>; }
interface FilePort { pickDocument(types: string[]): Promise<PickedFile | null>; readText(uri: string): Promise<string>; … }
interface Clock { now(): EpochMs; tzOffsetMin(): number; }
// Phase 2, interface only in Phase 1:
interface TelephonyPort { activeSubscriptions(): Promise<SubscriptionInfo[] | PermissionState>; }
interface EvidenceSource { id: EvidenceSourceId; status(): Promise<SourceStatus>; start(sink: EvidenceSink): Promise<void>; stop(): Promise<void>; }
```

## 8. State management

| State | Where |
|---|---|
| Session: `locked`, `unlocking`, `signedIn{userId, displayName}`, active vault handle | `useSessionStore` (Zustand). It drives the navigator root |
| UI preferences: privacy mode (hide amounts), reduced-motion override | `usePreferencesStore` (Zustand), persisted via the SettingsRepository |
| Form drafts (Add transaction, Add account) | Local component state + Zod schema; a Zustand draft store only for the multi-step Add flow |
| Financial data (lists, balances, summaries) | **Not** in global stores. View-model hooks call use cases via `useQueryResult(key, fn)` (~50-line internal hook: loading/error/data, refetch) and subscribe to the `dataChanged(topic)` event bus that use cases emit after commit (`transactions`, `accounts`, `categories`, `evidence`, `settings`) |

Why: the database is the single source of truth, and copying ledger data into Zustand would create a second, stale one. No TanStack Query, so no unapproved dependency.

## 9. Data flow examples

**Add expense:** AddTransactionScreen → `useAddTransactionForm` (Zod validation for UX) → `createTransaction.execute(input)` → Zod parse → domain `buildExpense(input)` (entries, invariants) → `CheckPossibleDuplicate` result attached (warning, not a block) → `unitOfWork.run(insert tx + entries + audit)` → `events.emit('transactions','accounts')` → the Save button shows its success check **after** the promise resolves → navigate back. Home/Transactions hooks refetch.

**Unlock with Remember Me:** Boot → `resumeSession` → registry: valid session? → SecureStore `get(dekAlias)` → open vault with the DEK → `PRAGMA cipher_version` check → `vault_meta.user_id` check → run pending migrations → session store `signedIn` → navigator shows Main.

## 10. Native integration boundary

- `modules/paisa-crypto` (Phase 1): Kotlin, Expo Modules API, async functions on a background dispatcher (Argon2 must never block the JS thread). Inputs/outputs as `Uint8Array`. No key is persisted by the module.
- `modules/paisa-telephony` (Phase 2, only if the SMS gate passes): `SubscriptionManager` reads, plus an SMS `BroadcastReceiver` writing to a native queue drained into `EvidenceSink`. Not created in Phase 1, and no SMS permissions in the manifest. [R]
- Notification listener (Phase 2 gate): a `NotificationListenerService` with an explicit package allow-list taken from `payment_sources.package_name`.
