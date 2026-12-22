import { AppState, type AppStateStatus } from 'react-native';
import { paisaAndroid } from '../../modules/paisa-android';
import type { Clock, CryptoPort, DatabaseOpener, FilePort, Ids, ScreenSecurityPort, SecureStorePort, TrackerPort } from '../application/ports/platform';
import type { AppError } from '../domain/errors';
import { BACKUP_MIME } from '../security/backupFormat';
import { err, ok, type Result } from '../shared/result';
import { createAuthService, type VaultHandle } from '../security/authService';
import { servicesForVault } from './composition';
import { usePreferences } from './state/preferences';
import { useSession } from './state/session';

export type Platform = {
  opener: DatabaseOpener; crypto: CryptoPort; secureStore: SecureStorePort; clock: Clock; ids: Ids;
  files: FilePort; screen: ScreenSecurityPort; appVersion: string;
  tracker?: TrackerPort;
};

let platform: Platform | null = null;
let backgroundedAt: number | null = null;
/** An unconfirmed recovery code held in memory only, so a lock does not lose it (never persisted). */
let heldCode: { userId: string; code: string } | null = null;
/** Set while a system file picker is open: coming back from it must not auto-lock, up to this limit. */
let pickerGrace = false;
const PICKER_LIMIT_MS = 10 * 60_000;
/** Monotonic generation counter: fences in-flight async operations across lock, signOut, switchUser, and boot. */
let sessionEpoch = 0;

export const currentSessionEpoch = (): number => sessionEpoch;

/** Boot: open the registry, try Remember Me, then pick the navigator branch (NAVIGATION_SPEC §2). */
export async function boot(p: Platform): Promise<void> {
  platform = p;
  const epoch = ++sessionEpoch;
  const set = useSession.getState().set;
  try {
    const auth = await createAuthService(p);
    if (epoch !== sessionEpoch) {
      await auth.close().catch(() => undefined);
      return;
    }
    set({ auth });
    const vault = await auth.resume().catch(() => null);
    if (epoch !== sessionEpoch) {
      await vault?.db.close().catch(() => undefined);
      return;
    }
    if (vault) await enterVault(vault);
    else set({ status: 'signedOut' });
  } catch (e) {
    if (epoch === sessionEpoch) {
      set({ status: 'fatal', fatalMessage: e instanceof Error ? e.message : 'Paisa could not open its secure storage.' });
    }
  }
}

/** Builds the vault's services, loads per-user preferences, and routes to onboarding or the app. */
export async function enterVault(vault: VaultHandle, recoveryCode?: string): Promise<void> {
  if (!platform) throw new Error('not booted');
  const epoch = ++sessionEpoch;
  const services = servicesForVault(vault.db, platform.clock, platform.ids, {
    userId: vault.userId,
    isMultiUserDevice: async () => (((await useSession.getState().auth?.listUsers())?.length ?? 0) > 1),
    tracker: platform.tracker,
  });
  try {
    const [privacy, motion, autoLock, onboarded, blockShots, collection, allUsers, ownerId] = await Promise.all([
      services.catalog.getSetting<boolean>('privacy_mode'),
      services.catalog.getSetting<boolean>('reduce_motion'),
      services.catalog.getSetting<number>('auto_lock_minutes'),
      services.catalog.getSetting<number>('onboarding_completed_at'),
      services.catalog.getSetting<boolean>('block_screenshots'),
      services.catalog.collectionHealth(),
      useSession.getState().auth?.listUsers().catch(() => []) ?? Promise.resolve([]),
      paisaAndroid.getNotificationOwnerUserId().catch(() => null),
    ]);
    // Reconcile native notification spool owner against active registry users (cleans up deleted or ERASE-reset owners)
    let activeOwner = ownerId;
    if (activeOwner && allUsers.length > 0 && !allUsers.some((u) => u.id === activeOwner)) {
      await paisaAndroid.setNotificationOwnerUserId(null).catch(() => undefined);
      await paisaAndroid.purgeNotificationSpool(activeOwner).catch(() => undefined);
      activeOwner = null;
    }
    if (!activeOwner && allUsers.length <= 1 && collection.some((c) => (c.source === 'notification' || c.source === 'sms') && c.enabled)) {
      await paisaAndroid.setNotificationOwnerUserId(vault.userId).catch(() => undefined);
    }
    if (epoch !== sessionEpoch) {
      services.events.clear();
      await vault.db.close().catch(() => undefined);
      return;
    }
    usePreferences.getState().set({ privacyMode: !!privacy, reduceMotion: !!motion, autoLockMinutes: autoLock ?? 5, blockScreenshots: !!blockShots });
    // A failing native call must not block sign-in; the toggle in Security shows the saved state.
    await platform.screen.setBlocked(!!blockShots).catch(() => undefined);
    if (epoch !== sessionEpoch) {
      services.events.clear();
      usePreferences.getState().reset();
      await vault.db.close().catch(() => undefined);
      return;
    }
    const held = heldCode?.userId === vault.userId ? heldCode.code : null;
    if (held) heldCode = null;
    useSession.getState().set({ vault, services, pendingRecoveryCode: recoveryCode ?? held, status: onboarded ? 'signedIn' : 'onboarding' });
  } catch (e) {
    services.events.clear();
    await vault.db.close().catch(() => undefined);
    throw e;
  }
}

async function closeVault(): Promise<VaultHandle | null> {
  sessionEpoch++;
  const { vault, services } = useSession.getState();
  services?.events.clear();
  if (vault) await vault.db.close().catch(() => undefined);
  usePreferences.getState().reset();
  return vault;
}

/** A shared receipt nobody has saved yet must not show up under the next profile. */
async function forgetSessionLeftovers(): Promise<void> {
  heldCode = null;
  await paisaAndroid.clearPendingShare().catch(() => undefined);
}

/** Sign out: remove the Remember Me key, close the vault, clear every store (SECURITY_MODEL §9.5). */
export async function signOut(): Promise<void> {
  const { auth } = useSession.getState();
  const vault = await closeVault();
  if (vault && auth) await auth.signOut(vault.userId);
  await forgetSessionLeftovers();
  useSession.getState().set({ vault: null, services: null, pendingRecoveryCode: null, status: 'signedOut', preferredUserId: vault?.userId ?? null });
}

/** Lock keeps the session (Remember Me) but drops the vault from memory. */
export async function lock(): Promise<void> {
  const code = useSession.getState().pendingRecoveryCode;
  const vault = await closeVault();
  if (vault) heldCode = code ? { userId: vault.userId, code } : null;
  useSession.getState().set({ vault: null, services: null, pendingRecoveryCode: null, status: vault?.rememberMe ? 'locked' : 'signedOut', preferredUserId: vault?.userId ?? null });
}

/** Switch user: close this vault but keep its saved sign-in, then show the user picker. */
export async function switchUser(): Promise<void> {
  await closeVault();
  await forgetSessionLeftovers();
  useSession.getState().set({ vault: null, services: null, pendingRecoveryCode: null, status: 'signedOut', preferredUserId: null });
}

export async function unlockRemembered(userId: string): Promise<boolean> {
  const epoch = sessionEpoch;
  const { auth } = useSession.getState();
  const vault = await auth?.resume(userId).catch(() => null);
  if (!vault) return false;
  if (epoch !== sessionEpoch) {
    await vault.db.close().catch(() => undefined);
    return false;
  }
  await enterVault(vault);
  return true;
}

export async function completeOnboarding(): Promise<void> {
  const epoch = sessionEpoch;
  const { services } = useSession.getState();
  if (!services || !platform) return;
  await services.catalog.setSetting('onboarding_completed_at', platform.clock.now());
  if (epoch === sessionEpoch) useSession.getState().set({ status: 'signedIn' });
}

/** Auto-lock after N minutes in the background (SECURITY_MODEL §5). */
export function watchAppState(): () => void {
  const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
    const { status } = useSession.getState();
    if (status !== 'signedIn' && status !== 'onboarding') return;
    if (state === 'background') backgroundedAt = Date.now();
    if (state === 'active' && backgroundedAt) {
      const elapsed = Date.now() - backgroundedAt;
      backgroundedAt = null;
      const limit = usePreferences.getState().autoLockMinutes * 60_000;
      const allowed = pickerGrace ? Math.max(limit, PICKER_LIMIT_MS) : limit;
      pickerGrace = false;
      if (elapsed > allowed) void lock();
    }
  });
  return () => sub.remove();
}

async function withPicker<T>(open: () => Promise<T>): Promise<T> {
  pickerGrace = true;
  try {
    return await open();
  } finally {
    // Android may deliver the picker result before 'active'; then the AppState handler consumes the grace.
    if (backgroundedAt === null) pickerGrace = false;
  }
}

const notSignedIn: AppError = { code: 'storage', message: 'Not signed in.' };

/** W6: FLAG_SECURE on/off, saved per user. */
export async function setScreenshotsBlocked(blocked: boolean): Promise<void> {
  const { services } = useSession.getState();
  if (!services || !platform) return;
  await platform.screen.setBlocked(blocked);
  usePreferences.getState().set({ blockScreenshots: blocked });
  await services.catalog.setSetting('block_screenshots', blocked);
}

/** W5: password check, encrypted file, the user picks a folder, history. A `null` value means the user cancelled the picker. */
export async function exportBackup(password: string): Promise<Result<{ fileName: string } | null, AppError>> {
  const { auth, vault, services } = useSession.getState();
  if (!auth || !vault || !services || !platform) return err(notSignedIn);
  const b = await auth.exportBackup({ userId: vault.userId, password, db: vault.db, appVersion: platform.appVersion });
  if (!b.ok) return b;
  const { files } = platform;
  const saved = await withPicker(() => files.saveText(b.value.fileName, b.value.text, BACKUP_MIME));
  if (!saved) return ok(null);
  await services.catalog.recordBackup({ kind: 'export', fileName: b.value.fileName, sizeBytes: b.value.sizeBytes, sha256: b.value.sha256, schemaVersion: b.value.schemaVersion, appVersion: platform.appVersion });
  return ok({ fileName: b.value.fileName });
}

/** Saves a file through the system folder picker without tripping auto-lock. */
export async function saveFile(name: string, text: string, mime: string) {
  if (!platform) return null;
  const { files } = platform;
  return withPicker(() => files.saveText(name, text, mime));
}

/** Opens the system picker for a backup or statement file. Android rarely knows a MIME type for .paisabackup, so backups accept any file and are validated after reading. */
export async function pickFile(kind: 'backup' | 'csv'): Promise<{ name: string; text: string; size: number } | null> {
  if (!platform) return null;
  const { files } = platform;
  return withPicker(() => files.pickText(kind === 'csv' ? ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.ms-excel'] : ['*/*']));
}

export async function pickPdf(): Promise<{ name: string; uri: string; size: number } | null> {
  if (!platform?.files.pickUri) return null;
  const { files } = platform;
  return withPicker(() => files.pickUri!(['application/pdf']));
}

/** W5, signed in: replace my data. On success the app re-enters the restored vault. */
export async function restoreMyData(input: { password: string; fileText: string; fileName: string; secret: string }): Promise<Result<void, AppError>> {
  const { auth, vault } = useSession.getState();
  if (!auth || !vault || !platform) return err(notSignedIn);
  const r = await auth.restoreReplace({
    userId: vault.userId, password: input.password, fileText: input.fileText, secret: input.secret, rememberMe: vault.rememberMe,
    closeCurrent: async () => void (await closeVault()),
  });
  if (!r.ok) return r;
  await enterVault(r.value);
  await useSession.getState().services?.catalog.recordBackup({
    kind: 'restore', fileName: input.fileName, sizeBytes: input.fileText.length, sha256: null,
    schemaVersion: r.value.schemaVersion ?? 1, appVersion: platform.appVersion,
  });
  return ok(undefined);
}

/** W5, signed out: the backup becomes a new local user; the new recovery code is shown next. */
export async function restoreAsNewUser(input: { fileText: string; fileName: string; secret: string; newPassword: string; rememberMe: boolean }): Promise<Result<void, AppError>> {
  const { auth } = useSession.getState();
  if (!auth || !platform) return err(notSignedIn);
  const r = await auth.restoreAsNewUser(input);
  if (!r.ok) return r;
  await enterVault(r.value.vault, r.value.recoveryCode);
  await useSession.getState().services?.catalog.recordBackup({
    kind: 'restore', fileName: input.fileName, sizeBytes: input.fileText.length, sha256: null,
    schemaVersion: r.value.vault.schemaVersion ?? 1, appVersion: platform.appVersion,
  });
  return ok(undefined);
}

/** W6: password-confirmed erase of this user only, then back to Welcome. */
export async function deleteMyData(password: string): Promise<Result<void, AppError>> {
  const { auth, vault } = useSession.getState();
  if (!auth || !vault) return err(notSignedIn);
  const deletedUserId = vault.userId;
  const r = await auth.deleteUser({ userId: deletedUserId, password, closeCurrent: async () => void (await closeVault()) });
  if (!r.ok) return r;
  await forgetSessionLeftovers();
  // The reminder body can name this user's accounts; the next profile's Home screen reschedules its own.
  await paisaAndroid.cancelDailyReminder().catch(() => undefined);
  await paisaAndroid.cancelAllNotifications().catch(() => undefined);
  const currentOwner = await paisaAndroid.getNotificationOwnerUserId().catch(() => null);
  if (currentOwner === deletedUserId) {
    await paisaAndroid.setNotificationOwnerUserId(null).catch(() => undefined);
  }
  await paisaAndroid.purgeNotificationSpool(deletedUserId).catch(() => undefined);
  await platform?.screen.setBlocked(false).catch(() => undefined);
  useSession.getState().set({ vault: null, services: null, pendingRecoveryCode: null, status: 'signedOut', preferredUserId: null });
  return ok(undefined);
}
