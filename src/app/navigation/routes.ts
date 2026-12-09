import type { NavigatorScreenParams } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { LocalDateRange } from '../../domain/dates/localDate';
import type { TxStatus, TxType } from '../../domain/transactions/transaction';

/** Filter values only, never entities (NAVIGATION_SPEC §5). */
export type TransactionFilterParams = {
  range?: LocalDateRange;
  types?: TxType[];
  statuses?: TxStatus[];
  accountIds?: string[];
  categoryIds?: string[];
  label?: string;
};

export type DeferredFeature =
  | 'import' | 'importMapping' | 'importPreview' | 'importReconcile' | 'reconcile' | 'unmatched' | 'duplicates' | 'backup' | 'restore' | 'deleteData';

export type AuthStackParams = {
  Welcome: undefined;
  SignIn: { userId?: string } | undefined;
  SignUp: undefined;
  PasswordRecovery: undefined;
  Restore: { feature?: DeferredFeature } | undefined;
};

export type OnboardingParams = {
  RecoveryCode: undefined;
  Intro: undefined;
  Accounts: undefined;
  AccountForm: { id?: string } | undefined;
  PaymentSources: undefined;
  Collection: undefined;
  Review: undefined;
};

export type TabParams = {
  Home: undefined;
  Transactions: { filters?: TransactionFilterParams; nonce?: number } | undefined;
  Accounts: undefined;
  Analytics: undefined;
};

export type AppStackParams = {
  MainTabs: NavigatorScreenParams<TabParams>;
  RecoveryCode: undefined;
  AddTransaction: { type?: 'expense' | 'income' | 'transfer' | 'refund'; accountId?: string; refundOfId?: string } | undefined;
  EditTransaction: { id: string };
  TransactionDetails: { id: string };
  ClassifyQueue: undefined;
  AccountDetails: { id: string };
  AccountForm: { id?: string } | undefined;
  Notifications: undefined;
  CategoryReport: undefined;
  UnmatchedReview: undefined;
  DuplicateReview: undefined;
  ImportStatement: { accountId?: string } | undefined;
  ImportHistory: undefined;
  Reconcile: { accountId?: string } | undefined;
  Backup: undefined;
  Restore: undefined;
  DeleteData: undefined;
  Settings: undefined;
  Profile: undefined;
  Security: undefined;
  ChangePassword: undefined;
  Categories: undefined;
  PaymentSources: undefined;
  Collection: undefined;
  CollectionHealth: undefined;
  ShareReceipt: undefined;
  Preferences: undefined;
  About: undefined;
  Deferred: { feature: DeferredFeature };
};

export type AppScreen<K extends keyof AppStackParams> = NativeStackScreenProps<AppStackParams, K>;
export type AuthScreen<K extends keyof AuthStackParams> = NativeStackScreenProps<AuthStackParams, K>;
export type OnboardingScreen<K extends keyof OnboardingParams> = NativeStackScreenProps<OnboardingParams, K>;

let nonce = 0;
/** Unique token so a deep link with the same filters still re-applies them (NAVIGATION_SPEC §6). */
export const nextNonce = (): number => ++nonce;
