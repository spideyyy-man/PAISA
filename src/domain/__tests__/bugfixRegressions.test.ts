import { parseBankSmsObservation, parseNotificationObservation } from '../connectivity/observationParsers';
import { parseReceiptText } from '../connectivity/receiptParser';
import type { LocalDate } from '../dates/localDate';
import { pdfTextToStatementTable } from '../import/pdfStatement';
import { decideMatch } from '../matching/matchScore';
import type { Paise } from '../money/paise';

describe('bug fix regressions', () => {
  test('"paid you" / "sent you" is incoming', () => {
    for (const body of ['Rahul paid you ₹500', 'Rahul sent you ₹500', 'Rahul sent ₹500 to you']) {
      expect(parseNotificationObservation({ body }).direction).toBe('credit');
      expect(parseReceiptText(body).direction).toBe('credit');
    }
    expect(parseNotificationObservation({ body: 'You paid ₹500 to Rahul' }).direction).toBe('debit');
  });

  test('same amount, account, date and direction without a reference goes to review', () => {
    const date = '2026-11-15' as LocalDate;
    const decision = decideMatch(
      { amount: 100 as Paise, direction: 'debit', localDate: date, reference: null, accountId: 'A', merchant: null },
      [{ id: 't', type: 'expense', amount: 100 as Paise, localDate: date, reference: null, accountIds: ['A'], description: 'x', hasEvidenceFromSameSource: false }],
    );
    expect(decision.kind).toBe('review');
  });

  test('an upcoming debit notice has no direction; a completed debit still does', () => {
    expect(parseBankSmsObservation({ body: 'Rs.199 will be debited from A/c XX1111 on 25-11 towards Netflix.' }).direction).toBeNull();
    expect(parseBankSmsObservation({ body: 'Rs.199 debited from A/c XX1111. Charges will be deducted later.' }).direction).toBe('debit');
  });

  test('newest-first statements get their direction from the running balance', () => {
    const t = pdfTextToStatementTable('Opening Balance 1,000.00\n03/11/2026 SALARY 500.00 1,300.00\n01/11/2026 TEA 200.00 800.00')!;
    expect(t.unresolved).toBe(0);
    expect(t.rows.map((r) => [r[0], r[2], r[3]])).toEqual([['03/11/2026', '', '500.00'], ['01/11/2026', '200.00', '']]);
  });
});
