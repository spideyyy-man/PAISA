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
  drainNotificationSpool(): Promise<NativeNotificationEvent[]>;
  acknowledgeNotificationSpool(eventIds: string[]): Promise<void>;
  getPendingShare(): Promise<NativeSharePayload | null>;
  clearPendingShare(): Promise<void>;
  recognizeTextFromImage(uri: string): Promise<string>;
  scheduleDailyReminder(hour: number, minute: number, enabled: boolean, title: string, body: string): Promise<boolean>;
  cancelDailyReminder(): Promise<void>;
  areNotificationsEnabled(): Promise<boolean>;
};

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeModuleShape>('PaisaAndroid') : null;

export const paisaAndroid = {
  isAvailable: () => native !== null,
  isNotificationAccessEnabled: async (): Promise<boolean> => (native ? native.isNotificationAccessEnabled() : false),
  openNotificationAccessSettings: async (): Promise<boolean> => (native ? native.openNotificationAccessSettings() : false),
  drainNotificationSpool: async (): Promise<NativeNotificationEvent[]> => (native ? native.drainNotificationSpool() : []),
  acknowledgeNotificationSpool: async (eventIds: string[]): Promise<void> => {
    if (native && eventIds.length > 0) await native.acknowledgeNotificationSpool(eventIds);
  },
  getPendingShare: async (): Promise<NativeSharePayload | null> => (native ? native.getPendingShare() : null),
  clearPendingShare: async (): Promise<void> => {
    if (native) await native.clearPendingShare();
  },
  recognizeTextFromImage: async (uri: string): Promise<string> => (native ? native.recognizeTextFromImage(uri) : ''),
  scheduleDailyReminder: async (hour: number, minute: number, enabled: boolean, title: string, body: string): Promise<boolean> =>
    native ? native.scheduleDailyReminder(hour, minute, enabled, title, body) : false,
  cancelDailyReminder: async (): Promise<void> => {
    if (native) await native.cancelDailyReminder();
  },
  areNotificationsEnabled: async (): Promise<boolean> => (native ? native.areNotificationsEnabled() : false),
};
