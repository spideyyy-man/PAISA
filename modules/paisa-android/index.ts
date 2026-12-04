import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

export type NativeNotificationEvent = {
  eventId: string;
  packageName: string;
  title: string | null;
  body: string;
  postedAt: number;
  parserVersion: string;
};

export type NativeSharePayload = {
  kind: 'text' | 'image';
  mimeType: string;
  text: string | null;
  fileUri: string | null;
  fileSizeBytes: number | null;
  receivedAt: number;
};

type NativeModuleShape = {
  isNotificationAccessEnabled(): Promise<boolean>;
  openNotificationAccessSettings(): Promise<boolean>;
  getNotificationOwnerUserId(): Promise<string | null>;
  setNotificationOwnerUserId(userId: string | null): Promise<void>;
  drainNotificationSpool(userId: string): Promise<NativeNotificationEvent[]>;
  acknowledgeNotificationSpool(userId: string, eventIds: string[]): Promise<void>;
  getPendingShare(): Promise<NativeSharePayload | null>;
  clearPendingShare(): Promise<void>;
  recognizeTextFromImage(uri: string): Promise<string>;
  scheduleDailyReminder(hour: number, minute: number, enabled: boolean, title: string, body: string, skipDate: string | null): Promise<boolean>;
  cancelDailyReminder(): Promise<void>;
  areNotificationsEnabled(): Promise<boolean>;
};

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeModuleShape>('PaisaAndroid') : null;

export const paisaAndroid = {
  isAvailable: () => native !== null,
  isNotificationAccessEnabled: async (): Promise<boolean> => (native ? native.isNotificationAccessEnabled() : false),
  openNotificationAccessSettings: async (): Promise<boolean> => (native ? native.openNotificationAccessSettings() : false),
  getNotificationOwnerUserId: async (): Promise<string | null> => (native ? native.getNotificationOwnerUserId() : null),
  setNotificationOwnerUserId: async (userId: string | null): Promise<void> => {
    if (native) await native.setNotificationOwnerUserId(userId);
  },
  drainNotificationSpool: async (userId: string): Promise<NativeNotificationEvent[]> =>
    native && userId.trim() ? native.drainNotificationSpool(userId) : [],
  acknowledgeNotificationSpool: async (userId: string, eventIds: string[]): Promise<void> => {
    if (native && userId.trim() && eventIds.length > 0) await native.acknowledgeNotificationSpool(userId, eventIds);
  },
  getPendingShare: async (): Promise<NativeSharePayload | null> => (native ? native.getPendingShare() : null),
  clearPendingShare: async (): Promise<void> => {
    if (native) await native.clearPendingShare();
  },
  recognizeTextFromImage: async (uri: string): Promise<string> => (native ? native.recognizeTextFromImage(uri) : ''),
  /** `skipDate` (YYYY-MM-DD) suppresses that one day; the daily schedule stays alive. */
  scheduleDailyReminder: async (hour: number, minute: number, enabled: boolean, title: string, body: string, skipDate: string | null): Promise<boolean> =>
    native ? native.scheduleDailyReminder(hour, minute, enabled, title, body, skipDate) : false,
  cancelDailyReminder: async (): Promise<void> => {
    if (native) await native.cancelDailyReminder();
  },
  areNotificationsEnabled: async (): Promise<boolean> => (native ? native.areNotificationsEnabled() : false),
};
