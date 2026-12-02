/**
 * Expected failures. Use cases return these inside Result; they never throw them.
 * Every variant carries a user-safe `message`; nothing here may contain amounts or secrets.
 */
export type AppError =
  | { code: 'validation'; message: string; fieldErrors: Record<string, string> }
  | { code: 'not_found'; message: string; entity: string }
  | { code: 'conflict'; message: string; kind: 'duplicate_name' | 'already_exists' | 'in_use' }
  | { code: 'invariant'; message: string; rule: string }
  | { code: 'invalid_status_transition'; message: string; from: string; to: string }
  | { code: 'auth_failed'; message: string }
  | { code: 'locked_out'; message: string; until: number }
  | { code: 'encryption_unavailable'; message: string }
  | { code: 'storage'; message: string }
  | { code: 'feature_unavailable'; message: string; feature: string; phase: 2 | 3 }
  | { code: 'money_overflow'; message: string };

export type AppErrorCode = AppError['code'];

export const validationError = (fieldErrors: Record<string, string>, message = 'Please check the highlighted fields.'): AppError => ({
  code: 'validation',
  message,
  fieldErrors,
});

export const invariant = (rule: string, message: string): AppError => ({ code: 'invariant', rule, message });

export const notFound = (entity: string): AppError => ({ code: 'not_found', entity, message: `That ${entity} no longer exists.` });

export const featureUnavailable = (feature: string, phase: 2 | 3 = 2): AppError => ({
  code: 'feature_unavailable',
  feature,
  phase,
  message: `${feature} is not available yet. It arrives in a later version; nothing has been changed.`,
});

/** Thrown (not returned) only for programmer errors and broken invariants that must abort a unit of work. */
export class DomainInvariantError extends Error {
  constructor(public readonly rule: string, message: string) {
    super(message);
    this.name = 'DomainInvariantError';
  }
}
