import { err, ok, type Result } from '../../shared/result';

/** E.164 phone, e.g. "+919876543210". Local identifier only: never verified (SECURITY_MODEL §1). */
export type PhoneE164 = string & { readonly __brand: 'PhoneE164' };

/** Accepts "98765 43210", "+91 98765-43210", "09876543210". Bare 10-digit numbers default to +91. */
export function normalizePhone(input: string, defaultCountry = '91'): Result<PhoneE164, string> {
  const raw = input.trim();
  const digits = raw.replace(/[\s\-().]/g, '');
  let e164: string;
  if (digits.startsWith('+')) e164 = digits;
  else if (digits.startsWith('00')) e164 = `+${digits.slice(2)}`;
  else if (/^0\d{10}$/.test(digits)) e164 = `+${defaultCountry}${digits.slice(1)}`;
  else if (/^\d{10}$/.test(digits)) e164 = `+${defaultCountry}${digits}`;
  else return err('Enter a 10-digit mobile number, or include the country code.');
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) return err('That phone number does not look right.');
  if (e164.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(e164)) return err('Indian mobile numbers have 10 digits and start with 6–9.');
  return ok(e164 as PhoneE164);
}

/** "+91 ••••• •3210" for account switching (never the full number). */
export function maskPhone(phone: PhoneE164): string {
  const last4 = phone.slice(-4);
  const cc = phone.startsWith('+91') ? '+91' : phone.slice(0, phone.length - 10);
  return `${cc} ••••• •${last4.slice(1)}`;
}

// A small built-in deny-list; the bundled common-password list is a Phase 2 task (SECURITY_MODEL §3).
const COMMON = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'iloveyou', 'admin123',
  'welcome1', 'abcd1234', '11111111', '00000000', '87654321', 'qwertyui', 'asdfghjk', 'india123', 'paisa123',
]);

export const PASSWORD_MIN = 8;

/** SECURITY_MODEL §3 policy. Returns the first problem, or null when acceptable. */
export function passwordProblem(password: string, phone?: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > 128) return 'Use at most 128 characters.';
  if (/^\d+$/.test(password)) return 'Use letters or symbols too, not only digits.';
  if (COMMON.has(password.toLowerCase())) return 'That password is too common. Choose another.';
  if (phone && password.replace(/\D/g, '').length >= 8 && phone.replace(/\D/g, '').includes(password.replace(/\D/g, '')))
    return 'Do not use your phone number in the password.';
  return null;
}

// Crockford Base32: no I, L, O, U, so the code is easy to read back and type.
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 16 random bytes → 26 characters, displayed in groups: "7KQ2M-XW4PT-…". */
export function encodeRecoveryCode(bytes: Uint8Array): string {
  if (bytes.length !== 16) throw new Error('recovery code needs 16 bytes');
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31];
  return out;
}

export function formatRecoveryCode(code: string): string {
  return code.match(/.{1,5}/g)!.join('-');
}

/** Normalises user input: removes separators, upper-cases, and maps the ambiguous letters O→0, I/L→1. */
export function normalizeRecoveryCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

export const isWellFormedRecoveryCode = (code: string): boolean => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(code);

/** SECURITY_MODEL §4: delay schedule after consecutive failures. */
export function lockoutMs(failedAttempts: number): number {
  if (failedAttempts < 5) return 0;
  const schedule = [30_000, 60_000, 300_000, 900_000];
  return schedule[failedAttempts - 5] ?? 3_600_000;
}
