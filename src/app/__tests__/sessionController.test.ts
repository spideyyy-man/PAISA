import { AppState, type AppStateStatus } from 'react-native';
import { paisaAndroid } from '../../../modules/paisa-android';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { memoryOpener } from '../../../test/sqliteNode';
import { boot, confirmRecoveryCode, deleteMyData, enterVault, lock, pickFile, restoreAsNewUser, retryBoot, signOut, switchUser, unlockRemembered, watchAppState } from '../sessionController';
import { usePreferences } from '../state/preferences';
import { useSession } from '../state/session';

let picker: () => Promise<null> = async () => null;

async function signedIn() {
  await boot({
    opener: memoryOpener(), crypto: testCrypto, secureStore: memorySecureStore(), clock: fixedClock(), ids: nodeIds,
    files: { pickText: () => picker(), saveText: async () => null },
    screen: { setBlocked: async () => undefined }, appVersion: '1.0.0',
  });
  const r = await useSession.getState().auth!.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: true });
  if (!r.ok) throw new Error();
  await enterVault(r.value.vault, r.value.recoveryCode);
  return r.value;
}

afterEach(() => jest.restoreAllMocks());

describe('sessionController', () => {
  it('keeps an unconfirmed recovery code across lock and unlock', async () => {
    const { vault, recoveryCode } = await signedIn();
    await lock();
    expect(useSession.getState().pendingRecoveryCode).toBeNull();
    expect(await unlockRemembered(vault.userId)).toBe(true);
    expect(useSession.getState().pendingRecoveryCode).toBe(recoveryCode);
  });

  it('remembers that a recovery code was never confirmed, without keeping the code', async () => {
    const { vault } = await signedIn();
    const { auth } = useSession.getState();
    await signOut(); // the code in memory is gone, as after a restart
    const again = async () => {
      const r = await auth!.signIn({ phone: '9876543210', password: 'green-mango-42', rememberMe: true });
      if (!r.ok) throw new Error(r.error.message);
      await enterVault(r.value);
      return useSession.getState();
    };
    expect(await again()).toMatchObject({ pendingRecoveryCode: null, recoveryCodeMissing: true });
    confirmRecoveryCode();
    await signOut();
    expect(await again()).toMatchObject({ recoveryCodeMissing: false });
    expect(await auth!.recoveryCodeUnsaved(vault.userId)).toBe(false);
  });

  it('never shows hidden amounts while the signed-in screens are still up', async () => {
    const leave = { signOut, lock, switchUser, delete: () => deleteMyData('green-mango-42') };
    for (const [name, run] of Object.entries(leave)) {
      await signedIn();
      usePreferences.getState().set({ privacyMode: true });
      const seen: string[] = [];
      const stop = usePreferences.subscribe((p) => void (p.privacyMode || seen.push(useSession.getState().status)));
      await run();
      stop();
      expect({ name, seen }).toEqual({ name, seen: [name === 'lock' ? 'locked' : 'signedOut'] });
    }
  });

  it('knows whether anyone uses Paisa on this phone', async () => {
    await signedIn();
    await signOut();
    expect(useSession.getState().hasUsers).toBe(true);
    await signedIn();
    await deleteMyData('green-mango-42');
    expect(useSession.getState().hasUsers).toBe(false);
  });

  it('explains a failed start plainly and can try again', async () => {
    const opener = memoryOpener();
    const open = jest.spyOn(opener, 'open').mockRejectedValueOnce(new Error('SQLITE_IOERR 522'));
    const secureStore = memorySecureStore();
    await secureStore.set('paisa.registry.key', '00'.repeat(32));
    await boot({
      opener, crypto: testCrypto, secureStore, clock: fixedClock(), ids: nodeIds,
      files: { pickText: async () => null, saveText: async () => null }, screen: { setBlocked: async () => undefined }, appVersion: '1.0.0',
    });
    expect(useSession.getState()).toMatchObject({ status: 'fatal', fatalMessage: 'Paisa could not open its secure storage.' });
    await retryBoot();
    expect(open).toHaveBeenCalledTimes(2);
    expect(useSession.getState()).toMatchObject({ status: 'signedOut', hasUsers: false });
  });

  it('sends the user to sign in when a restored backup is saved but does not open', async () => {
    const { vault, recoveryCode } = await signedIn();
    await signOut();
    const fail = async () => {
      throw new Error('SQLITE_IOERR 522');
    };
    const db = { get: fail, all: fail, run: fail, close: async () => undefined } as never;
    jest.spyOn(useSession.getState().auth!, 'restoreAsNewUser').mockResolvedValue({ ok: true, value: { vault: { ...vault, db }, recoveryCode } });
    const r = await restoreAsNewUser({ fileText: '', fileName: 'a.paisabackup', secret: 's', newPassword: 'new-pass-word-5', rememberMe: false });
    expect(!r.ok && r.error.message).toMatch(/was restored but could not be opened.*sign in with your new password/);
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('tells Android which capture sources are on, for the profile that owns capture', async () => {
    const { vault } = await signedIn();
    const sources = jest.spyOn(paisaAndroid, 'setCaptureSources').mockResolvedValue();
    const owner = jest.spyOn(paisaAndroid, 'getNotificationOwnerUserId').mockResolvedValue(vault.userId);
    await lock();
    await unlockRemembered(vault.userId);
    expect(sources).toHaveBeenCalledWith({ sms: false, notification: false });
    sources.mockClear();
    owner.mockResolvedValue(null);
    await lock();
    await unlockRemembered(vault.userId);
    expect(sources).not.toHaveBeenCalled();
  });

  it('drops a pending share on sign-out, switch and delete, and cancels reminders on delete', async () => {
    const clear = jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const cancel = jest.spyOn(paisaAndroid, 'cancelDailyReminder').mockResolvedValue();
    const cancelAll = jest.spyOn(paisaAndroid, 'cancelAllNotifications').mockResolvedValue();
    await signedIn();
    await signOut();
    await signedIn();
    await switchUser();
    await signedIn();
    expect((await deleteMyData('green-mango-42')).ok).toBe(true);
    expect(clear).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalled();
    expect(cancelAll).toHaveBeenCalled();
  });

  it('does not auto-lock on return from a file picker, up to ten minutes', async () => {
    let change: (s: AppStateStatus) => void = () => undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_e, cb) => {
      change = cb as typeof change;
      return { remove: () => undefined } as never;
    });
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    await signedIn();
    const stop = watchAppState();
    const away = async (minutes: number) => {
      picker = async () => {
        change('background');
        now += minutes * 60_000;
        return null;
      };
      await pickFile('backup');
      change('active');
      await new Promise((r) => setTimeout(r, 0));
      return useSession.getState().status;
    };
    expect(await away(8)).not.toBe('locked');
    expect(await away(11)).toBe('locked');
    stop();
  });
});
