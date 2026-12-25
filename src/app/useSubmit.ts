import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';
import type { AppError } from '../domain/errors';
import type { Result } from '../shared/result';

/**
 * Runs a Result-returning action once at a time. `success` turns true only after `ok` (no optimistic success),
 * field errors are exposed per field (`formError` repeats the first one, for the message beside Save), and
 * unexpected exceptions become a plain message. Android Back is ignored while it runs (NAVIGATION_SPEC §4);
 * a BottomSheet handles Back itself, so pass it `busy`.
 * Pass `staysOpen` when the form is not closed by `onSuccess`, or the button stays a tick and ignores presses.
 */
export function useSubmit<T>(action: () => Promise<Result<T, AppError>>, onSuccess?: (value: T) => void, successDelayMs = 450, staysOpen = false) {
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  const running = useRef(false);

  useEffect(() => {
    if (!busy) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, [busy]);

  const submit = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFormError(null);
    setFieldErrors({});
    try {
      const r = await action();
      if (r.ok) {
        setSuccess(true);
        setTimeout(() => {
          running.current = false;
          setBusy(false);
          if (staysOpen) setSuccess(false);
          onSuccess?.(r.value);
        }, successDelayMs);
        return;
      }
      if (r.error.code === 'validation') setFieldErrors(r.error.fieldErrors);
      setFormError(r.error.code === 'validation' ? (Object.values(r.error.fieldErrors)[0] ?? r.error.message) : r.error.message);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Something went wrong. Nothing was saved.');
    }
    setFailures((n) => n + 1);
    running.current = false;
    setBusy(false);
  }, [action, onSuccess, successDelayMs, staysOpen]);

  /** Clears the last outcome; call it when a sheet that reuses this form is opened. */
  const reset = useCallback(() => {
    setSuccess(false);
    setFieldErrors({});
    setFormError(null);
    setFailures(0); // a reopened sheet must not shake for an old failure
  }, []);

  return { submit, busy, success, fieldErrors, formError, failures, reset, setFieldErrors, setFormError };
}
