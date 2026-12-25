import { isLocalDate, type LocalDate } from '../dates/localDate';
import { parsePaise, type Paise } from '../money/paise';
import type { TxStatus } from '../transactions/transaction';
import { bareAmount, extractLast4, extractMerchant, extractReference, PAID_YOU_RE, statusText } from './observationParsers';

export const RECEIPT_PARSER_VERSION = 'receipt-4';
export const MAX_SHARE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_SHARE_MIME_TYPES = [
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'application/pdf',
] as const;

export type ShareValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

export function validateSharePayload(p: {
  kind: 'text' | 'image' | 'pdf';
  mimeType: string;
  text: string | null;
  fileUri: string | null;
  fileSizeBytes: number | null;
}): ShareValidationResult {
  const mime = p.mimeType.trim().toLowerCase();
  const allowed = ALLOWED_SHARE_MIME_TYPES.includes(mime as (typeof ALLOWED_SHARE_MIME_TYPES)[number]) || (p.kind === 'image' && mime.startsWith('image/'));
  if (!allowed) {
    return { ok: false, reason: `Unsupported format (${p.mimeType}). Share payment text or an image receipt.` };
  }
  if (p.fileSizeBytes !== null && p.fileSizeBytes > MAX_SHARE_FILE_BYTES) {
    return { ok: false, reason: 'The shared file is larger than 10 MB.' };
  }
  if (p.kind === 'text' && (!p.text || !p.text.trim())) {
    return { ok: false, reason: 'The shared text is empty.' };
  }
  if (p.kind !== 'text' && !p.fileUri) {
    return { ok: false, reason: 'Could not access the shared file.' };
  }
  return { ok: true };
}

export type ParsedReceipt = {
  amountPaise: Paise | null;
  direction: 'debit' | 'credit' | null;
  status: TxStatus;
  reference: string | null;
  localDate: LocalDate | null;
  merchant: string | null;
  accountHintLast4: string | null;
  paymentAppName: string | null;
  ambiguousAmount: boolean;
  confidence: number;
  parserVersion: string;
};

const MASK_REF_SPAN_RE =
  /\b(?:utr|upi\s*(?:transaction\s*)?id|upi\s*ref(?:\s*no\.?)?|ref(?:\s*no\.?)?|rrn|transaction\s*id|txn\s*id|order\s*id|invoice\s*no\.?)\s*[:#-]*\s*[a-z0-9-]{6,28}\b/gi;
const MASK_BAL_SPAN_RE =
  /\b(?:avl\.?\s*bal(?:ance)?|available\s*bal(?:ance)?|ledger\s*bal(?:ance)?|clear\s*bal(?:ance)?|closing\s*bal(?:ance)?|updated\s*bal(?:ance)?|effective\s*bal(?:ance)?|eff\.?\s*bal(?:ance)?|wallet\s*bal(?:ance)?|a\/c\s*bal(?:ance)?|bal(?:ance)?|avl\.?\s*lmt|avl\.?\s*limit|available\s*limit|credit\s*limit)\b(?:\s+is)?\s*[:=-]*\s*(?:₹|rs\.?|inr)?\s*[0-9][0-9,]*(?:\.[0-9]+)?(?:\s*(?:cr|dr))?/gi;
const MASK_GLUED_REF_RE = /\b(?:inr|rs)[0-9]{8,}(?![0-9.]|[a-z])/gi;
const MASK_ALNUM_CURRENCY_RE = /(?:₹|\brs\.?|\binr)\s*[0-9][0-9.,]*[a-z][a-z0-9]*/gi;
const MASK_INLINE_PROMO_RE =
  /\b(?:(?:scratch(?:\s+card)?\s+(?:to\s+)?)?(?:get|win|earn|unlock|claim|avail)(?:\s+(?:up\s*to|upto|flat|assured))?|(?:up\s*to|upto|flat))\s*(?:₹|rs\.?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?(?:\s+(?:cashback|voucher|reward|rewards|off|discount|bonus))?(?:\s+on\s+(?:orders?|txns?|transactions?|payments?|recharges?)\s+(?:above|over|of)\s*(?:₹|rs\.?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?)?/gi;
const PROMO_OFFER_TRIGGER_RE =
  /\b(?:get|win|earn|up\s*to|upto|flat|scratch(?:\s+card)?|unlock|claim|avail|orders?\s+above|min(?:imum)?\s+(?:order|txn|transaction)|next\s+(?:order|payment|recharge)|valid\s+on)\b/i;
const PROMO_REWARD_NOUN_RE = /\b(?:cashback|reward|rewards|voucher|coupon|off|discount|bonus|assured)\b/i;
const COMPLETED_POSTING_PHRASE_RE = /\b(?:credited\s+to|debited\s+from|received\s+in|deposited\s+in)\b/i;
const CURRENCY_CANDIDATE_RE =
  /(?<![A-Za-z0-9])(₹|(?:rs\.?|inr)(?![A-Za-z]))(\s*)([0-9](?:[0-9,]*[0-9])?(?:\.[0-9]{1,2})?)(?![0-9A-Za-z]|\.[0-9]|,[0-9])/gi;
const PAYMENT_VERB_ANCHOR_RE =
  /\b(?:total\s+paid|amount\s+paid|payment\s+of|paid|received|debited|credited|sent|amount|total|transferred)\b/i;
const SUB_FEE_ANCHOR_RE =
  /\b(?:convenience\s*fee|platform\s*fee|processing\s*fee|(?:[csi]|ut)?gst|tax|taxes|charges|surcharge)\b/i;

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};
const MONTH =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const ISO_DATE_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
// Two-digit years must not be a clock time, so that "15 Nov 10:30" and "15 Nov, 10 AM" are not read as 2010.
const TEXT_DATE_RE = new RegExp(String.raw`\b${DAY}[\s-]*${MONTH}[\s,.'-]*(\d{4}|\d{2})(?![\d:.]|\s*[ap]m\b)`, 'gi');
const MONTH_FIRST_DATE_RE = new RegExp(String.raw`\b${MONTH}\.?\s+${DAY},?\s+(\d{4})\b`, 'gi');
const DMY_DATE_RE = /\b(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d{2})(?![\d:])/g;
const DAY_MONTH_RE = new RegExp(String.raw`\b${DAY}[\s-]*${MONTH}\b`, 'gi');
const MONTH_DAY_RE = new RegExp(String.raw`\b${MONTH}\.?\s+${DAY}\b(?!:)`, 'gi');

/** A real calendar date from its parts, or null. */
function dateOf(year: string, month: string, day: string): LocalDate | null {
  const m = MONTHS[month.slice(0, 3).toLowerCase()] ?? month.padStart(2, '0');
  const candidate = `${year.length === 2 ? `20${year}` : year}-${m}-${day.padStart(2, '0')}`;
  return isLocalDate(candidate) ? candidate : null;
}

function maskKeepNewlines(input: string, re: RegExp): string {
  return input.replace(re, (m) => m.replace(/[^\r\n]/g, ' '));
}

function stripPromoClauses(text: string): string {
  const parts = text.split(/([\r\n!?;]+|(?<!\brs)\.\s+|\s+·\s+|,\s+(?=[A-Za-z])|\s+-\s+(?=[A-Za-z]))/i);
  const clauseCleaned = parts
    .map((part) => {
      if (
        PROMO_OFFER_TRIGGER_RE.test(part) &&
        PROMO_REWARD_NOUN_RE.test(part) &&
        !COMPLETED_POSTING_PHRASE_RE.test(part)
      ) {
        return part.replace(/[^\r\n]/g, ' ');
      }
      return part;
    })
    .join('');
  return maskKeepNewlines(clauseCleaned, MASK_INLINE_PROMO_RE);
}

/** When it was paid. A due, expiry or renewal date is used only when the text has no other. */
const extractDate = (text: string, today?: LocalDate): LocalDate | null =>
  firstDate(text.replace(/\b(?:due|valid|expir\w*|next|renew\w*)\b[^\n]*/gi, ' '), today) ?? firstDate(text, today);

/** The first date that is not after `today`. */
function firstDate(text: string, today?: LocalDate): LocalDate | null {
  const dates = [
    ...[...text.matchAll(ISO_DATE_RE)].map((m) => dateOf(m[1]!, m[2]!, m[3]!)),
    ...[...text.matchAll(TEXT_DATE_RE)].map((m) => dateOf(m[3]!, m[2]!, m[1]!)),
    ...[...text.matchAll(MONTH_FIRST_DATE_RE)].map((m) => dateOf(m[3]!, m[1]!, m[2]!)),
    ...[...text.matchAll(DMY_DATE_RE)].map((m) => dateOf(m[4]!, m[3]!, m[1]!)),
  ];
  const full = dates.find((d) => d && (!today || d <= today));
  if (full || !today) return full ?? null;
  // "10:30 AM, 15 Nov": no year, so the latest such day that has already happened.
  const year = Number(today.slice(0, 4));
  const parts = [...[...text.matchAll(DAY_MONTH_RE)].map((m) => [m[2]!, m[1]!]), ...[...text.matchAll(MONTH_DAY_RE)].map((m) => [m[1]!, m[2]!])];
  for (const [month, day] of parts) {
    const past = [year, year - 1].map((y) => dateOf(String(y), month!, day!)).find((d) => d && d <= today);
    if (past) return past;
  }
  return null;
}

function detectAppName(text: string): string | null {
  const low = text.toLowerCase();
  if (low.includes('google pay') || low.includes('gpay')) return 'Google Pay';
  if (low.includes('phonepe')) return 'PhonePe';
  if (low.includes('paytm')) return 'Paytm';
  if (low.includes('famapp') || low.includes('fampay')) return 'FamApp';
  if (low.includes('bhim')) return 'BHIM';
  if (low.includes('whatsapp')) return 'WhatsApp Pay';
  return null;
}

function scanReceiptAmounts(promoCleanedText: string): { amountPaise: Paise | null; ambiguousAmount: boolean } {
  let masked = maskKeepNewlines(promoCleanedText, MASK_REF_SPAN_RE);
  masked = maskKeepNewlines(masked, MASK_BAL_SPAN_RE);
  masked = maskKeepNewlines(masked, MASK_GLUED_REF_RE);
  masked = maskKeepNewlines(masked, MASK_ALNUM_CURRENCY_RE);

  type Candidate = { paise: Paise; score: number; order: number };
  const candidates: Candidate[] = [];
  CURRENCY_CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let order = 0;
  while ((match = CURRENCY_CANDIDATE_RE.exec(masked)) !== null) {
    const prefix = match[1] ?? '';
    const gap = match[2] ?? '';
    const rawNumber = match[3] ?? '';
    const cleanDigits = rawNumber.replace(/,/g, '');
    if (/^(?:inr|rs)$/i.test(prefix) && gap.length === 0 && !rawNumber.includes('.') && cleanDigits.length >= 8) {
      continue;
    }
    const parsed = parsePaise(rawNumber);
    if (!parsed.ok || parsed.value <= 0) continue;

    const start = match.index;
    const end = start + match[0].length;
    const lineStart = Math.max(masked.lastIndexOf('\n', start - 1) + 1, start - 32);
    const nextNewline = masked.indexOf('\n', end);
    const lineEnd = nextNewline === -1 ? Math.min(masked.length, end + 24) : Math.min(nextNewline, end + 24);
    const beforeCtx = masked.slice(lineStart, start);
    const afterCtx = masked.slice(end, lineEnd);
    const localCtx = `${beforeCtx} ${afterCtx}`;

    let score = 10;
    if (SUB_FEE_ANCHOR_RE.test(localCtx)) {
      score = -15;
    } else if (PAYMENT_VERB_ANCHOR_RE.test(localCtx)) {
      score = 40;
    }

    candidates.push({ paise: parsed.value, score, order: order++ });
  }

  const positiveCandidates = candidates.filter((c) => c.score >= 0);
  const distinctAmounts = new Set(positiveCandidates.map((c) => c.paise));
  const ambiguousAmount = distinctAmounts.size >= 2;

  positiveCandidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order));
  // Only an amount beside a fee word ("Paid ₹500 for Tax 2026"), or one with no currency at all.
  const fees = new Set(candidates.map((c) => c.paise));
  const amountPaise = positiveCandidates[0]?.paise ?? (fees.size === 1 ? candidates[0]!.paise : candidates.length ? null : bareAmount(masked));
  return { amountPaise, ambiguousAmount };
}

const CREDIT_WORD_RE = /\b(received|credited|refund|refunded|cashback|deposited)\b/i;
const DEBIT_WORD_RE = /\b(paid|sent|debited|payment\s+(?:to|of)|transferred)\b/i;
/** Clauses about a reward riding along with the payment ("₹10 cashback credited") are not the payment itself. */
const REWARD_CLAUSE_RE = /\b(cashback|reward|rewards|scratch|coins?|points?|voucher)\b/i;

const clausesOf = (text: string) => text.split(/[\r\n!?;]+|(?<!\brs)\.\s+/i).filter((c) => c.trim());
/** Clauses of the original text that describe the payment itself: no reward talk, no promotional offer. */
const paymentClausesOf = (text: string) =>
  clausesOf(text).filter((c) => !REWARD_CLAUSE_RE.test(c) && !(PROMO_OFFER_TRIGGER_RE.test(c) && PROMO_REWARD_NOUN_RE.test(c)));

function clauseHasAmount(clause: string, amount: Paise): boolean {
  CURRENCY_CANDIDATE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CURRENCY_CANDIDATE_RE.exec(clause)) !== null) {
    const p = parsePaise(m[3] ?? '');
    if (p.ok && p.value === amount) return true;
  }
  return false;
}

/** "To BLUE TOKAI" or "From PRIYA" at the start of a line. Both, or neither, say nothing. */
function toOrFrom(text: string): 'debit' | 'credit' | null {
  const to = /^\s*to\b/im.test(text);
  return to === /^\s*from\b/im.test(text) ? null : to ? 'debit' : 'credit';
}
/** "From HDFC Bank 1234" is the user's own side, not the other party. */
const OWN_SIDE_RE = /^\s*(?:to|from)\b.*(?:\b(?:bank|a\/c|account|wallet)\b|x{2,}\d|\*{2,})/im;

/**
 * Direction of the primary payment, or null when it cannot be told apart. Reward/cashback clauses only
 * decide when nothing else does (a pure cashback receipt); when both directions remain, the clause that
 * carries the chosen amount decides, and if it is unclear too the user must choose.
 */
function detectDirection(text: string, promoStripped: string, amount: Paise | null): 'debit' | 'credit' | null {
  const sign = (c: string) => {
    const s = c.replace(PAID_YOU_RE, 'received');
    return { debit: DEBIT_WORD_RE.test(s), credit: CREDIT_WORD_RE.test(s) };
  };
  const primary = paymentClausesOf(text);
  const pick = (list: string[]) => {
    const debit = list.some((c) => sign(c).debit);
    const credit = list.some((c) => sign(c).credit);
    return debit === credit ? (debit ? 'both' : 'none') : debit ? 'debit' : 'credit';
  };
  // The heading above the amount ("To BLUE TOKAI", then "₹500") says which way it went.
  const heading = toOrFrom(text.slice(0, Math.max(0, text.search(/(?:₹|\brs\.?|\binr)\s*\d/i))));
  const main = pick(primary);
  if (main === 'debit' || main === 'credit') {
    // A note such as "Refund for tickets" must not turn a payment round: when only the note says so, the user chooses.
    const noteOnly = heading && heading !== main && (amount === null || pick(primary.filter((c) => clauseHasAmount(c, amount))) !== main);
    return noteOnly ? null : main;
  }
  if (main === 'both') {
    if (amount === null) return null;
    const own = pick(primary.filter((c) => clauseHasAmount(c, amount)));
    return own === 'debit' || own === 'credit' ? own : null;
  }
  const rewardOnly = pick(clausesOf(promoStripped));
  if (rewardOnly !== 'none') return rewardOnly === 'both' ? null : rewardOnly;
  // No paid/received word at all: the heading, or a lone To or From line further down.
  return heading ?? (OWN_SIDE_RE.test(text) ? null : toOrFrom(text));
}

/** Deterministic parser for shared payment receipt text or OCR output. With `today`, later dates are skipped and a missing year is filled in. */
export function parseReceiptText(rawText: string, today?: LocalDate): ParsedReceipt {
  const text = rawText.replace(/[\u00A0\u202F]/g, ' ').trim();

  const reference = extractReference(text);
  const localDate = extractDate(text, today);
  const paymentAppName = detectAppName(text);

  const promoStripped = stripPromoClauses(text);
  // "You received ₹20 cashback" under the payment is not a second amount to choose from, unless it is all there is.
  const withoutRewards = promoStripped
    .split(/([\r\n!?;]+|(?<!\brs)\.\s+)/i)
    .map((c) => (REWARD_CLAUSE_RE.test(c) && !DEBIT_WORD_RE.test(c) ? c.replace(/[^\r\n]/g, ' ') : c))
    .join('');
  const main = scanReceiptAmounts(withoutRewards);
  const { amountPaise, ambiguousAmount } = main.amountPaise ? main : scanReceiptAmounts(promoStripped);

  // What the receipt says happened, without its small print ("in case of failure the amount is refunded").
  const stated = statusText(text);
  const direction = detectDirection(stated, stripPromoClauses(stated), amountPaise);
  const merchant = extractMerchant(text, direction);
  const accountHintLast4 = extractLast4(text, direction);

  // Failure words are read from everything but the small print; completion only from non-promo, non-reward clauses.
  const paymentText = paymentClausesOf(stated).join('\n');
  let status: TxStatus = 'unknown';
  // "Plan expired on 12 Nov" is about what was bought, not the payment.
  const lapsed = /\b(?:payment|request|transaction|link|session)\b(?:(?!\b(?:plan|pack|policy|subscription)\b)[^\n])*\bexpired\b|^\s*expired\s*$/m.test(stated);
  if (lapsed || /\b(failed|failure|declined|unsuccessful|could\s+not\s+be\s+completed)\b/.test(stated)) status = 'failed';
  else if (/\b(reversed|reversal)\b/.test(stated)) status = 'reversed';
  else if (/\b(pending|processing|awaiting|initiated)\b/.test(stated)) status = 'pending';
  else if (/\b(completed|successful|success|paid|received|debited|credited|sent)\b/.test(paymentText)) status = 'completed';

  let confidence = 10;
  if (amountPaise) confidence += 35;
  if (direction) confidence += 15;
  if (reference) confidence += 20;
  if (localDate) confidence += 10;
  if (accountHintLast4 || merchant) confidence += 10;

  let finalConfidence = Math.min(100, confidence);
  if (ambiguousAmount || status === 'pending' || status === 'failed' || status === 'reversed') {
    finalConfidence = Math.min(finalConfidence, 65);
  }

  return {
    amountPaise,
    direction,
    status,
    reference,
    localDate,
    merchant,
    accountHintLast4,
    paymentAppName,
    ambiguousAmount,
    confidence: finalConfidence,
    parserVersion: RECEIPT_PARSER_VERSION,
  };
}
