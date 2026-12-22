import { AppState, type AppStateStatus } from 'react-native';
import { paisaAndroid } from '../../../modules/paisa-android';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { memoryOpener } from '../../../test/sqliteNode';
import { boot, deleteMyData, enterVault, lock, pickFile, signOut, switchUser, unlockRemembered, watchAppState } from '../sessionController';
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
