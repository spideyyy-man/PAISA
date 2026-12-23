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

/** merchant → what the user picked last time. */
export type MerchantMemory = Record<string, MerchantMemoryEntry>;

/** Setting key that holds the vault's merchant memory blob. */
export const MERCHANT_MEMORY_KEY = 'merchant_memory';

/**
 * Normalises a transaction description into a memory key.
 * Lowercase, whitespace collapsed, capped at 60 chars. Returns null for empty input —
 * never record or look up an empty key.
 */
export function merchantKeyOf(description: string | null | undefined): string | null {
  const k = (description ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  // The stand-in names for "no merchant" are not a merchant: remembering one would file every unnamed payment the same way.
  return k.length && k !== 'outgoing payment' && k !== 'incoming transfer/receipt' ? k : null;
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
