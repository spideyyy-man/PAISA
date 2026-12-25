import { detectDateFormat, guessColumns, headerIndex } from '../import/statement';

describe('reading a statement without help', () => {
  it('finds the split columns, reference and balance of an SBI file', () => {
    const cols = ['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'];
    expect(guessColumns(cols, [])).toMatchObject({ date: 0, description: 2, kind: 'split', debit: 4, credit: 5, reference: 3, balance: 6 });
  });

  it('tells a Dr/Cr column by its values, not by its heading', () => {
    const cols = ['Date', 'Particulars', 'Amount', 'Dr/Cr', 'Balance'];
    expect(guessColumns(cols, [['01/11/2026', 'A', '10.00', 'DR', '1']])).toMatchObject({ kind: 'dr_cr', amount: 2, type: 3 });
    expect(guessColumns(['Date', 'Remarks', 'Amount', 'Transaction Type'], [['01/11/2026', 'A', '-10.00', 'UPI']])).toMatchObject({ kind: 'signed', amount: 2, reference: null, balance: null });
  });

  it.each([['D', 'C'], ['Withdrawal', 'Deposit']])('knows a %s/%s column as Dr/Cr', (out, into) => {
    expect(guessColumns(['Date', 'Narration', 'Amount', 'Flag'], [['01/11/2026', 'A', '10.00', out], ['02/11/2026', 'B', '20.00', into]])).toMatchObject({ kind: 'dr_cr', amount: 2, type: 3 });
  });

  it('never points at a column the file does not have', () => {
    const g = guessColumns(['A', 'B'], []);
    expect(Math.max(g.date, g.description, g.amount, g.debit, g.credit, g.type)).toBe(1);
  });

  it('skips the lines a bank prints above the table', () => {
    expect(headerIndex([['Account Name', 'ASHA'], ['Statement date', '01/11/2026'], ['Date', 'Narration', 'Debit'], ['03/11/2026', 'X', '5.00']])).toBe(2);
    expect(headerIndex([['a', 'b', 'c'], ['1', '2', '3']])).toBe(0);
  });

  it('reads the date format from the dates, ignoring cells that are not dates', () => {
    expect(detectDateFormat(['25/11/26', '03/11/26', 'Total'])).toEqual({ format: expect.stringMatching(/^DD\/MM/), ambiguous: false });
    expect(detectDateFormat(['11/25/2026'])).toEqual({ format: 'MM/DD/YYYY', ambiguous: false });
    expect(detectDateFormat(['03/11/2026'])).toEqual({ format: 'DD/MM/YYYY', ambiguous: true });
    expect(detectDateFormat(['Total', ''])).toBeNull();
  });
});
