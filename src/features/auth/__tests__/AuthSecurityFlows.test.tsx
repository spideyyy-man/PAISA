import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { boot, enterVault } from '../../../app/sessionController';
import { usePreferences } from '../../../app/state/preferences';
import { useSession } from '../../../app/state/session';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../../test/platformNode';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { memoryOpener } from '../../../../test/sqliteNode';
import { PasswordRecoveryScreen } from '../PasswordRecoveryScreen';
import { RecoveryCodeScreen } from '../RecoveryCodeScreen';
import { SecurityScreen } from '../../settings/ProfileSecurityScreens';
import { DeleteDataScreen } from '../../settings/DeleteDataScreen';

async function bootTestSession() {
  const opener = memoryOpener();
  const secureStore = memorySecureStore();
  const clock = fixedClock();
  const blockedCalls: boolean[] = [];
  await boot({
    opener,
    crypto: testCrypto,
    secureStore,
    clock,
    ids: nodeIds,
    files: { pickText: async () => null, saveText: async () => ({ uri: 'file:///backup' }) },
    screen: { setBlocked: async (b) => void blockedCalls.push(b) },
    appVersion: '1.0.0',
  });
  return { opener, secureStore, clock, blockedCalls, auth: useSession.getState().auth! };
}

describe('Auth & Security completion flows (Step 1 / W6)', () => {
  it('PasswordRecoveryScreen erases a locked vault and starts fresh when ERASE is typed', async () => {
    const { auth, opener } = await bootTestSession();
    const created = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    if (!created.ok) throw new Error();
    const oldFile = `vault_${created.value.vault.userId}.db`;
    await created.value.vault.db.close();
    useSession.getState().set({ vault: null, services: null, status: 'signedOut', pendingRecoveryCode: null });

    const nav = fakeNavigation();
    await renderUi(<PasswordRecoveryScreen navigation={nav.nav} route={{ key: 'PasswordRecovery', name: 'PasswordRecovery' } as never} />);

    await fireEvent.press(screen.getByRole('radio', { name: 'Lost recovery code' }));
    await waitFor(() => expect(screen.getByLabelText('Type ERASE to confirm')).toBeTruthy());
    await fireEvent.changeText(screen.getByLabelText('Phone number'), '9876543210');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'fresh-tiger-88');
    await fireEvent.changeText(screen.getByLabelText('Type ERASE to confirm'), 'ERASE');
    await fireEvent.press(screen.getByRole('button', { name: 'Erase & start fresh' }));

    await waitFor(() => expect(useSession.getState().pendingRecoveryCode).toBeTruthy(), { timeout: 3000 });
    expect(opener.files.has(oldFile)).toBe(false);
    expect(useSession.getState().status).toBe('onboarding');
  });

  it('SecurityScreen toggles screenshot & Recents protection (FLAG_SECURE)', async () => {
    const { auth, blockedCalls } = await bootTestSession();
    const created = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    if (!created.ok) throw new Error();
    await enterVault(created.value.vault);

    const nav = fakeNavigation();
    await renderUi(<SecurityScreen navigation={nav.nav} route={{ key: 'Security', name: 'Security' } as never} />);

    const toggle = screen.getByRole('switch', { name: 'Block screenshots' });
    await fireEvent.press(toggle);

    await waitFor(() => expect(usePreferences.getState().blockScreenshots).toBe(true));
    expect(blockedCalls).toContain(true);
  });

  it('RecoveryCodeScreen regenerates a recovery code after verifying the password', async () => {
    const { auth } = await bootTestSession();
    const created = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    if (!created.ok) throw new Error();
    await enterVault(created.value.vault);
    useSession.getState().set({ pendingRecoveryCode: null });

    const nav = fakeNavigation();
    await renderUi(<RecoveryCodeScreen navigation={nav.nav} />);

    await fireEvent.changeText(screen.getByLabelText('Current password'), 'green-mango-42');
    await fireEvent.press(screen.getByRole('button', { name: 'Generate new code' }));

    await waitFor(() => expect(useSession.getState().pendingRecoveryCode).toBeTruthy(), { timeout: 3000 });
    expect(screen.getByText('Save your recovery code')).toBeTruthy();
  });

  it('DeleteDataScreen erases only the signed-in user after password + DELETE confirmation', async () => {
    const { auth, opener } = await bootTestSession();
    const asha = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    const bob = await auth.signUp({ phone: '9123456780', displayName: 'Bob', password: 'red-apple-99', rememberMe: false });
    if (!asha.ok || !bob.ok) throw new Error();
    await bob.value.vault.db.close();
    await enterVault(asha.value.vault);
    const ashaFile = `vault_${asha.value.vault.userId}.db`;
    const bobFile = `vault_${bob.value.vault.userId}.db`;

    const nav = fakeNavigation();
    await renderUi(<DeleteDataScreen navigation={nav.nav} route={{ key: 'DeleteData', name: 'DeleteData' } as never} />);

    await fireEvent.changeText(screen.getByLabelText('Current password'), 'green-mango-42');
    await fireEvent.changeText(screen.getByLabelText('Type DELETE to confirm'), 'DELETE');
    await fireEvent.press(screen.getByRole('button', { name: 'Delete my data permanently' }));

    await waitFor(() => expect(useSession.getState().status).toBe('signedOut'), { timeout: 3000 });
    expect(opener.files.has(ashaFile)).toBe(false);
    expect(opener.files.has(bobFile)).toBe(true);
  });
});
