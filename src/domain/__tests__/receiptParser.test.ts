import { MAX_SHARE_FILE_BYTES, parseReceiptText, validateSharePayload } from '../connectivity/receiptParser';
import { MAX_PAISE } from '../money/paise';

describe('receiptParser hardening (PARS-02)', () => {
  test('ignores leading Avl Bal / Balance and extracts verb-anchored Paid amount', () => {
    const receipt = parseReceiptText('SBI Alert\nAvl Bal: ₹54,320.10\nPaid ₹750.50 to Blue Tokai\n15 Nov 2026\nUTR: 612398765432');
    expect(receipt.amountPaise).toBe(75050);
    expect(receipt.ambiguousAmount).toBe(false);
    expect(receipt.direction).toBe('debit');
    expect(receipt.status).toBe('completed');
    expect(receipt.localDate).toBe('2026-11-15');
    expect(receipt.confidence).toBeGreaterThanOrEqual(70);

    const balanceOnly = parseReceiptText('Account statement\nBalance ₹10,000.00\nAvailable Balance: Rs. 10,000.00 Cr');
    expect(balanceOnly.amountPaise).toBeNull();
    expect(balanceOnly.ambiguousAmount).toBe(false);
  });

  test('never treats INR-prefixed UTRs or glued alphanumeric reference tokens as currency', () => {
    const withInrUtr = parseReceiptText('Google Pay\nUTR: INR123456789012\nPaid ₹325.00 to Metro\nCompleted');
    expect(withInrUtr.amountPaise).toBe(32500);
    expect(withInrUtr.reference).toBe('INR123456789012');
    expect(withInrUtr.ambiguousAmount).toBe(false);

    const unspacedTokens = parseReceiptText('Ref INR987654321012 · Token INR1234AB · Code WINR 500');
    expect(unspacedTokens.amountPaise).toBeNull();
    expect(unspacedTokens.ambiguousAmount).toBe(false);
  });

  test('ignores promotional cashback teasers without flipping debit direction to credit', () => {
    const parsed = parseReceiptText('Paid ₹450.00 to Zomato\nUPI Ref: 655443322110\nWin up to ₹200 cashback on next order!');
    expect(parsed.amountPaise).toBe(45000);
    expect(parsed.direction).toBe('debit');
    expect(parsed.ambiguousAmount).toBe(false);
    expect(parsed.confidence).toBeGreaterThanOrEqual(70);

    const promoOnly = parseReceiptText('Scratch card to win up to ₹150 cashback on orders above ₹499!');
    expect(promoOnly.amountPaise).toBeNull();
  });

  test('flags ambiguousAmount and caps confidence < 70 on distinct candidate amounts, not repeated hero amounts', () => {
    const repeatedSame = parseReceiptText('Google Pay\n₹750.50\nPaid to Blue Tokai\nAmount paid: ₹750.50\nUTR: 612398765432');
    expect(repeatedSame.amountPaise).toBe(75050);
    expect(repeatedSame.ambiguousAmount).toBe(false);
    expect(repeatedSame.confidence).toBeGreaterThanOrEqual(70);

    const twoDistinct = parseReceiptText('PhonePe\nPaid ₹500.00 to Merchant\nTotal ₹520.00\nUTR: 612398765432\n15 Nov 2026');
    expect(twoDistinct.amountPaise).toBe(50000);
    expect(twoDistinct.ambiguousAmount).toBe(true);
    expect(twoDistinct.confidence).toBeLessThan(70);
  });

  test('prioritizes pending, failed, and reversed over Paid/Received and caps confidence < 70', () => {
    const failed = parseReceiptText('Payment of ₹500.00 to Merchant failed\nUPI transaction ID: 612398765432\n15 Nov 2026');
    expect(failed.amountPaise).toBe(50000);
    expect(failed.direction).toBe('debit');
    expect(failed.status).toBe('failed');
    expect(failed.confidence).toBeLessThan(70);

    const pending = parseReceiptText('Paid ₹800.00 to Electricity Board\nStatus: Pending\nUTR: 698877665544\n15 Nov 2026');
    expect(pending.status).toBe('pending');
    expect(pending.confidence).toBeLessThan(70);

    const reversed = parseReceiptText('Sent ₹299.00 to Store\nTransaction reversed\nUTR: 611223344556\n15 Nov 2026');
    expect(reversed.status).toBe('reversed');
    expect(reversed.confidence).toBeLessThan(70);
  });

  test('a cashback or reward line never reverses the primary payment direction', () => {
    const paidWithCashback = parseReceiptText('Paid ₹450.00 to Zomato\nYou received ₹20 cashback\nUTR: 655443322110\n15 Nov 2026');
    expect(paidWithCashback.direction).toBe('debit');
    expect(paidWithCashback.amountPaise).toBe(45000);

    const rewardCredited = parseReceiptText('Paid ₹1,200 to Croma. ₹50 cashback credited to your wallet\nUPI Ref: 600011112222');
    expect(rewardCredited.direction).toBe('debit');

    const pureCashback = parseReceiptText('₹25 cashback credited to your Paytm wallet');
    expect(pureCashback.direction).toBe('credit');
  });

  test('conflicting debit and credit words leave direction unknown unless the amount line decides', () => {
    // Same clause says both: the user must choose
    expect(parseReceiptText('₹500 debited and credited back\nUTR: 600011113333').direction).toBeNull();
    // The amount's own line decides
    const decided = parseReceiptText('Received ₹900 from Priya\nLast payment sent was on 2 Nov\nUTR: 600033334444');
    expect(decided.direction).toBe('credit');
    // No direction words at all
    expect(parseReceiptText('Transaction details\n₹300.00\nUTR: 600055556666').direction).toBeNull();
  });

  test('promotional text cannot establish completed status', () => {
    const unknown = parseReceiptText('Transaction details\n₹300.00 to Shop\nGet ₹50 cashback, already credited to 2 lakh users!');
    expect(unknown.status).toBe('unknown');
    expect(parseReceiptText('Paid ₹300.00 to Shop').status).toBe('completed');
  });

  test('enforces paise precision, NBSP normalization, overflow rejection, and MAX_SHARE_FILE_BYTES boundary', () => {
    expect(parseReceiptText('Paid ₹\u00A00.01 to Test').amountPaise).toBe(1);
    expect(parseReceiptText('Paid ₹9,999,999,999,999.99 to Treasury').amountPaise).toBe(MAX_PAISE);
    expect(parseReceiptText('Paid ₹10,000,000,000,000.00 to Overflow').amountPaise).toBeNull();
    expect(parseReceiptText('Paid ₹99.999 to PrecisionError').amountPaise).toBeNull();
    expect(parseReceiptText('Paid ₹0.00 to Zero').amountPaise).toBeNull();

    expect(
      validateSharePayload({
        kind: 'image',
        mimeType: 'image/png',
        text: null,
        fileUri: 'file:///cache/exact.png',
        fileSizeBytes: MAX_SHARE_FILE_BYTES,
      }).ok,
    ).toBe(true);

    expect(
      validateSharePayload({
        kind: 'image',
        mimeType: 'image/png',
        text: null,
        fileUri: 'file:///cache/over.png',
        fileSizeBytes: MAX_SHARE_FILE_BYTES + 1,
      }).ok,
    ).toBe(false);
  });
});
