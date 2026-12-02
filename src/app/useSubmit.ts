import { useCallback, useRef, useState } from 'react';
import type { AppError } from '../domain/errors';
import type { Result } from '../shared/result';

/**
 * Runs a Result-returning action once at a time. `success` turns true only after `ok` (no optimistic success),
 * field errors are exposed per field, and unexpected exceptions become a plain message.
 */
export function useSubmit<T>(action: () => Promise<Result<T, AppError>>, onSuccess?: (value: T) => void, successDelayMs = 450) {
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const running = useRef(false);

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
          onSuccess?.(r.value);
        }, successDelayMs);
        return;
      }
      if (r.error.code === 'validation') setFieldErrors(r.error.fieldErrors);
      setFormError(r.error.code === 'validation' && Object.keys(r.error.fieldErrors).some((k) => k !== '_form') ? null : r.error.message);
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Something went wrong. Nothing was saved.');
    }
    running.current = false;
    setBusy(false);
  }, [action, onSuccess, successDelayMs]);

  return { submit, busy, success, fieldErrors, formError, setFieldErrors, setFormError };
}
