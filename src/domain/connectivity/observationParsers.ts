import { parsePaise, type Paise } from '../money/paise';
import { normalizeReference, type TxStatus } from '../transactions/transaction';
import type { BankBalanceType } from '../accounts/account';
import { findPaymentAppByPackage, type KnownPaymentApp } from './bankRegistry';

export type ParsedObservation = {
  amountPaise: Paise | null;
  currency: 'INR';
  direction: 'debit' | 'credit' | null;
  status: TxStatus;
  reference: string | null;
  accountHintLast4: string | null;
  vpaHint: string | null;
  merchant: string | null;
  balancePaise: Paise | null;
  balanceType: BankBalanceType | null;
  paymentApp: KnownPaymentApp | null;
  isStoredValueWalletEvent: boolean;
  confidence: number;
  parseError: string | null;
};

const AMOUNT_RE = /(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
const UTR_RE = /(?:utr|upi\s*ref(?:\s*no\.?)?|ref(?:\s*no\.?)?|rrn|txn\s*id)[:\s#-]*([a-z0-9]{8,22})/i;
const LAST4_RE = /(?:a\/c|acct|account|card|xx|\*\*|x+)\s*[x*\-\s]*(\d{4})\b/i;
const VPA_RE = /\b([a-z0-9.\-_]{2,}@[a-z]{2,})\b/i;
const BAL_RE = /(?:avl\.?\s*bal(?:ance)?|available\s*bal(?:ance)?|ledger\s*bal(?:ance)?|clear\s*bal(?:ance)?|bal(?:ance)?)[:\s]*(?:is\s*)?(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;

function extractAmount(text: string): Paise | null {
  const m = AMOUNT_RE.exec(text);
  if (!m?.[1]) return null;
  const parsed = parsePaise(m[1]);
  return parsed.ok && parsed.value > 0 ? parsed.value : null;
}

function extractDirection(text: string): 'debit' | 'credit' | null {
  const low = text.toLowerCase();
  if (/\b(reversed|reversal|refunded|refund|credited|received|deposited|cashback)\b/.test(low)) return 'credit';
  if (/\b(debited|paid|sent|spent|withdrawn|deducted|charged|purchase|transferred to)\b/.test(low)) return 'debit';
  return null;
}

function extractStatus(text: string): TxStatus {
  const low = text.toLowerCase();
  if (/\b(failed|declined|unsuccessful|could not be completed)\b/.test(low)) return 'failed';
  if (/\b(reversed|reversal)\b/.test(low)) return 'reversed';
  if (/\b(pending|processing|awaiting|initiated)\b/.test(low)) return 'pending';
  if (/\b(debited|credited|paid|received|sent|completed|successful|success)\b/.test(low)) return 'completed';
  return 'unknown';
}

function extractMerchant(text: string): string | null {
  const toMatch = /\b(?:to|at|towards|paid to|from)\s+([A-Za-z0-9][A-Za-z0-9 &._'-]{1,40}?)(?:\s+(?:on|via|using|ref|utr|upi|bal|for|with)\b|[.,;]|$)/i.exec(text);
  if (toMatch?.[1]) return toMatch[1].trim().slice(0, 60);
  return null;
}

function extractBalance(text: string): { balancePaise: Paise | null; balanceType: BankBalanceType | null } {
  const m = BAL_RE.exec(text);
  if (!m?.[1]) return { balancePaise: null, balanceType: null };
  const parsed = parsePaise(m[1]);
  if (!parsed.ok) return { balancePaise: null, balanceType: null };
  const prefix = m[0].toLowerCase();
  const balanceType: BankBalanceType = prefix.includes('ledger') || prefix.includes('clear') ? 'ledger' : 'available';
  return { balancePaise: parsed.value, balanceType };
}

/** Deterministic parser for Android payment app notifications (GPay, PhonePe, BHIM, WhatsApp Pay, FamApp, etc.). */
export function parseNotificationObservation(input: { packageName?: string | null; title?: string | null; body: string }): ParsedObservation {
  const full = [input.title, input.body].filter(Boolean).join(' · ').trim();
  const paymentApp = findPaymentAppByPackage(input.packageName);
  const amountPaise = extractAmount(full);
  const direction = extractDirection(full);
  const status = extractStatus(full);
  const utrMatch = UTR_RE.exec(full);
  const reference = normalizeReference(utrMatch?.[1]);
  const last4Match = LAST4_RE.exec(full);
  const accountHintLast4 = last4Match?.[1] ?? null;
  const vpaMatch = VPA_RE.exec(full);
  const vpaHint = vpaMatch?.[1]?.toLowerCase() ?? null;
  const merchant = extractMerchant(full) ?? (input.title?.trim() ? input.title.trim().slice(0, 60) : null);
  const { balancePaise, balanceType } = extractBalance(full);
  const isStoredValueWalletEvent =
    Boolean(paymentApp?.canHoldStoredValue) &&
    (/\b(wallet|famx|fampay\s*balance|stored\s*value)\b/i.test(full) || (paymentApp?.id === 'famapp' && !accountHintLast4));

  let confidence = 20;
  if (amountPaise) confidence += 30;
  if (direction) confidence += 20;
  if (reference) confidence += 15;
  if (accountHintLast4 || vpaHint) confidence += 10;
  if (paymentApp) confidence += 5;

  const parseError = !amountPaise ? 'Could not extract transaction amount.' : !direction ? 'Could not determine debit or credit direction.' : null;

  return {
    amountPaise,
    currency: 'INR',
    direction,
    status,
    reference,
    accountHintLast4,
    vpaHint,
    merchant,
    balancePaise,
    balanceType,
    paymentApp,
    isStoredValueWalletEvent,
    confidence: Math.min(100, confidence),
    parseError,
  };
}

/** Deterministic parser for Indian bank SMS alerts. */
export function parseBankSmsObservation(input: { sender?: string | null; body: string }): ParsedObservation {
  const full = input.body.trim();
  const amountPaise = extractAmount(full);
  const direction = extractDirection(full);
  const status = extractStatus(full);
  const utrMatch = UTR_RE.exec(full);
  const reference = normalizeReference(utrMatch?.[1]);
  const last4Match = LAST4_RE.exec(full);
  const accountHintLast4 = last4Match?.[1] ?? null;
  const vpaMatch = VPA_RE.exec(full);
  const vpaHint = vpaMatch?.[1]?.toLowerCase() ?? null;
  const merchant = extractMerchant(full);
  const { balancePaise, balanceType } = extractBalance(full);

  let confidence = 25;
  if (amountPaise) confidence += 30;
  if (direction) confidence += 20;
  if (reference) confidence += 15;
  if (accountHintLast4) confidence += 10;

  const parseError = !amountPaise ? 'Could not extract transaction amount.' : !direction ? 'Could not determine debit or credit direction.' : null;

  return {
    amountPaise,
    currency: 'INR',
    direction,
    status,
    reference,
    accountHintLast4,
    vpaHint,
    merchant,
    balancePaise,
    balanceType,
    paymentApp: null,
    isStoredValueWalletEvent: false,
    confidence: Math.min(100, confidence),
    parseError,
  };
}
