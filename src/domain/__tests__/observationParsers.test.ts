import { parseBankSmsObservation, parseNotificationObservation } from '../connectivity/observationParsers';
import { MAX_PAISE } from '../money/paise';

describe('observationParsers hardening (PARS-01)', () => {
  test('extracts true transaction amount when Avl Bal / Balance / Avl Limit precedes the transaction', () => {
    const smsAvail = parseBankSmsObservation({
      sender: 'AD-SBIBNK',
      body: 'Avl Bal: ₹1,25,000.50. A/c XX4321 debited by Rs. 1,450.75 at FreshMart. Ref No 612345678901.',
    });
    expect(smsAvail.amountPaise).toBe(145075);
    expect(smsAvail.direction).toBe('debit');
    expect(smsAvail.balancePaise).toBe(12500050);
    expect(smsAvail.balanceType).toBe('available');
    expect(smsAvail.accountHintLast4).toBe('4321');
    expect(smsAvail.parseError).toBeNull();

    const smsLedger = parseBankSmsObservation({
      sender: 'AX-HDFCBK',
      body: 'Ledger Bal: INR 4,500.00 · Credited INR 750.00 to A/c XX9876 from Salary.',
    });
    expect(smsLedger.amountPaise).toBe(75000);
    expect(smsLedger.direction).toBe('credit');
    expect(smsLedger.balancePaise).toBe(450000);
    expect(smsLedger.balanceType).toBe('ledger');

    const cardLimit = parseNotificationObservation({
      packageName: 'com.csam.icici.bank.imobile',
      title: 'Avl Limit: ₹80,000',
      body: 'Spent ₹1,299.00 on Card XX5566 at Amazon.',
    });
    expect(cardLimit.amountPaise).toBe(129900);
    expect(cardLimit.direction).toBe('debit');
  });

  test('rejects INR-prefixed UTRs, glued alphanumeric tokens, and word-embedded INR while accepting valid currency', () => {
    const notif = parseNotificationObservation({
      packageName: 'com.google.android.apps.nbu.paisa.user',
      title: 'UTR: INR123456789012',
      body: 'Ref No INR9988776655 · Token INR1234AB · Code WINR 500 · Paid INR 1,200.00 to Store',
    });
    expect(notif.amountPaise).toBe(120000);
    expect(notif.reference).toBe('INR123456789012');
    expect(notif.direction).toBe('debit');

    expect(parseBankSmsObservation({ body: 'Debited INR500.00 from A/c XX1122' }).amountPaise).toBe(50000);
    expect(parseBankSmsObservation({ body: 'Paid Rs.450 to Cafe' }).amountPaise).toBe(45000);
    expect(parseBankSmsObservation({ body: 'Sent ₹99.5 to Vendor' }).amountPaise).toBe(9950);
    expect(parseBankSmsObservation({ body: 'Ref INR123456789012 and WINR 500 only' }).amountPaise).toBeNull();
  });

  test('ignores promotional cashback teasers without flipping debit to credit, while preserving real cashback credits', () => {
    const debitWithPromo = parseNotificationObservation({
      packageName: 'com.phonepe.app',
      title: 'Sent ₹500 to Merchant',
      body: 'Scratch card to win up to ₹100 cashback! Win Rs.100 voucher on next recharge.',
    });
    expect(debitWithPromo.amountPaise).toBe(50000);
    expect(debitWithPromo.direction).toBe('debit');

    const realCashback = parseBankSmsObservation({
      sender: 'VM-PAYTMB',
      body: 'Cashback of ₹25.00 credited to A/c XX4321. Updated Balance: ₹1,025.00',
    });
    expect(realCashback.amountPaise).toBe(2500);
    expect(realCashback.direction).toBe('credit');
    expect(realCashback.balancePaise).toBe(102500);

    const promoOnly = parseNotificationObservation({
      packageName: 'net.one97.paytm',
      title: 'Festive Reward',
      body: 'Win up to ₹200 cashback today on electricity bill!',
    });
    expect(promoOnly.amountPaise).toBeNull();
    expect(promoOnly.parseError).not.toBeNull();
  });

  test('handles empty, whitespace, zero, NBSP, 3-decimal, MAX_PAISE, overflow, 60-char merchant, and lowercase UTR edge cases', () => {
    const empty = parseNotificationObservation({ body: '' });
    expect(empty.amountPaise).toBeNull();
    expect(empty.parseError).not.toBeNull();

    const whitespace = parseBankSmsObservation({ body: '    \n\t  ' });
    expect(whitespace.amountPaise).toBeNull();
    expect(whitespace.parseError).not.toBeNull();

    expect(parseBankSmsObservation({ body: 'Paid ₹0 to Merchant' }).amountPaise).toBeNull();
    expect(parseBankSmsObservation({ body: 'Debited Rs. 0.00 from A/c XX1111' }).amountPaise).toBeNull();
    expect(parseBankSmsObservation({ body: 'Paid ₹\u00A00.01 to Test' }).amountPaise).toBe(1);
    expect(parseBankSmsObservation({ body: 'Credited ₹9,999,999,999,999.99 to A/c XX1111' }).amountPaise).toBe(MAX_PAISE);
    expect(parseBankSmsObservation({ body: 'Credited ₹10,000,000,000,000.00 to A/c XX1111' }).amountPaise).toBeNull();
    expect(parseBankSmsObservation({ body: 'Paid ₹12.345 to Precision' }).amountPaise).toBeNull();

    const longMerchant = 'Sri Venkata Subramanya Enterprises And Departmental Super Stores Limited';
    const parsedLong = parseNotificationObservation({
      packageName: 'in.org.npci.upiapp',
      body: `Paid ₹150.00 to ${longMerchant} on 20-11-2026. utr: abcd1234efgh5678`,
    });
    expect(parsedLong.amountPaise).toBe(15000);
    expect(parsedLong.merchant).toBe(longMerchant.slice(0, 60));
    expect(parsedLong.merchant?.length).toBe(60);
    expect(parsedLong.reference).toBe('ABCD1234EFGH5678');
  });
});
