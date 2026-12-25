import { PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

export type NativeNotificationEvent = {
  eventId: string;
  packageName: string;
  title: string | null;
  body: string;
  postedAt: number;
  parserVersion: string;
};

/**
 * Counts only: queued events, quarantined unreadable records, events refused while the queue was full or that could not be stored.
 * `connected` is false when Android is not delivering notifications even though access is granted; allow a few seconds after opening Paisa.
 */
export type NativeSpoolHealth = { pending: number; quarantined: number; overflowDropped: number; failed: number; connected: boolean };

export type NativePdfText = { status: 'ok'; text: string } | { status: 'password_required' | 'wrong_password' | 'too_large' | 'unreadable' };

/** Spooled SMS carry `sms:<sender>` in packageName; keep in step with NotificationSpool.SMS_PREFIX. */
export const SMS_SPOOL_PREFIX = 'sms:';

export type NativeSharePayload = {
  kind: 'text' | 'image' | 'pdf';
  mimeType: string;
  text: string | null;
  fileUri: string | null;
  fileSizeBytes: number | null;
  receivedAt: number;
  /** Files in the share; only the first is kept. */
  sharedCount?: number;
};

/** Compact label of how a transaction was captured. Drives the user-facing notification copy. */
export type TrackerSource =
  | 'manual'
  | 'csv_import'
  | 'sms'
  | 'notification'
  | 'share_intent'
  | 'account_aggregator'
  | 'system';

export type NativeTrackedEvent = {
  /** Persistent transaction ID — used for deep-linking, deduplication, and as the notification tag. */
  transactionId: string;
  /** ₹-formatted display string (already localised), e.g. "450.00" (the Kotlin adds the symbol). */
  amountDisplay: string;
  /** 'debit' or 'credit', matches the sign the user sees on the row. */
  direction: 'debit' | 'credit';
  /** Merchant / description / "Payment" / "Income"]. */
  merchant: string;
  /** Owning account label, or null when the transaction is unassigned. */
  accountName: string | null;
  source: TrackerSource;
  /** When the capture was uncertain (unclassified / optional fields incomplete). */
  needsAttention: boolean;
};

type NativeModuleShape = {
  addListener(event: 'onCapture', listener: () => void): { remove(): void };
  isNotificationAccessEnabled(): Promise<boolean>;
  openNotificationAccessSettings(): Promise<boolean>;
  getNotificationOwnerUserId(): Promise<string | null>;
  setNotificationOwnerUserId(userId: string | null): Promise<void>;
  setCaptureSources(sms: boolean, notification: boolean): Promise<void>;
  drainNotificationSpool(userId: string): Promise<NativeNotificationEvent[]>;
  acknowledgeNotificationSpool(userId: string, eventIds: string[]): Promise<void>;
  getNotificationSpoolHealth(userId: string): Promise<NativeSpoolHealth | null>;
  clearNotificationLossCounters(userId: string): Promise<void>;
  purgeNotificationSpool(userId: string): Promise<void>;
  extractPdfText(uri: string, password: string | null): Promise<NativePdfText>;
  getPendingShare(): Promise<NativeSharePayload | null>;
  clearPendingShare(): Promise<void>;
  recognizeTextFromImage(uri: string): Promise<string>;
  scheduleDailyReminder(hour: number, minute: number, enabled: boolean, title: string, body: string, skipDate: string | null): Promise<boolean>;
  cancelDailyReminder(): Promise<void>;
  cancelAllNotifications(): Promise<void>;
  areNotificationsEnabled(): Promise<boolean>;
  isNotificationCaptureAvailable(): Promise<boolean>;
  isSmsCaptureAvailable(): Promise<boolean>;
  isSmsReceiverDeclared(): Promise<boolean>;
  /** Fired only after a transaction has been durably persisted in SQLCipher. */
  showTransactionTracked(event: NativeTrackedEvent): Promise<boolean>;
  /** No-op if no matching notification is visible. */
  cancelTransactionTracked(transactionId: string): Promise<void>;
  cancelCaptureAlerts(): Promise<void>;
  /** Whether the app can post notifications at all (denied → returns false; quiet channel returns true). */
  canNotifyUser(): Promise<boolean>;
  /** Reads the tx id carried by a notification tap and clears it. JS reads this on AppState→active. */
  consumePendingTransaction(): Promise<string | null>;
};

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeModuleShape>('PaisaAndroid') : null;

// Once per process: the dialog re-fires AppState 'active', which re-syncs reminders and would prompt again.
let askedToNotify = false;
async function requestNotificationPermission(): Promise<void> {
  if (askedToNotify || Number(Platform.Version) < 33) return;
  askedToNotify = true;
  await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
}

export const paisaAndroid = {
  isAvailable: () => native !== null,
  isNotificationAccessEnabled: async (): Promise<boolean> => (native ? native.isNotificationAccessEnabled() : false),
  openNotificationAccessSettings: async (): Promise<boolean> => (native ? native.openNotificationAccessSettings() : false),
  getNotificationOwnerUserId: async (): Promise<string | null> => (native ? native.getNotificationOwnerUserId() : null),
  setNotificationOwnerUserId: async (userId: string | null): Promise<void> => {
    if (native) await native.setNotificationOwnerUserId(userId);
  },
  /** Which sources are switched on in Paisa; the other is not read or stored. Both are on until this is first called. */
  setCaptureSources: async (sources: { sms: boolean; notification: boolean }): Promise<void> => {
    if (native) await native.setCaptureSources(sources.sms, sources.notification);
  },
  /** Runs when a payment is caught while Paisa is running; returns the unsubscribe function. */
  addCaptureListener: (listener: () => void): (() => void) => {
    const sub = native?.addListener('onCapture', listener);
    return () => sub?.remove();
  },
  drainNotificationSpool: async (userId: string): Promise<NativeNotificationEvent[]> =>
    native && userId.trim() ? native.drainNotificationSpool(userId) : [],
  acknowledgeNotificationSpool: async (userId: string, eventIds: string[]): Promise<void> => {
    if (native && userId.trim() && eventIds.length > 0) await native.acknowledgeNotificationSpool(userId, eventIds);
  },
  getNotificationSpoolHealth: async (userId: string): Promise<NativeSpoolHealth | null> =>
    native && userId.trim() ? native.getNotificationSpoolHealth(userId) : null,
  /** Sets `overflowDropped` and `failed` back to 0 once the user has read the warning; queued and quarantined records stay. */
  clearNotificationLossCounters: async (userId: string): Promise<void> => {
    if (native && userId.trim()) await native.clearNotificationLossCounters(userId);
  },
  purgeNotificationSpool: async (userId: string): Promise<void> => {
    if (native && userId.trim()) await native.purgeNotificationSpool(userId);
  },
  extractPdfText: async (uri: string, password: string | null): Promise<NativePdfText> =>
    native ? native.extractPdfText(uri, password) : { status: 'unreadable' },
  getPendingShare: async (): Promise<NativeSharePayload | null> => (native ? native.getPendingShare() : null),
  clearPendingShare: async (): Promise<void> => {
    if (native) await native.clearPendingShare();
  },
  recognizeTextFromImage: async (uri: string): Promise<string> => (native ? native.recognizeTextFromImage(uri) : ''),
  /** `skipDate` (YYYY-MM-DD) suppresses that one day; the daily schedule stays alive. */
  scheduleDailyReminder: async (hour: number, minute: number, enabled: boolean, title: string, body: string, skipDate: string | null): Promise<boolean> => {
    if (!native) return false;
    if (enabled) await requestNotificationPermission();
    return native.scheduleDailyReminder(hour, minute, enabled, title, body, skipDate);
  },
  cancelDailyReminder: async (): Promise<void> => {
    if (native) await native.cancelDailyReminder();
  },
  cancelAllNotifications: async (): Promise<void> => {
    if (native) await native.cancelAllNotifications();
  },
  areNotificationsEnabled: async (): Promise<boolean> => (native ? native.areNotificationsEnabled() : false),
  /** Whether the notification listener is in the manifest. */
  isNotificationCaptureAvailable: async (): Promise<boolean> => (native ? native.isNotificationCaptureAvailable() : false),
  /** True once the user grants RECEIVE_SMS. */
  isSmsCaptureAvailable: async (): Promise<boolean> => (native ? native.isSmsCaptureAvailable() : false),
  /** The build includes SMS capture; says nothing about the permission. */
  isSmsReceiverDeclared: async (): Promise<boolean> => (native ? native.isSmsReceiverDeclared() : false),
  requestSmsPermission: async (): Promise<boolean> =>
    native ? (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS)) === PermissionsAndroid.RESULTS.GRANTED : false,
  showTransactionTracked: async (event: NativeTrackedEvent): Promise<boolean> =>
    native ? native.showTransactionTracked(event) : false,
  cancelTransactionTracked: async (transactionId: string): Promise<void> => {
    if (native) await native.cancelTransactionTracked(transactionId);
  },
  cancelCaptureAlerts: async (): Promise<void> => {
    if (native) await native.cancelCaptureAlerts();
  },
  requestNotificationPermission: async (): Promise<void> => {
    if (native) await requestNotificationPermission();
  },
  canNotifyUser: async (): Promise<boolean> => (native ? native.canNotifyUser() : false),
  consumePendingTransaction: async (): Promise<string | null> =>
    native ? native.consumePendingTransaction() : null,
};

export function isTrackerSource(value: string): value is TrackerSource {
  return (
    value === 'manual' ||
    value === 'csv_import' ||
    value === 'sms' ||
    value === 'notification' ||
    value === 'share_intent' ||
    value === 'account_aggregator' ||
    value === 'system'
  );
}

/** Human-readable copy that matches how the source label was actually saved in the database. */
export const TRACKER_SOURCE_LABEL: Record<TrackerSource, string> = {
  manual: 'Added manually',
  csv_import: 'Added from statement import',
  sms: 'Tracked from bank SMS',
  notification: 'Tracked from payment notification',
  share_intent: 'Added from shared receipt',
  account_aggregator: 'Tracked from bank connection',
  system: 'Added automatically',
};
