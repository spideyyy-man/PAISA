import { dedupeMaterial, isRowError, parseRow, parseStatementDate, type ColumnMapping, type ParsedRow } from '../import/statement';
import { fromBase64, toBase64, utf8Decode, utf8Encode } from '../../shared/bytes';
import { sha256Hex } from '../../shared/sha256';

const signed: ColumnMapping = { hasHeader: true, date: 0, description: 1, amount: { kind: 'signed', column: 2, invert: false }, reference: 3, balance: 4 };

describe('statement dates', () => {
  it.each([
    ['05/11/2026', 'DD/MM/YYYY', '2026-11-05'],
    ['5-11-26', 'DD-MM-YY', '2026-11-05'],
    ['2026-11-05 10:22:01', 'YYYY-MM-DD', '2026-11-05'],
    ['11/05/2026', 'MM/DD/YYYY', '2026-11-05'],
    ['05 Nov 2026', 'DD MMM YYYY', '2026-11-05'],
    ['05-NOV-26', 'DD-MMM-YY', '2026-11-05'],
  ] as const)('%s as %s', (text, format, expected) => {
    expect(parseStatementDate(text, format)).toBe(expected);
  });

  it('rejects impossible dates and the wrong format instead of guessing', () => {
    expect(parseStatementDate('31/02/2026', 'DD/MM/YYYY')).toBeNull();
    expect(parseStatementDate('2026-11-05', 'DD/MM/YYYY')).toBeNull();
    expect(parseStatementDate('13/25/2026', 'MM/DD/YYYY')).toBeNull();
  });
});

describe('statement rows', () => {
  it('reads a signed amount, reference and balance', () => {
    const r = parseRow(['05/11/2026', '  UPI/Swiggy   order ', '-450.00', 'utr 1234-5678', '1,20,000.50'], 2, signed, 'DD/MM/YYYY');
    expect(r).toEqual({ rowNumber: 2, raw: expect.any(String), localDate: '2026-11-05', amount: 45000, direction: 'debit', description: 'UPI/Swiggy order', reference: 'UTR12345678', balance: 12000050 });
  });

  it('honours Dr/Cr suffixes and the invert switch', () => {
    expect(parseRow(['05/11/2026', 'x', '1,250.00 Cr', '', ''], 2, signed, 'DD/MM/YYYY')).toMatchObject({ direction: 'credit', amount: 125000 });
    const card = { ...signed, amount: { kind: 'signed' as const, column: 2, invert: true } };
    expect(parseRow(['05/11/2026', 'Amazon', '999', '', ''], 2, card, 'DD/MM/YYYY')).toMatchObject({ direction: 'debit', amount: 99900 });
  });

  it('reads split debit/credit and Dr/Cr type columns', () => {
    const split: ColumnMapping = { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null };
    expect(parseRow(['05/11/2026', 'Salary', '', '50,000'], 2, split, 'DD/MM/YYYY')).toMatchObject({ direction: 'credit', amount: 5000000 });
    expect(parseRow(['05/11/2026', 'x', '10', '20'], 2, split, 'DD/MM/YYYY')).toMatchObject({ error: 'Both withdrawal and deposit are filled.' });
    const drcr: ColumnMapping = { ...split, amount: { kind: 'dr_cr', column: 2, typeColumn: 3 } };
    expect(parseRow(['05/11/2026', 'ATM', '2000', 'DR'], 2, drcr, 'DD/MM/YYYY')).toMatchObject({ direction: 'debit', amount: 200000 });
    expect(parseRow(['05/11/2026', 'ATM', '2000', '?'], 2, drcr, 'DD/MM/YYYY')).toMatchObject({ error: 'The Dr/Cr column is not Dr or Cr.' });
  });

  it('reports bad rows instead of dropping them silently', () => {
    expect(isRowError(parseRow(['Opening balance', '', '', '', ''], 2, signed, 'DD/MM/YYYY'))).toBe(true);
    expect(parseRow(['05/11/2026', 'x', 'abc', '', ''], 2, signed, 'DD/MM/YYYY')).toMatchObject({ error: 'The amount is not a number.' });
    expect(parseRow(['05/11/2026', 'x', '1.005', '', ''], 2, signed, 'DD/MM/YYYY')).toMatchObject({ error: 'The amount is not a number.' });
  });

  it('dedupe material is stable and separates identical rows by occurrence', () => {
    const r = parseRow(['05/11/2026', 'Tea', '-20', '', ''], 2, signed, 'DD/MM/YYYY') as ParsedRow;
    expect(dedupeMaterial('a', r, 0)).toBe(dedupeMaterial('a', { ...r, rowNumber: 9, description: 'TEA ' }, 0));
    expect(dedupeMaterial('a', r, 0)).not.toBe(dedupeMaterial('a', r, 1));
  });
});

describe('byte helpers', () => {
  it('sha256 matches FIPS 180-4 vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('a'.repeat(1000))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
  });

  it('utf8 and base64 round-trip, including ₹ and emoji', () => {
    const text = 'Paisa ₹1,250 — 😀 ok';
    expect(utf8Decode(utf8Encode(text))).toBe(text);
    expect(Buffer.from(utf8Encode(text)).toString('utf8')).toBe(text);
    for (const n of [0, 1, 2, 3, 4, 255]) {
      const b = new Uint8Array(Array.from({ length: n }, (_, i) => (i * 37) % 256));
      expect(toBase64(b)).toBe(Buffer.from(b).toString('base64'));
      expect(Array.from(fromBase64(toBase64(b)))).toEqual(Array.from(b));
    }
  });
});
