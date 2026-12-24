import { parsePaise, type Paise } from '../money/paise';
import { normalizeReference, type TxStatus } from '../transactions/transaction';
import type { BankBalanceType } from '../accounts/account';
import { findPaymentAppByPackage, type KnownPaymentApp } from './bankRegistry';

export const NOTIFICATION_PARSER_VERSION = 'notification-2';
export const SMS_PARSER_VERSION = 'sms-2';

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

const UTR_RE =
  /(?:utr|upi\s*(?:transaction\s*)?id|upi\s*ref(?:\s*no\.?)?|ref(?:\s*no\.?)?|rrn|txn\s*id|transaction\s*id)[:\s#-]*([a-z0-9]{8,24})/i;
const LAST4_RE = /(?:a\/c|acct|account|card|xx|\*\*|x+)\s*[x*\-\s]*(\d{4})\b/i;
const VPA_RE = /\b([a-z0-9.\-_]{2,}@[a-z]{2,})\b/i;
const BAL_RE =
  /\b(?:avl\.?\s*bal(?:ance)?|available\s*bal(?:ance)?|ledger\s*bal(?:ance)?|clear\s*bal(?:ance)?|closing\s*bal(?:ance)?|updated\s*bal(?:ance)?|eff(?:ective)?\.?\s*bal(?:ance)?|a\/c\s*bal(?:ance)?|bal(?:ance)?)\s*[:=-]*\s*(?:is\s*)?(?:₹|rs\.?|inr)\s*([0-9](?:[0-9,]*[0-9])?(?:\.[0-9]{1,2})?)(?![0-9]|\.[0-9])/i;

const MASK_BAL_OR_LIMIT_RE =
  /\b(?:avl\.?\s*bal(?:ance)?|available\s*bal(?:ance)?|ledger\s*bal(?:ance)?|clear\s*bal(?:ance)?|closing\s*bal(?:ance)?|updated\s*bal(?:ance)?|eff(?:ective)?\.?\s*bal(?:ance)?|wallet\s*bal(?:ance)?|fampay\s*bal(?:ance)?|a\/c\s*bal(?:ance)?|bal(?:ance)?|avl\.?\s*lmt|avl\.?\s*limit|available\s*limit|credit\s*limit)\b(?:\s+is)?\s*[:=-]*\s*(?:₹|rs\.?|inr)?\s*[0-9][0-9,]*(?:\.[0-9]+)?(?:\s*(?:cr|dr))?/gi;
const MASK_REF_SPAN_RE =
  /\b(?:utr|upi\s*(?:transaction\s*)?id|upi\s*ref(?:\s*no\.?)?|upi\s*txn\s*id|ref(?:\s*no\.?)?|rrn|txn\s*id|transaction\s*id)\s*[:#-]*\s*[a-z0-9-]{6,26}\b/gi;
const MASK_GLUED_REF_RE = /\b(?:inr|rs)[0-9]{8,}(?![0-9.]|[a-z])/gi;
const MASK_ALNUM_CURRENCY_RE = /(?:₹|\brs\.?|\binr)\s*[0-9][0-9.,]*[a-z][a-z0-9]*/gi;
const INLINE_PROMO_RE =
  /\b(?:(?:scratch(?:\s+card)?\s+(?:to\s+)?)?(?:get|win|earn|unlock|claim|avail)(?:\s+(?:up\s*to|upto|flat|assured))?|(?:up\s*to|upto|flat))\s*(?:₹|rs\.?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?(?:\s+(?:cashback|voucher|reward|rewards|off|discount|bonus))?(?:\s+on\s+(?:orders?|txns?|transactions?|payments?|recharges?)\s+(?:above|over|of)\s*(?:₹|rs\.?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?)?/gi;
const PROMO_OFFER_TRIGGER_RE =
  /\b(?:get|win|earn|up\s*to|upto|flat|scratch(?:\s+card)?|unlock|claim|avail|min(?:imum)?\s+(?:txn|transaction|order)|orders?\s+above|next\s+(?:order|payment|recharge)|offer|promo)\b/i;
const PROMO_REWARD_NOUN_RE = /\b(?:cashback|reward|rewards|voucher|coupon|off|discount|bonus|assured)\b/i;
const COMPLETED_POSTING_PHRASE_RE = /\b(?:credited\s+to|debited\s+from|received\s+in|deposited\s+in)\b/i;
const CURRENCY_CANDIDATE_RE =
  /(?<![A-Za-z0-9])(₹|(?:rs\.?|inr)(?![A-Za-z]))(\s*)([0-9](?:[0-9,]*[0-9])?(?:\.[0-9]{1,2})?)(?![0-9A-Za-z]|\.[0-9]|,[0-9])/gi;
const TX_VERB_RE =
  /\b(?:debited|credited|paid|received|sent|spent|withdrawn|deducted|charged|transferred|refunded|deposited)\b/i;

function maskSpaces(s: string, re: RegExp): string {
  return s.replace(re, (m) => m.replace(/[^\r\n]/g, ' '));
}

function isSpeculativePromoClause(clause: string): boolean {
  return (
    PROMO_OFFER_TRIGGER_RE.test(clause) &&
    PROMO_REWARD_NOUN_RE.test(clause) &&
    !COMPLETED_POSTING_PHRASE_RE.test(clause)
  );
}

function stripPromoClauses(text: string): string {
  const parts = text.split(/([\r\n!?;]+|(?<!\brs)\.\s+|\s+·\s+|,\s+(?=[A-Za-z])|\s+-\s+(?=[A-Za-z]))/i);
  const clauseCleaned = parts
    .map((part) => (isSpeculativePromoClause(part) ? part.replace(/[^\r\n]/g, ' ') : part))
    .join('');
  return maskSpaces(clauseCleaned, INLINE_PROMO_RE);
}

function extractAmount(text: string): Paise | null {
  let masked = stripPromoClauses(text);
  masked = maskSpaces(masked, MASK_BAL_OR_LIMIT_RE);
  masked = maskSpaces(masked, MASK_REF_SPAN_RE);
  masked = maskSpaces(masked, MASK_GLUED_REF_RE);
  masked = maskSpaces(masked, MASK_ALNUM_CURRENCY_RE);

  type Candidate = { paise: Paise; score: number; order: number };
  const candidates: Candidate[] = [];
  CURRENCY_CANDIDATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  let order = 0;

  while ((m = CURRENCY_CANDIDATE_RE.exec(masked)) !== null) {
    const prefix = m[1] ?? '';
    const gap = m[2] ?? '';
    const rawNumber = m[3] ?? '';
    const cleanDigits = rawNumber.replace(/,/g, '');
    if (/^(?:inr|rs)$/i.test(prefix) && gap.length === 0 && !rawNumber.includes('.') && cleanDigits.length >= 8) {
      continue;
    }
    const parsed = parsePaise(rawNumber);
    if (!parsed.ok || parsed.value <= 0) continue;

    const start = Math.max(0, m.index - 48);
    const end = Math.min(masked.length, m.index + m[0].length + 48);
    const windowText = masked.slice(start, end);
    const score = TX_VERB_RE.test(windowText) ? 40 : 5;
    candidates.push({ paise: parsed.value, score, order: order++ });
  }

  candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order));
  if (candidates[0]) return candidates[0].paise;
  // SBI UPI alerts name no currency: "A/C X1234 debited by 500.0 on date ...".
  const bare = /\b(?:debited|credited)\s+(?:by|for|with)\s+([0-9][0-9,]*(?:\.[0-9]{1,2})?)(?![0-9A-Za-z]|\.[0-9])/i.exec(masked);
  const parsed = bare?.[1] ? parsePaise(bare[1]) : null;
  return parsed?.ok && parsed.value > 0 ? parsed.value : null;
}

/** "Rahul paid you ₹500" / "sent ₹500 to you": money coming in, despite the outgoing verb. */
export const PAID_YOU_RE = /\b(?:paid|sent)(?=\s+(?:(?:₹|rs\.?|inr)\s*[\d,.]+\s+)?(?:to\s+)?you\b)/gi;
/** Advance notice of a debit that has not happened yet. */
const UPCOMING_DEBIT_RE = /\b(?:will|shall|would)\s+(?:be|get)\s+(?:auto[\s-]*)?(?:debited|charged|deducted)\b/gi;

function extractDirection(text: string): 'debit' | 'credit' | null {
  let cleaned = stripPromoClauses(text).toLowerCase().replace(PAID_YOU_RE, 'received');
  const rest = cleaned.replace(UPCOMING_DEBIT_RE, ' ');
  // Only the notice, nothing that already happened: leave the direction open so it goes to review.
  if (rest !== cleaned && !/\b(debited|credited|paid|spent|withdrawn|received)\b/.test(rest)) return null;
  cleaned = rest;
  // The first verb wins: bank alerts read "Acct XX1 debited for Rs 99; MERCHANT credited".
  const credit = cleaned.search(/\b(reversed|reversal|refunded|refund|credited|received|deposited|cashback)\b/);
  const debit = cleaned.search(/\b(debited|paid|sent|spent|withdrawn|deducted|charged|purchase|transferred(?:\s+to)?)\b/);
  if (credit === -1 && debit === -1) return null;
  if (debit === -1) return 'credit';
  if (credit === -1) return 'debit';
  return credit < debit ? 'credit' : 'debit';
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
  const cleaned = stripPromoClauses(text);
  const toMatch =
    /\b(?:paid\s+to|transferred\s+to|to|at|towards|from)\s+([A-Za-z0-9][A-Za-z0-9 &._'-]{1,120}?)(?:\s+(?:on|via|using|ref|refno|utr|upi|bal|avl|for|with)\b|[.,;\r\n]|$)/i.exec(
      cleaned,
    );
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
  const normTitle = input.title?.replace(/[\u00A0\u202F]/g, ' ').trim() || null;
  const normBody = input.body.replace(/[\u00A0\u202F]/g, ' ').trim();
  const full = [normTitle, normBody].filter(Boolean).join(' · ').trim();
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
  const merchant = extractMerchant(full) ?? (normTitle ? normTitle.slice(0, 60) : null);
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
  const full = input.body.replace(/[\u00A0\u202F]/g, ' ').trim();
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
