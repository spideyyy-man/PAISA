import { pdfTextToStatementTable, tableToCsv } from '../import/pdfStatement';

describe('PDF statement text → import table', () => {
  test('uses the running balance for direction, joins wrapped narrations, ignores page furniture', () => {
    const text = [
      'STATE BANK OF INDIA  Statement of Account',
      'Opening Balance 10,000.00',
      '01/11/2026 01/11/2026 UPI/DR/611122223333/SWIGGY 250.00 9,750.00',
      'BANGALORE',
      '03/11/2026 03/11/2026 NEFT CR SALARY ACME LTD 50,000.00 59,750.00',
      'Page 1 of 2',
      '05/11/2026 05/11/2026 ATM WDL 2,000.00 57,750.00',
    ].join('\n');
    const t = pdfTextToStatementTable(text)!;
    expect(t.dateFormat).toBe('DD/MM/YYYY');
    expect(t.unresolved).toBe(0);
    expect(t.rows).toEqual([
      ['01/11/2026', 'UPI/DR/611122223333/SWIGGY BANGALORE', '250.00', '', '9750.00'],
      ['03/11/2026', 'NEFT CR SALARY ACME LTD', '', '50000.00', '59750.00'],
      ['05/11/2026', 'ATM WDL', '2000.00', '', '57750.00'],
    ]);
  });

  test('Dr/Cr markers decide direction; a first row with no opening balance and no marker stays unresolved', () => {
    const t = pdfTextToStatementTable(['12-Nov-2026 AMAZON PAY 1,299.00 Dr', '14-Nov-2026 REFUND AMAZON 299.00 Cr'].join('\n'))!;
    expect(t.rows.map((r) => [r[2], r[3]])).toEqual([['1299.00', ''], ['', '299.00']]);

    const u = pdfTextToStatementTable('01/11/2026 UPI PAYMENT 500.00 4,500.00')!;
    expect(u.unresolved).toBe(1);
    expect(u.rows[0]![2]).toBe('');
    expect(u.rows[0]![3]).toBe('');
  });

  test('withdrawal/deposit columns printed with 0.00 are read by position', () => {
    const t = pdfTextToStatementTable('02/11/2026 CHQ DEP 0.00 1,000.00 6,000.00')!;
    expect(t.rows[0]!.slice(2)).toEqual(['', '1000.00', '6000.00']);
  });

  test('reference numbers are never read as money, and text with no rows yields null', () => {
    const t = pdfTextToStatementTable('Opening Balance 100.00\n04/11/2026 UPI 612398765432 TEA 20.00 80.00')!;
    expect(t.rows[0]).toEqual(['04/11/2026', 'UPI 612398765432 TEA', '20.00', '', '80.00']);
    expect(pdfTextToStatementTable('Dear customer, thank you for banking with us.')).toBeNull();
  });

  test('flags DD/MM vs MM/DD ambiguity and quotes CSV cells', () => {
    const t = pdfTextToStatementTable('Opening Balance 100.00\n05/06/2026 SHOP, MAIN ROAD 10.00 90.00')!;
    expect(t.dateFormatAmbiguous).toBe(true);
    expect(tableToCsv(t).split('\n')[1]).toBe('05/06/2026,"SHOP, MAIN ROAD",10.00,,90.00');
  });
});
