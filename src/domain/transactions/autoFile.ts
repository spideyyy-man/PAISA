import type { AccountKind } from '../accounts/account';
import type { Transaction, TxSource } from './transaction';

/** Setting key; captured payments are filed automatically unless it is false. */
export const AUTO_FILE_KEY = 'auto_file_captured';

/** Sources that arrive with no one at the keyboard. A shared receipt is not one: its screen asks. */
export const isUnattendedSource = (s: TxSource): boolean => s === 'sms' || s === 'notification' || s === 'account_aggregator';

/** Everything Paisa reads for the user, a shared receipt included. */
export const isCapturedSource = (s: TxSource): boolean => isUnattendedSource(s) || s === 'share_intent';

/** Still waiting for the user to say what it was. */
export const awaitsSorting = (t: Pick<Transaction, 'type' | 'needsReview' | 'source'>): boolean =>
  t.type === 'unclassified_incoming' ||
  t.type === 'unclassified_outgoing' ||
  (t.needsReview && isCapturedSource(t.source) && (t.type === 'expense' || t.type === 'income'));

/** True while the user may say what it was, including a transfer. A statement never says a row was the user's own money, so its rows always can. */
export const canClassify = (t: Pick<Transaction, 'type' | 'needsReview' | 'source'>): boolean =>
  awaitsSorting(t) || (t.source === 'csv_import' && (t.type === 'expense' || t.type === 'income'));

/** Money that only moves between the user's own pockets: filing it as spending or income would count it twice. */
export function looksLikeOwnMoney(text: string, accountKind: AccountKind, direction: 'debit' | 'credit'): boolean {
  if (/\batm\b|\bwithdrawn\b|\bcash\b.{0,20}(withdraw|deposit)|deposit\w*.{0,20}\bcash\b|added to .{0,30}wallet|wallet\s*(top.?up|load)|self.?transfer|^(?:atw|nwd|eaw)[-/ ]|\bcash\s*wdl\b/i.test(text)) return true;
  // A refund is not income: it stays unclassified until it is linked to what was bought.
  if (direction === 'credit' && /refund|revers/i.test(text)) return true;
  // On a card account a debit is a purchase, but a credit is usually the bill being paid.
  if (accountKind === 'credit_card') return direction === 'credit';
  return /credit\s*card|card\s*bill|\bcred\b|\bcc\s*[\dx*]{8,}.{0,20}autopay|\bcred\s?club\b|billpay.{0,20}\bhdfcpe\b/i.test(text);
}

// First match wins, so the narrower names come first. Names must match the seeded categories.
const RULES: [RegExp, string][] = [
  [/netflix|spotify|hotstar|prime video|bookmyshow|\bpvr\b|\binox\b/i, 'Entertainment'],
  [/instamart|blinkit|zepto|bigbasket|d-?mart|grocer|kirana|supermarket/i, 'Groceries'],
  [/swiggy|zomato|restaurant|\bcafe\b|dominos|pizza|mcdonald|\bkfc\b|starbucks|bakery/i, 'Food & Dining'],
  [/petrol|\bfuel\b|\bhpcl\b|\bbpcl\b|\biocl\b|indian\s*oil|filling station/i, 'Fuel'],
  [/irctc|makemytrip|goibibo|redbus|indigo|air india|\boyo\b/i, 'Travel'],
  [/\buber\b|\bola\b|rapido|\bmetro\s*(rail|card)|\bdmrc\b|fastag/i, 'Transport'],
  [/amazon|flipkart|myntra|ajio|meesho|nykaa/i, 'Shopping'],
  [/airtel|\bjio\b|vodafone|electricity|bescom|recharge|broadband|billdesk|\bgas\b/i, 'Bills & Utilities'],
  [/pharm|apollo|\b1mg\b|hospital|clinic|medical/i, 'Health'],
];

const INCOME_RULES: [RegExp, string][] = [
  [/salary|payroll/i, 'Salary'],
  [/\binterest\b|\bint\.?\s*(cr|paid)/i, 'Interest'],
];

/** Category name for a well-known merchant or kind of credit, or null. */
export const guessCategoryName = (text: string, incoming = false): string | null => (incoming ? INCOME_RULES : RULES).find(([re]) => re.test(text))?.[1] ?? null;
