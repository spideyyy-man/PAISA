import { useCallback, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, Text, TextInput } from 'react-native';
import type { AppError } from '../../domain/errors';
import { err, type Result } from '../../shared/result';
import { Banner, Button, Checkbox, colors, Screen, ScreenHeader, TextField, type } from '../../design-system';
import type { AuthScreen } from '../../app/navigation/routes';
import { enterVault } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import type { VaultHandle } from '../../security/authService';

/** S03 / P-02. Creates the local user and their encrypted vault; the recovery code is shown next. */
export function SignUpScreen({ navigation }: AuthScreen<'SignUp'>) {
  const auth = useSession((s) => s.auth);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [remember, setRemember] = useState(true);
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const phoneRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  const action = useCallback(async (): Promise<Result<{ vault: VaultHandle; recoveryCode: string }, AppError>> => {
    if (!auth) return err({ code: 'storage', message: 'Secure storage is not ready.' });
    if (password !== confirm) return err({ code: 'validation', message: 'Passwords do not match.', fieldErrors: { confirm: 'The passwords do not match.' } });
    return auth.signUp({ phone, displayName: name, password, rememberMe: remember });
  }, [auth, name, phone, password, confirm, remember]);

  const { submit, busy, success, fieldErrors, formError } = useSubmit(action, (r) => void enterVault(r.vault, r.recoveryCode), 300);

  return (
    <Screen background scrollRef={scrollRef} footer={<Button label="Create account" arrow="forward" onPress={submit} loading={busy} success={success} />}>
      <ScreenHeader title="Create your space" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        This account exists only on this phone. Your phone number is just your local sign-in name: it is not verified and never leaves the device.
      </Text>
      <TextField
        label="Your name"
        value={name}
        onChangeText={setName}
        autoComplete="name"
        returnKeyType="next"
        onSubmitEditing={() => phoneRef.current?.focus()}
        error={fieldErrors.displayName}
        placeholder="What should Paisa call you?"
        maxLength={40}
      />
      <TextField
        inputRef={phoneRef}
        label="Phone number"
        prefix="+91"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
        returnKeyType="next"
        onSubmitEditing={() => passwordRef.current?.focus()}
        error={fieldErrors.phone}
        placeholder="98765 43210"
      />
      <TextField
        inputRef={passwordRef}
        label="Password"
        secure
        value={password}
        onChangeText={setPassword}
        autoComplete="new-password"
        returnKeyType="next"
        onSubmitEditing={() => confirmRef.current?.focus()}
        onFocus={() => scrollRef.current?.scrollTo({ y: 180, animated: true })}
        error={fieldErrors.password}
        helper="At least 8 characters, not only digits."
      />
      <TextField
        inputRef={confirmRef}
        label="Confirm password"
        secure
        value={confirm}
        onChangeText={setConfirm}
        autoComplete="new-password"
        returnKeyType="done"
        onSubmitEditing={submit}
        onFocus={() => scrollRef.current?.scrollToEnd({ animated: true })}
        error={fieldErrors.confirm}
      />
      <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
      {formError ? <Banner tone="danger" text={formError} /> : null}
      {busy && !success ? <Text style={type.caption}>Securing your data. This takes a moment…</Text> : null}
    </Screen>
  );
}
