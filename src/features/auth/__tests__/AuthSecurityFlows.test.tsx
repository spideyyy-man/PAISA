import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { BackHandler } from 'react-native';
import { boot, enterVault, lock } from '../../../app/sessionController';
import { usePreferences } from '../../../app/state/preferences';
import { useSession } from '../../../app/state/session';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../../test/platformNode';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { memoryOpener } from '../../../../test/sqliteNode';
import { PasswordRecoveryScreen } from '../PasswordRecoveryScreen';
import { LockScreen } from '../LockScreen';
import { RecoveryCodeScreen } from '../RecoveryCodeScreen';
import { SignInScreen } from '../SignInScreen';
import { SignUpScreen } from '../SignUpScreen';
import { IntroScreen } from '../../onboarding/IntroScreen';
import { OnboardingAccountsScreen } from '../../onboarding/OnboardingAccountsScreen';
import { OnboardingReviewScreen } from '../../onboarding/OnboardingReviewScreen';
import { SecurityScreen } from '../../settings/ProfileSecurityScreens';
import { DeleteDataScreen } from '../../settings/DeleteDataScreen';

async function bootTestSession(saveText: () => Promise<{ uri: string } | null> = async () => ({ uri: 'file:///backup' })) {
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
    files: { pickText: async () => null, saveText },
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
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'fresh-tiger-89');
    await fireEvent.changeText(screen.getByLabelText('Type ERASE to confirm'), 'ERASE');
    await fireEvent.press(screen.getByRole('button', { name: 'Erase & start fresh' }));

    // One mistyped character must not become the new password.
    await waitFor(() => expect(screen.getAllByText('The passwords do not match.').length).toBeGreaterThan(0));
    expect(opener.files.has(oldFile)).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'fresh-tiger-88');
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

const route = (name: string, params?: object) => ({ key: name, name, params }) as never;

/** Asha's vault, closed again; `brokenOnce` makes the next read of her settings fail, as a passing storage error would. */
async function asha(rememberMe = false) {
  const t = await bootTestSession();
  const created = await t.auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe });
  if (!created.ok) throw new Error();
  const { userId } = created.value.vault;
  const db = t.opener.files.get(`vault_${userId}.db`)!.db;
  const get = db.get.bind(db);
  const brokenOnce = () => {
    db.get = async <T,>(sql: string, p?: never) => {
      if (!sql.includes('app_settings')) return get<T>(sql, p);
      db.get = get;
      throw new Error('disk I/O error');
    };
  };
  return { ...t, userId, recoveryCode: created.value.recoveryCode, vault: created.value.vault, brokenOnce };
}

describe('first run: errors and ways back', () => {
  afterEach(() => jest.restoreAllMocks());

  it('Sign in shows an error and can be tried again when the vault does not open', async () => {
    const t = await asha();
    t.brokenOnce();
    useSession.getState().set({ status: 'signedOut', preferredUserId: null });
    const nav = fakeNavigation();
    await renderUi(<SignInScreen navigation={nav.nav} route={route('SignIn')} />);
    await waitFor(() => expect(screen.getByText('Asha')).toBeTruthy());

    await fireEvent.changeText(screen.getByLabelText('Password'), 'wrong-pass-1');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByText('That password is incorrect.')).toBeTruthy());

    await fireEvent.changeText(screen.getByLabelText('Password'), 'green-mango-42');
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(useSession.getState().status).toBe('signedOut');

    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(useSession.getState().status).toBe('onboarding'));
  });

  it('Lock names the user and offers the password when the saved sign-in fails', async () => {
    const t = await asha(true);
    await enterVault(t.vault);
    await lock();
    t.brokenOnce();
    await renderUi(<LockScreen />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue as Asha' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Continue as Asha' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Continue as Asha' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Use password or switch user' }));
    expect(useSession.getState()).toMatchObject({ status: 'signedOut', preferredUserId: t.userId });
  });

  it('Sign up reports every wrong field together', async () => {
    await bootTestSession();
    await renderUi(<SignUpScreen navigation={fakeNavigation().nav} route={route('SignUp')} />);
    await fireEvent.changeText(screen.getByLabelText('Phone number'), '123');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'green-mango-42');
    await fireEvent.press(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(screen.getByText('Tell us what to call you.')).toBeTruthy());
    expect(screen.getByText('Enter a 10-digit mobile number, or include the country code.')).toBeTruthy();
    expect(screen.getByText('The passwords do not match.')).toBeTruthy();
  });

  it('Forgot password reports every wrong field together', async () => {
    await bootTestSession();
    await renderUi(<PasswordRecoveryScreen navigation={fakeNavigation().nav} route={route('PasswordRecovery')} />);
    await fireEvent.changeText(screen.getByLabelText('Phone number'), '123');
    await fireEvent.changeText(screen.getByLabelText('New password'), 'green-mango-42');
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));
    // Once each: the fields say it, so there is no banner.
    await waitFor(() => expect(screen.getByText('Enter your recovery code.')).toBeTruthy());
    expect(screen.getByText('Enter a 10-digit mobile number, or include the country code.')).toBeTruthy();
    expect(screen.getByText('The passwords do not match.')).toBeTruthy();
  });

  it('Sign in falls back to typing the number when the people on this phone cannot be read', async () => {
    const { auth } = await bootTestSession();
    jest.spyOn(auth, 'listUsers').mockRejectedValue(new Error('disk'));
    await renderUi(<SignInScreen navigation={fakeNavigation().nav} route={route('SignIn')} />);
    expect(await screen.findByLabelText('Phone number')).toBeTruthy();
  });

  it('Forgot password keeps the user picked on Sign in, and explains a mistyped code', async () => {
    const t = await asha();
    await renderUi(<PasswordRecoveryScreen navigation={fakeNavigation().nav} route={route('PasswordRecovery', { userId: t.userId })} />);
    await waitFor(() => expect(screen.getByText('Recovering Asha')).toBeTruthy());
    expect(screen.queryByLabelText('Phone number')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Recovery code'), t.recoveryCode.slice(0, -1));
    await fireEvent.changeText(screen.getByLabelText('New password'), 'fresh-tiger-88');
    await fireEvent.changeText(screen.getByLabelText('Confirm new password'), 'fresh-tiger-88');
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(screen.getAllByText(/You entered 25/).length).toBeGreaterThan(0));
    await fireEvent.changeText(screen.getByLabelText('Recovery code'), '0'.repeat(26));
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(screen.getAllByText('That recovery code is incorrect.').length).toBeGreaterThan(0));
    await fireEvent.changeText(screen.getByLabelText('Recovery code'), t.recoveryCode);
    await fireEvent.press(screen.getByRole('button', { name: 'Reset password' }));
    await waitFor(() => expect(useSession.getState().status).toBe('onboarding'));
  });
});

describe('saving the recovery code', () => {
  let back: () => boolean | null | undefined;
  beforeEach(() => {
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, handler) => {
      back = handler as typeof back;
      return { remove: () => undefined } as never;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  async function codeOnScreen(saveText?: () => Promise<{ uri: string } | null>) {
    const t = await bootTestSession(saveText);
    const created = await t.auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    if (!created.ok) throw new Error();
    await enterVault(created.value.vault, created.value.recoveryCode);
    const nav = fakeNavigation();
    const view = await renderUi(<RecoveryCodeScreen navigation={nav.nav} />);
    return { ...t, nav, view, userId: created.value.vault.userId };
  }
  const done = () => screen.getByRole('button', { name: 'I have saved it' });

  it('is hidden from screenshots, and Back does not throw it away', async () => {
    const t = await codeOnScreen();
    expect(t.blockedCalls.at(-1)).toBe(true);
    await act(async () => void expect(back()).toBe(true));
    expect(screen.getByText(/Save this code first/)).toBeTruthy();
    expect(useSession.getState().pendingRecoveryCode).toBeTruthy();
    await t.view.unmount();
    expect(t.blockedCalls.at(-1)).toBe(false);
  });

  it('can be kept as a file instead of typing it back', async () => {
    let result: 'cancel' | 'fail' | 'ok' = 'cancel';
    const t = await codeOnScreen(async () => {
      if (result === 'fail') throw new Error('EACCES');
      return result === 'ok' ? { uri: 'file:///code' } : null;
    });
    const save = () => fireEvent.press(screen.getByRole('button', { name: 'Save as a file' }));
    await save();
    await waitFor(() => expect(done().props.accessibilityState.disabled).toBe(true));
    result = 'fail';
    await save();
    await waitFor(() => expect(screen.getByText(/could not be saved/)).toBeTruthy());
    expect(done().props.accessibilityState.disabled).toBe(true);
    result = 'ok';
    await save();
    await waitFor(() => expect(screen.getByText(/Move this file off this phone/)).toBeTruthy());
    await fireEvent.press(done());
    expect(useSession.getState().pendingRecoveryCode).toBeNull();
    await waitFor(async () => expect(await t.auth.recoveryCodeUnsaved(t.userId)).toBe(false));
  });

  it('accepts the letter O for a zero when typed back', async () => {
    await codeOnScreen();
    await act(async () => useSession.getState().set({ pendingRecoveryCode: 'AAAAA-BBBBB-0C1DE-FFFFF-GGGGG-H' }));
    await fireEvent.changeText(screen.getByLabelText('Type the 3rd group to confirm'), 'ocide');
    await fireEvent.press(done());
    expect(useSession.getState().pendingRecoveryCode).toBeNull();
  });

  it('asks for a new code when the first was never saved, and can wait', async () => {
    const t = await asha();
    await enterVault(t.vault);
    expect(useSession.getState().recoveryCodeMissing).toBe(true);
    const calls: string[] = [];
    await renderUi(<RecoveryCodeScreen navigation={{ canGoBack: () => false, goBack: () => undefined, replace: (r) => void calls.push(r) }} />);
    expect(screen.getByText(/did not finish saving/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Do this later' }));
    expect(calls).toEqual(['Intro']);
    expect(await t.auth.recoveryCodeUnsaved(t.userId)).toBe(true);
  });
});

describe('onboarding', () => {
  afterEach(() => jest.restoreAllMocks());

  it('can be skipped without an account', async () => {
    const t = await asha();
    await enterVault(t.vault);
    const nav = fakeNavigation();
    await renderUi(<OnboardingAccountsScreen navigation={nav.nav} route={route('Accounts')} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Skip for now' })).toBeTruthy());
    await fireEvent.press(screen.getByRole('button', { name: 'Skip for now' }));
    expect(nav.calls).toContainEqual(['navigate', 'Review']);
  });

  it('can be left by signing out', async () => {
    const t = await asha();
    await enterVault(t.vault);
    const nav = { navigate: () => undefined, isFocused: () => true } as never;
    await renderUi(<IntroScreen navigation={nav} route={route('Intro')} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    // The dialog sits in the page, above the footer.
    await fireEvent.press(screen.getAllByRole('button', { name: 'Sign out' })[0]!);
    await waitFor(() => expect(useSession.getState()).toMatchObject({ status: 'signedOut', hasUsers: true }));
  });

  it('shows a failed save on Review and lets the user try again', async () => {
    const t = await asha();
    await enterVault(t.vault);
    const { catalog } = useSession.getState().services!;
    jest.spyOn(catalog, 'setSetting').mockRejectedValueOnce(new Error('Could not save.'));
    await renderUi(<OnboardingReviewScreen navigation={fakeNavigation().nav} route={route('Review')} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() => expect(screen.getByText('Could not save.')).toBeTruthy());
    expect(useSession.getState().status).toBe('onboarding');
    await fireEvent.press(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() => expect(useSession.getState().status).toBe('signedIn'));
  });
});
