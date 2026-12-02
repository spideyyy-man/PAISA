import type { z } from 'zod';
import { validationError, type AppError } from '../domain/errors';
import { err, ok, type Result } from '../shared/result';

/** Zod at the use-case boundary: issues become per-field messages for the form. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): Result<z.output<S>, AppError> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return ok(parsed.data);
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path.length ? String(issue.path[0]) : '_form';
    if (!fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return err(validationError(fieldErrors));
}
