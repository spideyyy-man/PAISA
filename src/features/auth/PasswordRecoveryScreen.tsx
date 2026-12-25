import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { Text, TextInput } from 'react-native';
import { maskPhone, type PhoneE164 } from '../../domain/auth/credentials';
import { validationError, type AppError } from '../../domain/errors';
import { err, ok, type Result } from '../../shared/result';
import { Banner, Button, Checkbox, colors, ListRow, Screen, ScreenHeader, Segmented, TextField, type } from '../../design-system';
import type { AuthScreen } from '../../app/navigation/routes';
import { enterVault } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import { recoveryProblems, resetProblems } from '../../security/authService';

const notReady: AppError = { code: 'storage', message: 'Secure storage is not ready.' };
const MISMATCH = 'The passwords do not match.';

/** S04 / P-04. Offline recovery: recovery code unlock, or explicit confirmed fresh-vault reset when both secrets are lost. */
export function PasswordRecoveryScreen({ navigation, route }: AuthScreen<'PasswordRecovery'>) {
  const auth = useSession((s) => s.auth);
  const [mode, setMode] = useState<'code' | 'erase'>('code');
  const userId = route.params?.userId;
  /** undefined while the person picked on Sign In is looked up. */
  const [user, setUser] = useState<{ displayName: string; phone: PhoneE164 } | null | undefined>(userId ? undefined : null);
  const [typedPhone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [remember, setRemember] = useState(false);

  const phoneRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const codeRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const phraseRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  const phone = user?.phone ?? typedPhone;

  useEffect(() => {
    if (userId) void auth?.listUsers().then((list) => setUser(list.find((u) => u.id === userId) ?? null)).catch(() => setUser(null)); // then the number is typed
  }, [auth, userId]);

  const recoverAction = useCallback(async (): Promise<Result<void, AppError>> => {
    if (!auth) return err(notReady);
    const problems = recoveryProblems({ phone, recoveryCode: code, newPassword: password });
    if (password !== confirm) problems.confirm = MISMATCH;
    if (Object.keys(problems).length) return err(validationError(problems));
    const r = await auth.recoverWithCode({ phone, recoveryCode: code, newPassword: password, rememberMe: remember });
    // The person was picked from the list on this phone, so naming the code as the wrong part reveals nothing.
    if (!r.ok) return user && r.error.code === 'auth_failed' ? err(validationError({ recoveryCode: 'That recovery code is incorrect.' })) : r;
    try {
      await enterVault(r.value);
    } catch {
      return err({ code: 'storage', message: 'Your new password is set, but Paisa could not open your data. Go back and sign in with it.' });
    }
    return ok(undefined);
  }, [auth, user, phone, code, password, confirm, remember]);

  const eraseAction = useCallback(async (): Promise<Result<void, AppError>> => {
    if (!auth) return err(notReady);
    const problems = resetProblems({ phone, newPassword: password, confirmPhrase });
    if (password !== confirm) problems.confirm = MISMATCH;
    if (Object.keys(problems).length) return err(validationError(problems));
    const r = await auth.resetForgottenUser({ phone, newPassword: password, confirmPhrase, rememberMe: remember });
    if (!r.ok) return r;
    try {
      await enterVault(r.value.vault, r.value.recoveryCode);
    } catch {
      return err({ code: 'storage', message: 'Your new password is set, but Paisa could not open your data. Go back and sign in with it.' });
    }
    return ok(undefined);
  }, [auth, phone, password, confirm, confirmPhrase, remember]);

  const recover = useSubmit(recoverAction);
  const erase = useSubmit(eraseAction);
  const busy = recover.busy || erase.busy;
  const { fieldErrors, formError } = mode === 'code' ? recover : erase;
  // As on Sign up: the first wrong field gets the cursor, which scrolls it into view; its own error is then enough.
  const banner = Object.keys(fieldErrors).length ? null : formError;
  useEffect(() => {
    const order = [['phone', phoneRef], ['recoveryCode', codeRef], ['newPassword', passwordRef], ['confirm', confirmRef], ['confirmPhrase', phraseRef]] as const;
    order.find(([field]) => fieldErrors[field])?.[1].current?.focus();
  }, [fieldErrors]);

  /** The person picked on Sign In, or a number field. The full number is never shown (SECURITY_MODEL §9). */
  const who =
    user === undefined ? null : user ? (
      <>
        <ListRow icon="user" title={mode === 'code' ? `Recovering ${user.displayName}` : `Erasing ${user.displayName}’s space`} detail={maskPhone(user.phone)} />
        <Button label="Use another number" variant="ghost" disabled={busy} onPress={() => setUser(null)} />
      </>
    ) : (
      <TextField inputRef={phoneRef} label="Phone number" prefix="+91" value={typedPhone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="username" returnKeyType="next" onSubmitEditing={() => (mode === 'code' ? codeRef : passwordRef).current?.focus()} error={fieldErrors.phone} />
    );

  return (
    <Screen
      footer={
        mode === 'code' ? (
          <Button label="Reset password" arrow="forward" onPress={recover.submit} loading={recover.busy} success={recover.success} failures={recover.failures} />
        ) : (
          <Button label="Erase & start fresh" variant="danger" icon="trash-2" onPress={erase.submit} loading={erase.busy} success={erase.success} failures={erase.failures} />
        )
      }
    >
      <ScreenHeader title="Forgot password" onBack={() => (busy ? undefined : navigation.goBack())} />
      <Segmented
        label="Recovery method"
        value={mode}
        onChange={(m) => {
          if (busy) return;
          setMode(m);
          recover.reset();
          erase.reset();
          setPassword('');
          setConfirm('');
          setConfirmPhrase('');
        }}
        options={[
          { value: 'code', label: 'Have recovery code' },
          { value: 'erase', label: 'Lost recovery code' },
        ]}
      />

      {mode === 'code' ? (
        <>
          <Text style={[type.body, { color: colors.grey }]}>
            Paisa works offline, so there is no server reset. Enter the recovery code you saved when you created your account to unlock your existing data and set a new password.
          </Text>
          {who}
          <TextField inputRef={codeRef} label="Recovery code" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} autoComplete="off" importantForAutofill="no" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-X" returnKeyType="next" onSubmitEditing={() => passwordRef.current?.focus()} error={fieldErrors.recoveryCode} />
          <TextField inputRef={passwordRef} label="New password" secure value={password} onChangeText={setPassword} autoComplete="new-password" returnKeyType="next" onSubmitEditing={() => confirmRef.current?.focus()} error={fieldErrors.newPassword} helper="At least 8 characters, not only digits." />
          <TextField inputRef={confirmRef} label="Confirm new password" secure value={confirm} onChangeText={setConfirm} autoComplete="new-password" returnKeyType="done" onSubmitEditing={recover.submit} error={fieldErrors.confirm} />
          <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
        </>
      ) : (
        <>
          <Banner
            tone="danger"
            text="Without your password or recovery code, your encrypted vault cannot be decrypted by anyone. Resetting permanently erases that locked vault on this phone and creates a brand-new empty space with a new recovery code. Other local users on this phone are not affected."
          />
          <Button label="Check my backup first" variant="secondary" icon="hard-drive-upload" disabled={busy} onPress={() => navigation.navigate('Restore')} />
          <Text style={type.caption}>Have a backup file? Check here first that it opens. Then erase, finish or skip setup, and restore it from Settings &gt; Restore.</Text>
          {who}
          <TextField inputRef={passwordRef} label="New password" secure value={password} onChangeText={setPassword} autoComplete="new-password" returnKeyType="next" onSubmitEditing={() => confirmRef.current?.focus()} error={fieldErrors.newPassword} helper="At least 8 characters, not only digits." />
          <TextField inputRef={confirmRef} label="Confirm new password" secure value={confirm} onChangeText={setConfirm} autoComplete="new-password" returnKeyType="next" onSubmitEditing={() => phraseRef.current?.focus()} error={fieldErrors.confirm} />
          {/* The keyboard only closes here: erasing takes a press on the red button. */}
          <TextField inputRef={phraseRef} label="Type ERASE to confirm" value={confirmPhrase} onChangeText={setConfirmPhrase} autoCapitalize="characters" autoCorrect={false} autoComplete="off" importantForAutofill="no" placeholder="ERASE" returnKeyType="done" error={fieldErrors.confirmPhrase} />
          <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
        </>
      )}
      {banner ? <Banner tone="danger" text={banner} /> : null}
    </Screen>
  );
}
