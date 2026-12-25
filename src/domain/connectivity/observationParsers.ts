import { parsePaise, type Paise } from '../money/paise';
import { normalizeReference, type TxStatus } from '../transactions/transaction';
import type { BankBalanceType } from '../accounts/account';
import { findPaymentAppByPackage, type KnownPaymentApp } from './bankRegistry';

export const NOTIFICATION_PARSER_VERSION = 'notification-3';
export const SMS_PARSER_VERSION = 'sms-3';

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

/** The value must hold a digit and not run into "@": "Refreshment" and "UPI ID shop@bank" are not references. */
const REF_RE =
  /\b(?:utr|rrn|upi(?:\s*(?:transaction|txn))?\s*id|upi(?=\s*:)|(?:transaction|txn)\s*(?:id|no|number)|(?:upi\s*|bank\s*)?ref(?:erence)?)\.?\s*(?:(?:no|number|id)\b\.?)?[\s:#-]*((?=[a-z]*\d)[a-z0-9]{8,24})\b(?![.\w-]*@)/gi;
/** ICICI "UPI: 5432...", Axis "UPI/P2M/5432.../SHOP", Canara "IMPS: 1234...", HDFC "(UPI 5432...)", "reversal of UPI txn 5432...". */
const RAIL_REF_RE = /\b(?:upi|imps|neft|rtgs)(?:\s+(?:txn|transaction))?[\s:/-]+(?:(?:p2[am]|[cd]r)\s*\/\s*)?(\d{12})\b(?![.\w-]*@)/i;

/** The payment reference in a message or receipt. Banks quote the 12-digit UPI number; app-only ids match nothing else. */
export function extractReference(text: string): string | null {
  const found = [...text.matchAll(REF_RE)].map((m) => m[1]!).filter((r) => (r.match(/\d/g) ?? []).length >= 4);
  return normalizeReference(found.find((r) => /^\d{12}$/.test(r)) ?? RAIL_REF_RE.exec(text)?.[1] ?? found[0]);
}

/** "XX123", "x2451", "***12345", "...5494": banks show 3 to 6 digits after a mask. */
const MASKED_ACCOUNT_RE = /(?:(?:(?<![a-z0-9])|(?<=a\/c|acct|account|card|no))(?:x{2,}[\s-]?|x)|\*{2,}[\s-]?|\.{3})(\d{3,6})\b/i;
const PLAIN_ACCOUNT_RE = /\b(?:a\/c|ac|acct|account|card|bank)\b\s*(?:no\.?\s*)?(?:ending(?:\s+(?:with|in))?\s*)?[\s:*x-]*(?!1800\b)(\d{4})\b/i;
const shownDigits = (text: string) => (MASKED_ACCOUNT_RE.exec(text) ?? PLAIN_ACCOUNT_RE.exec(text))?.[1]?.slice(-4) ?? null;
/** What follows "from" when money left, and "credited to" or "received in" when it came: the user's own side, up to where the other side starts. */
const OWN_SIDE_RE = {
  debit: /\bfrom\b(?:(?!\b(?:to|from|by|via|for)\b)[^;])*/gi,
  credit: /\b(?:credited|deposited|received)\s+(?:to|in|into)\b(?:(?!\b(?:to|from|by|via|for)\b)[^;])*/gi,
};
/** The last four digits of the user's account, or the three the bank chose to show. A loan or payee number may come first. */
export function extractLast4(text: string, direction: 'debit' | 'credit' | null = null): string | null {
  for (const m of direction ? text.matchAll(OWN_SIDE_RE[direction]) : []) {
    const own = shownDigits(m[0]);
    if (own) return own;
  }
  return shownDigits(text);
}
const VPA_RE = /\b([a-z0-9.\-_]{2,}@[a-z]{2,})\b/i;
const BAL_RE =
  /\b(?:avl\.?\s*bal(?:ance)?|available\s*bal(?:ance)?|ledger\s*bal(?:ance)?|clear\s*bal(?:ance)?|closing\s*bal(?:ance)?|updated\s*bal(?:ance)?|eff(?:ective)?\.?\s*bal(?:ance)?|a\/c\s*bal(?:ance)?|bal(?:ance)?)\s*[:=-]*\s*(?:is\s*)?(?:₹|rs[.:]?|inr)\s*([0-9](?:[0-9,]*[0-9])?(?:\.[0-9]{1,2})?)(?![0-9]|\.[0-9])/i;

const MASK_BAL_OR_LIMIT_RE =
  /\b(?:avl\.?\s*bal(?:ance)?|available\s*bal(?:ance)?|ledger\s*bal(?:ance)?|clear\s*bal(?:ance)?|closing\s*bal(?:ance)?|updated\s*bal(?:ance)?|eff(?:ective)?\.?\s*bal(?:ance)?|wallet\s*bal(?:ance)?|fampay\s*bal(?:ance)?|a\/c\s*bal(?:ance)?|bal(?:ance)?|avl\.?\s*lmt|avl\.?\s*limit|available\s*limit|credit\s*limit)\b(?:\s+is)?\s*[:=-]*\s*(?:₹|rs[.:]?|inr)?\s*[0-9][0-9,]*(?:\.[0-9]+)?(?:\s*(?:cr|dr))?/gi;
const MASK_REF_SPAN_RE =
  /\b(?:utr|upi\s*(?:transaction\s*)?id|upi\s*ref(?:\s*no\.?)?|upi\s*txn\s*id|ref(?:\s*no\.?)?|rrn|txn\s*id|transaction\s*id)\s*[:#-]*\s*[a-z0-9-]{6,26}\b/gi;
const MASK_GLUED_REF_RE = /\b(?:inr|rs)[0-9]{8,}(?![0-9.]|[a-z])/gi;
const MASK_ALNUM_CURRENCY_RE = /(?:₹|\brs[.:]?|\binr)\s*[0-9][0-9.,]*[a-z][a-z0-9]*/gi;
const INLINE_PROMO_RE =
  /\b(?:(?:scratch(?:\s+card)?\s+(?:to\s+)?)?(?:get|win|earn|unlock|claim|avail)(?:\s+(?:up\s*to|upto|flat|assured))?|(?:up\s*to|upto|flat))\s*(?:₹|rs[.:]?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?(?:\s+(?:cashback|voucher|reward|rewards|off|discount|bonus))?(?:\s+on\s+(?:orders?|txns?|transactions?|payments?|recharges?)\s+(?:above|over|of)\s*(?:₹|rs[.:]?|inr)\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?)?/gi;
const PROMO_OFFER_TRIGGER_RE =
  /\b(?:get|win|earn|up\s*to|upto|flat|scratch(?:\s+card)?|unlock|claim|avail|min(?:imum)?\s+(?:txn|transaction|order)|orders?\s+above|next\s+(?:order|payment|recharge)|offer|promo)\b/i;
const PROMO_REWARD_NOUN_RE = /\b(?:cashback|reward|rewards|voucher|coupon|off|discount|bonus|assured)\b/i;
const COMPLETED_POSTING_PHRASE_RE = /\b(?:credited\s+to|debited\s+from|received\s+in|deposited\s+in)\b/i;
const CURRENCY_CANDIDATE_RE =
  /(?<![A-Za-z0-9])(₹|(?:rs[.:]?|inr)(?![A-Za-z]))(\s*)([0-9](?:[0-9,]*[0-9])?(?:\.[0-9]{1,2})?)(?![0-9A-Za-z]|\.[0-9]|,[0-9])/gi;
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
  return bareAmount(masked);
}

/** SBI UPI alerts name no currency: "A/C X1234 debited by 500.0 on date ...". */
export function bareAmount(text: string): Paise | null {
  const bare = /\b(?:debited|credited)\s+(?:by|for|with)\s+([0-9][0-9,]*(?:\.[0-9]{1,2})?)(?![0-9A-Za-z]|\.[0-9])/i.exec(text);
  const parsed = bare?.[1] ? parsePaise(bare[1]) : null;
  return parsed?.ok && parsed.value > 0 ? parsed.value : null;
}

/** "Rahul paid you ₹500" / "Rahul sent ₹500 to your bank account": money coming in, despite the outgoing verb. */
export const PAID_YOU_RE =
  /\b(?:paid|sent)(?=\s+(?:(?:₹|rs[.:]?|inr)\s*[\d,.]+\s+)?(?:to\s+)?you\b)|(?<=\w\s)(?<!\byou\s)(?:paid|sent)(?=\s+(?:₹|rs[.:]?|inr)\s*[\d,.]+\s+to\s+your\s+(?:\w+\s+){0,2}(?:a\/c|account)\b)/gi;
/** Advance notice of a movement that has not happened yet. */
const UPCOMING_RE = /\b(?:will|shall|would)\s+(?:be|get)\s+(?:auto[\s-]*)?(?:debited|charged|deducted|credited|refunded|reversed)\b/gi;
/** Conditions, footers and small print say what might happen, never what did. */
const FINE_PRINT_RE =
  /\b(?:if|in\s+case|unless|(?:may|might)\s+(?:be|get|take|remain))\b(?:rs\.|\.(?=\d)|[^.!?\n])*|\b(?:already\s+paid|paid\s+already)\b|\bany\s+(?:failed|declined|pending)\b|\b(?:failed|declined|unsuccessful|pending|debited)\s*\?|\bprocessing\s+(?:fee|charge)s?\b/gi;
const EMI_OFFER_RE = /\bconvert\b[^\n]*emi\b[^\n]*/gi;
/** "can be credited", "to be paid", "has not been received". "not debited" stays: it marks a failure. */
const NOT_DONE_RE =
  /\b(?:can|could|to)\s+(?:be|get)\s+(?:auto[\s-]*)?(?:credited|debited|paid|received|charged|deducted|refunded)\b|(?:\b(?:not|never)|n['’]t)\s+(?:(?:yet|been|be)\s+){0,2}(?:paid|received|credited)\b/gi;
const MONEY_REQUEST_RE = /\b(?:payment|collect|money)\s+request\b|\brequest\s+(?:of|for)\s*(?:₹|rs|inr)/i;
/** A request that says this was also carried out, unless it only says what approving it would do. */
const REQUEST_MET_RE = /\b(?:debited|credited|paid|transferred|deducted|withdrawn|refunded|(?:is|was|been)\s+successful)\b/i;
const ON_APPROVAL_RE = /\bon\s+(?:approv|accept)|\b(?:approve|accept|once|when|after)\b/i;
const LOAN_OFFER_RE = /\bloan\b[^]*\b(?:get|avail|apply|approved|offer|eligible|up\s*to|instant(?:ly)?)\b|\b(?:get|avail|apply|approved|offer|eligible|up\s*to|instant(?:ly)?)\b[^]*\bloan\b/i;
const LOAN_MOVED_RE = /\b(?:debited|deducted|paid|(?:been|was|is)\s+credited)\b/i;

function dropRequestsAndOffers(clause: string): string {
  const now = clause.replace(UPCOMING_RE, ' ');
  if (MONEY_REQUEST_RE.test(clause) && (!REQUEST_MET_RE.test(now) || ON_APPROVAL_RE.test(clause)))
    return ` request ${/\b(?:expired|failed|declined)\b/i.exec(clause)?.[0] ?? ''} `;
  return LOAN_OFFER_RE.test(clause) && !LOAN_MOVED_RE.test(now) ? ' ' : clause;
}

/** The text without anything that is only possible, asked for or offered. */
const settled = (text: string) =>
  text
    .replace(EMI_OFFER_RE, ' ')
    .replace(FINE_PRINT_RE, ' ')
    .replace(NOT_DONE_RE, ' ')
    .split(/([\r\n!?;]+|(?<!\brs)\.\s+|\s+·\s+)/i)
    .map(dropRequestsAndOffers)
    .join('');
/** The part of a message that says what happened, in lower case, for reading the status. */
export const statusText = (text: string) => settled(text).replace(UPCOMING_RE, ' ').toLowerCase();

function extractDirection(text: string): 'debit' | 'credit' | null {
  let cleaned = settled(maskSpaces(stripPromoClauses(text), MASK_BAL_OR_LIMIT_RE))
    .toLowerCase()
    .replace(PAID_YOU_RE, 'received')
    // Federal Bank: "SHOP has received Rs 21.00 from your A/c".
    .replace(/\bhas received\b(?=[^\n]{0,60}\bfrom your\b)/, 'debited');
  const rest = cleaned.replace(UPCOMING_RE, ' ');
  // Only the notice, nothing that already happened: leave the direction open so it goes to review.
  if (rest !== cleaned && !/\b(debited|credited|paid|sent|spent|withdrawn|received|transferred|deducted|deposited|refunded)\b/.test(rest)) return null;
  cleaned = rest;
  // The first verb wins: bank alerts read "Acct XX1 debited for Rs 99; MERCHANT credited".
  const credit = cleaned.search(/\b(reversed|reversal|refunded|refund|credited|received|deposited|cashback|(?:cash\s+|(?<!\w\s))deposit\s+of)\b|\bcr\b\.?\s*(?=inr|rs|₹|to\b)/);
  const debit = cleaned.search(/\b(debited|paid|sent|spent|withdrawn|deducted|charged|purchase|transferred(?:\s+to)?)\b|\bdr\b\.?\s*(?=inr|rs|₹|from\b)/);
  if (credit === -1 && debit === -1) {
    // No verb at all: "Payment Successful! Rs 80 from A/c XX1", "Payment of Rs 80 failed". A bill or a request is not a payment.
    if (/\b(?:transaction|txn)\b.*\b(?:made using|done at)\b|\bpayment\b[^]*\bsuccess/.test(cleaned)) return 'debit';
    return /\bpayment\b[^]*\b(?:pending|processing|failed)\b/.test(cleaned) && !/\b(?:request|requested|bill|due|overdue)\b/.test(cleaned) ? 'debit' : null;
  }
  if (debit === -1) return 'credit';
  if (credit === -1) return 'debit';
  return credit < debit ? 'credit' : 'debit';
}

function extractStatus(text: string): TxStatus {
  const low = statusText(text);
  if (/\b(reversed|reversal)\b/.test(low)) return 'reversed';
  if (/\b(failed|declined|unsuccessful|could not be completed|not (?:be(?:en)? )?debited)\b/.test(low)) return 'failed';
  const done = /\b(debited|credited|completed|successful|success)\b|\b(?:dr|cr)\.?\s*(?:inr|rs|₹|from\b|to\b)/.test(low);
  if (/\b(pending|processing|awaiting)\b/.test(low) || (!done && /\binitiated\b/.test(low))) return 'pending';
  if (done || /\b(paid|received|sent|spent|withdrawn|deducted|charged|deposited|transferred|refunded|(?:made|done)\s+(?:using|at))\b/.test(low)) return 'completed';
  // SBI debit card: "Thank you for using your SBI Debit Card ... for a purchase worth Rs 500". A bare "purchase of" may be an OTP or an offer.
  if (/\bfor using your\b[^\n]*\bpurchase\s+(?:worth|of|for)\b/.test(low)) return 'completed';
  return 'unknown';
}

const FOOTER_RE = /\b(?:not\s+(?:you|u)\b|if\s+not\b|call\s+\d|sms\s+bl(?:oc)?k|to\s+(?:dispute|block)\b|never\b|cheque\s+deposits|do\s*not\b)/i;
const NAME = String.raw`((?:M\/s\.?\s+)?[A-Za-z0-9][A-Za-z0-9 &._'’*()-]{1,120}?)`;
const NAME_END = String.raw`(?=\s+(?:on|at|from|to|via|using|thru|through|ref|refno|utr|upi|bal|avl|for|with|dt|txn|was|is|has|credited|debited|successful|failed|declined|pending|rs|inr)\b|\s*[·;,\r\n]|\s*₹|\s+-\s|\s+\d{2}-\d{2}-|\s+in\s+(?:your|a\/c|ac|acct|account)\b|\s*\((?:upi|ref|utr|rrn)\b|(?<!\b(?:dr|mr|mrs|ms|sri|smt|st))\.(?:\s|$)|\s*$)`;
const named = (words: string) => new RegExp(String.raw`\b(?:${words})(?:\s*:\s*|\s+)\.{0,2}${NAME}${NAME_END}`, 'gi');
const vpaAfter = (words: string) => new RegExp(String.raw`\b(?:${words})\s*:?\s*(?:vpa\s+|upi\s+id\s*:?\s*)?([a-z0-9._-]{2,}@[a-z]{2,})\b(?!\.[a-z])`, 'i');
const PAYEE_RE = named('to|at|towards');
/** "towards Autopay for SPOTIFY": the shop is the one after it. */
const AUTOPAY_FOR_RE = named(String.raw`(?:auto[\s-]?pay|e?-?mandate)\s+for`);
const PAYEE_VPA_RE = vpaAfter('to|at|towards');
const PAYER_RE = named('from|by');
const PAYER_VPA_RE = vpaAfter(String.raw`(?:from|by)(?:\s+a\/c\s+linked\s+to)?`);
const AT_RE = named('at');
const ON_RE = named('on');
/** The user's own bank, card or account, an amount, a date or a phone number is never the other party. */
const NOT_A_NAME_RE =
  /^(?:your?|a\/c|ac|acct|account|vpa|mobile|be|view|claim|receive|know|pay now|neft|imps|rtgs|transfer|upi|pos|insufficient|rs|inr)\b|^date\s+\d|\b(?:bank|wallet)\b|\b(?:credit|debit)\s+card\b(?!\s+bill)|^card\b|^[\d\s.:-]+(?:am|pm|hrs|ist)?$|^\d{1,2}(?:st|nd|rd|th)?[ -]?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d|^(?:auto[\s-]?pay|e?-?mandate)$/i;

/** The other party: who was paid, or who paid. With no known direction the payee is tried first. */
export function extractMerchant(text: string, direction: 'debit' | 'credit' | null): string | null {
  const body = stripPromoClauses(text).split(FOOTER_RE)[0]!;
  const vpa = (direction === 'credit' ? PAYER_VPA_RE : PAYEE_VPA_RE).exec(body)?.[1];
  if (vpa) return vpa.toLowerCase().slice(0, 60);
  const special =
    direction === 'credit'
      ? // "Rahul paid you ₹500", "Asha sent ₹500 to your account"
        /(?:^|[:·\n])\s*([A-Za-z][A-Za-z0-9 .&'-]{1,60}?)\s+(?:has\s+)?(?:paid|sent)\s+(?:you\b|(?:₹|rs|inr)[^·\n]*\bto your?\b)/i.exec(body)
      : // ICICI "...debited for Rs 99; NETFLIX credited", Axis "UPI/P2M/5432.../SHOP"
        (/(?:;|\bBal\s+Rs\s+[\d,.]+)\s*([A-Za-z][^;.\n]{1,60}?)\s+credited\b/i.exec(body) ??
          // Axis cards put the shop alone on the line after the time.
          /\bIST\n([^\n]{2,60})\nAvl\b/i.exec(body) ??
          /\bUPI\/(?:P2[AM]|[CD]R)\/\d+\/([^\r\n/.;]{2,60}?)(?=\s+-\s|[\r\n/.;]|$)/i.exec(body) ??
          // IDFC "debited ... for NETFLIX autopay"
          /\bfor\s+(?:your\s+)?([A-Za-z](?:(?!\bfor\b)[^;.\n]){1,60}?)\s+(?:autopay|mandate)\b/i.exec(body));
  if (special?.[1] && !NOT_A_NAME_RE.test(special[1])) return special[1].trim();
  const order = direction === 'credit' ? [PAYER_RE, AT_RE] : [PAYEE_RE, AUTOPAY_FOR_RE, ...(/\b(?:spent|purchase)\b/i.test(body) ? [ON_RE] : []), ...(direction === null ? [PAYER_RE] : [])];
  for (const re of order) for (const m of body.matchAll(re)) if (!NOT_A_NAME_RE.test(m[1]!)) return m[1]!.trim().slice(0, 60);
  return null;
}

/** A title that is a person or shop ("Chai Point") names the other party; "Payment sent" or an amount does not. */
const GENERIC_TITLE_RE = /₹|\b(?:rs|inr|payment|paid|sent|money|received|transaction|txn|debited|credited|alert|upi|bank|reward|cashback|offer|refund|due|bill)\b/i;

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
  const reference = extractReference(full);
  const accountHintLast4 = extractLast4(full, direction);
  const vpaMatch = VPA_RE.exec(full);
  const vpaHint = vpaMatch?.[1]?.toLowerCase() ?? null;
  const merchant = extractMerchant(full, direction) ?? (normTitle && normTitle !== paymentApp?.name && !GENERIC_TITLE_RE.test(normTitle) ? normTitle.slice(0, 60) : null);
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
  const reference = extractReference(full);
  const accountHintLast4 = extractLast4(full, direction);
  const vpaMatch = VPA_RE.exec(full);
  const vpaHint = vpaMatch?.[1]?.toLowerCase() ?? null;
  const merchant = extractMerchant(full, direction);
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
