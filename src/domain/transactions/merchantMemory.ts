/**
 * Merchant memory: what the user chose the last time this merchant was classified.
 * Stored per vault under the `merchant_memory` setting; keyed by a normalised
 * description so "Swiggy", "swiggy" and "  SWIGGY " all hit the same memory.
 */

/** Classifiable target types, mirroring the classify sheet's options. */
export type MerchantTargetType = 'expense' | 'income' | 'refund' | 'transfer' | 'cash_withdrawal' | 'cash_deposit';

export type MerchantMemoryEntry = {
  targetType: MerchantTargetType;
  categoryId: string | null;
  /** The other account, for transfer-shaped targets. */
  counterpartyAccountId: string | null;
  /** How many times the user confirmed this mapping; grows on every classify. */
  confirms: number;
  updatedAt: number;
};

/** What a payment can be filed as, by the way the money moved. */
export const FITS: Record<'debit' | 'credit', MerchantTargetType[]> = {
  debit: ['expense', 'transfer', 'cash_withdrawal'],
  credit: ['income', 'refund', 'transfer', 'cash_deposit'],
};

/** merchant → what the user picked last time. */
export type MerchantMemory = Record<string, MerchantMemoryEntry>;

/** Setting key that holds the vault's merchant memory blob. */
export const MERCHANT_MEMORY_KEY = 'merchant_memory';

const CHANNEL_RE = /(?:^|[-/ ])(?:upi|imps|neft|rtgs)(?:\s*(?:dr|cr))?\s*[-/]\s*/i;
// Codes, banks' own words, references and UPI IDs: every part of a bank narration that is not a name.
const NOT_PAYEE_RE = /^(?:dr|cr|p2[amp]|upi|imps|neft|rtgs|mb|inb|payment.*|[a-z]{4}0[a-z0-9]{6}.*|.*@.*|.*\d{6,}.*|[\d\s]*|.{1,2})$/i;

/**
 * The payee inside a bank narration: "UPI-RAMESH KIRANA-Q1@YBL-YESB0YBLUPI-612345678901-UPI" is "RAMESH KIRANA".
 * The reference differs on every payment, so the whole line never matches again. Anything unclear is returned unchanged.
 */
export function payeeOf(description: string): string {
  const channel = CHANNEL_RE.exec(description);
  if (!channel) return description;
  const rest = description.slice(channel.index + channel[0].length);
  const parts = rest.split(/[-/]/).map((p) => p.trim());
  // "UPI/<reference>/<note>/<UPI ID>": here the next part is the payer's note, so only the UPI ID says who was paid.
  if (/^\d{6,}\s*\//.test(rest)) return parts.find((p) => p.includes('@')) ?? description;
  return parts.find((p) => !NOT_PAYEE_RE.test(p)) ?? description;
}

/**
 * Normalises a transaction description into a memory key.
 * Lowercase, whitespace collapsed, capped at 60 chars. Returns null for empty input and for a bare
 * number (an account or helpline read as a name) — never record or look up such a key.
 */
export function merchantKeyOf(description: string | null | undefined): string | null {
  const k = payeeOf(description ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  // The stand-in names for "no merchant" are not a merchant: remembering one would file every unnamed payment the same way.
  return !/^[\d\s+().*-]*$/.test(k) && k !== 'outgoing payment' && k !== 'incoming transfer/receipt' ? k : null;
}

/** Validates a parsed memory entry shape; tolerate older/partial blobs. */
export function isMerchantMemoryEntry(v: unknown): v is MerchantMemoryEntry {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Partial<MerchantMemoryEntry>;
  const types: MerchantTargetType[] = ['expense', 'income', 'refund', 'transfer', 'cash_withdrawal', 'cash_deposit'];
  return (
    typeof e.targetType === 'string' &&
    (types as string[]).includes(e.targetType) &&
    (e.categoryId === null || typeof e.categoryId === 'string') &&
    (e.counterpartyAccountId === null || typeof e.counterpartyAccountId === 'string') &&
    typeof e.confirms === 'number' &&
    typeof e.updatedAt === 'number'
  );
}
