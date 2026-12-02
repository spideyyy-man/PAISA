import { isLocalDate, type LocalDate } from '../dates/localDate';
import { parsePaise, type Paise } from '../money/paise';
import { normalizeReference, type TxStatus } from '../transactions/transaction';

export const RECEIPT_PARSER_VERSION = 'receipt-1';
export const MAX_SHARE_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_SHARE_MIME_TYPES = [
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
] as const;

export type ShareValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

export function validateSharePayload(p: {
  kind: 'text' | 'image';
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
  if (p.kind === 'image' && !p.fileUri) {
    return { ok: false, reason: 'Could not access the shared image.' };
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
  confidence: number;
  parserVersion: string;
};

const AMOUNT_RE = /(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i;
const UTR_RE = /(?:utr|upi\s*(?:transaction\s*)?id|upi\s*ref(?:\s*no\.?)?|ref(?:\s*no\.?)?|rrn|transaction\s*id)[:\s#-]*([a-z0-9]{8,24})/i;
const LAST4_RE = /(?:a\/c|acct|account|bank|xx|\*\*|x+)\s*[x*\-\s]*(\d{4})\b/i;
const ISO_DATE_RE = /\b(\d{4}-\d{2}-\d{2})\b/;
const DMY_DATE_RE = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/;

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};
const TEXT_DATE_RE = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,]+(\d{4})\b/i;

function extractDate(text: string): LocalDate | null {
  const iso = ISO_DATE_RE.exec(text);
  if (iso?.[1] && isLocalDate(iso[1])) return iso[1];

  const txt = TEXT_DATE_RE.exec(text);
  if (txt?.[1] && txt[2] && txt[3]) {
    const d = txt[1].padStart(2, '0');
    const m = MONTHS[txt[2].toLowerCase()];
    const candidate = `${txt[3]}-${m}-${d}`;
    if (isLocalDate(candidate)) return candidate;
  }

  const dmy = DMY_DATE_RE.exec(text);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    const candidate = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    if (isLocalDate(candidate)) return candidate;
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

/** Deterministic parser for shared payment receipt text or OCR output. */
export function parseReceiptText(rawText: string): ParsedReceipt {
  const text = rawText.trim();
  const amtMatch = AMOUNT_RE.exec(text);
  const parsedAmt = amtMatch?.[1] ? parsePaise(amtMatch[1]) : null;
  const amountPaise = parsedAmt?.ok && parsedAmt.value > 0 ? parsedAmt.value : null;

  const low = text.toLowerCase();
  let direction: 'debit' | 'credit' | null = null;
  if (/\b(received|credited|refund|cashback|deposited)\b/.test(low)) direction = 'credit';
  else if (/\b(paid|sent|debited|completed|payment\s+to|transferred)\b/.test(low)) direction = 'debit';

  let status: TxStatus = 'unknown';
  if (/\b(failed|declined|unsuccessful)\b/.test(low)) status = 'failed';
  else if (/\b(reversed|reversal)\b/.test(low)) status = 'reversed';
  else if (/\b(pending|processing)\b/.test(low)) status = 'pending';
  else if (/\b(completed|successful|success|paid|received)\b/.test(low)) status = 'completed';

  const utrMatch = UTR_RE.exec(text);
  const reference = normalizeReference(utrMatch?.[1]);
  const last4Match = LAST4_RE.exec(text);
  const accountHintLast4 = last4Match?.[1] ?? null;
  const localDate = extractDate(text);
  const paymentAppName = detectAppName(text);

  const merchantMatch = /\b(?:to|paid to|from)\s+([A-Za-z0-9][A-Za-z0-9 &._'-]{1,40}?)(?:\n|\r|\s+(?:on|via|upi|utr|ref|at|₹|rs)|[.,;]|$)/i.exec(text);
  const merchant = merchantMatch?.[1]?.trim().slice(0, 60) ?? null;

  let confidence = 10;
  if (amountPaise) confidence += 35;
  if (direction) confidence += 15;
  if (reference) confidence += 20;
  if (localDate) confidence += 10;
  if (accountHintLast4 || merchant) confidence += 10;

  return {
    amountPaise,
    direction,
    status,
    reference,
    localDate,
    merchant,
    accountHintLast4,
    paymentAppName,
    confidence: Math.min(100, confidence),
    parserVersion: RECEIPT_PARSER_VERSION,
  };
}
