import { z } from 'zod';
import { ACCOUNT_KINDS, BANK_BALANCE_TYPES } from '../domain/accounts/account';
import { isLocalDate } from '../domain/dates/localDate';
import { MAX_PAISE } from '../domain/money/paise';
import { TX_STATUSES } from '../domain/transactions/transaction';

export const id = z.string({ error: 'Choose one.' }).length(36, 'Choose one.');
export const optionalId = id.nullish().transform((v) => v ?? null);

/** Integer paise. Forms parse text with parsePaise first; this re-checks the number at the boundary. */
export const amountPaise = z
  .number({ error: 'Enter an amount.' })
  .int('Amount must be in whole paise.')
  .positive('Amount must be more than zero.')
  .max(MAX_PAISE, 'Amount is too large.');

export const signedPaise = z.number().int().refine((v) => Number.isSafeInteger(v), 'Amount is too large.');

export const localDate = z.string().refine(isLocalDate, 'Choose a valid date.');

export const epochMs = z.number().int().nonnegative();
export const tzOffset = z.number().int().min(-840).max(840);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use at most ${max} characters.`)
    .nullish()
    .transform((v) => (v ? v : null));

export const notes = optionalText(500);
export const reference = optionalText(64);
export const description = z.string().trim().min(1, 'Add a description.').max(120, 'Use at most 120 characters.');

export const accountInput = z.object({
  name: z.string().trim().min(1, 'Give the account a name.').max(60, 'Use at most 60 characters.'),
  institution: optionalText(60),
  kind: z.enum(ACCOUNT_KINDS),
  last4: z
    .string()
    .trim()
    .nullish()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || /^\d{4}$/.test(v), 'Enter exactly 4 digits, or leave it empty.'),
  /** As the user typed it: card outstanding is entered as a positive number. */
  openingBalance: signedPaise,
  openingBalanceDate: localDate,
  balanceType: z.enum(BANK_BALANCE_TYPES).optional(),
});

export const when = { occurredAt: epochMs, tzOffsetMin: tzOffset };
export const txStatus = z.enum(TX_STATUSES);
