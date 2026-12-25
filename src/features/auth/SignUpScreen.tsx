import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { ScrollView, Text, TextInput } from 'react-native';
import { validationError, type AppError } from '../../domain/errors';
import { err, ok, type Result } from '../../shared/result';
import { Banner, Button, Checkbox, colors, Screen, ScreenHeader, TextField, type, useMotionOff } from '../../design-system';
import type { AuthScreen } from '../../app/navigation/routes';
import { enterVault } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import { newUserProblems } from '../../security/authService';

/** S03 / P-02. Creates the local user and their encrypted vault; the recovery code is shown next. */
export function SignUpScreen({ navigation }: AuthScreen<'SignUp'>) {
  const auth = useSession((s) => s.auth);
  const motionOff = useMotionOff();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [remember, setRemember] = useState(true);
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const nameRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const phoneRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  const action = useCallback(async (): Promise<Result<void, AppError>> => {
    if (!auth) return err({ code: 'storage', message: 'Secure storage is not ready.' });
    const problems = newUserProblems({ phone, displayName: name, password });
    if (password !== confirm) problems.confirm = 'The passwords do not match.';
    if (Object.keys(problems).length) return err(validationError(problems));
    const r = await auth.signUp({ phone, displayName: name, password, rememberMe: remember });
    if (!r.ok) return r;
    try {
      await enterVault(r.value.vault, r.value.recoveryCode);
    } catch {
      return err({ code: 'storage', message: 'Your space was created but could not be opened. Go back and sign in.' });
    }
    return ok(undefined);
  }, [auth, name, phone, password, confirm, remember]);

  const { submit, busy, success, fieldErrors, formError, failures } = useSubmit(action);
  // The first wrong field gets the cursor, which also scrolls it into view; its own error is then enough.
  const banner = Object.keys(fieldErrors).length ? null : formError;
  useEffect(() => {
    const first = ([['displayName', nameRef], ['phone', phoneRef], ['password', passwordRef], ['confirm', confirmRef]] as const).find(([field]) => fieldErrors[field]);
    first?.[1].current?.focus();
  }, [fieldErrors]);

  return (
    <Screen background scrollRef={scrollRef} footer={<Button label="Create account" arrow="forward" onPress={submit} loading={busy} success={success} failures={failures} />}>
      <ScreenHeader title="Create your space" onBack={() => (busy ? undefined : navigation.goBack())} />
      <Text style={[type.body, { color: colors.grey }]}>
        This account exists only on this phone. Your phone number is just your local sign-in name: it is not verified and never leaves the device.
      </Text>
      <TextField
        inputRef={nameRef}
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
        autoComplete="username-new"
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
        onFocus={() => scrollRef.current?.scrollTo({ y: 180, animated: !motionOff })}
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
        onFocus={() => scrollRef.current?.scrollToEnd({ animated: !motionOff })}
        error={fieldErrors.confirm}
      />
      <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in on this phone" />
      <Text style={type.caption}>Anyone who can unlock this phone could then open Paisa. Turn it off on a shared phone.</Text>
      {banner ? <Banner tone="danger" text={banner} /> : null}
      {busy && !success ? <Text style={type.caption}>Securing your data. This takes a moment…</Text> : null}
    </Screen>
  );
}
