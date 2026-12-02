import * as fc from 'fast-check';
import { basisPoints, formatPaise, parsePaise, paiseToInput, speakPaise, sumPaise, type Paise } from '../money/paise';

const p = (n: number) => n as Paise;

describe('parsePaise', () => {
  it.each([
    ['125', 12500],
    ['125.5', 12550],
    ['125.50', 12550],
    ['1,25,000.50', 12500050],
    ['1,250,000', 125000000],
    ['₹ 1,250', 125000],
    ['Rs.99', 9900],
    ['INR 10', 1000],
    ['0.05', 5],
    ['.5', 50],
    ['007', 700],
  ])('parses %s', (input, expected) => {
    expect(parsePaise(input)).toEqual({ ok: true, value: expected });
  });

  it.each([
    ['', 'empty'],
    ['abc', 'invalid'],
    ['1e3', 'invalid'],
    ['1.005', 'too_many_decimals'],
    ['12..5', 'invalid'],
    [',100', 'invalid'],
    ['100,', 'invalid'],
    ['-', 'invalid'],
    ['-40', 'negative'],
    ['99999999999999', 'overflow'],
  ])('rejects %s as %s', (input, code) => {
    expect(parsePaise(input)).toEqual({ ok: false, error: code });
  });

  it('accepts negatives when allowed, including (40.00) and ₹-5', () => {
    expect(parsePaise('-40', { allowNegative: true })).toEqual({ ok: true, value: -4000 });
    expect(parsePaise('(40.00)', { allowNegative: true })).toEqual({ ok: true, value: -4000 });
    expect(parsePaise('₹-5', { allowNegative: true })).toEqual({ ok: true, value: -500 });
  });

  it('round-trips every safe value through the input format', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99_999_999_999 }), (n) => {
        expect(parsePaise(paiseToInput(p(n)))).toEqual({ ok: true, value: n });
      }),
    );
  });
});

describe('formatPaise', () => {
  it('uses Indian grouping with exact paise', () => {
    expect(formatPaise(p(12500050))).toBe('₹1,25,000.50');
    expect(formatPaise(p(123456789012))).toBe('₹1,23,45,67,890.12');
    expect(formatPaise(p(5))).toBe('₹0.05');
    expect(formatPaise(p(-45000))).toBe('−₹450.00');
    expect(formatPaise(p(45000), { sign: 'always' })).toBe('+₹450.00');
    expect(formatPaise(p(125000), { compactZeroPaise: true })).toBe('₹1,250');
    expect(formatPaise(p(0), { sign: 'always' })).toBe('₹0.00');
  });

  it('speaks amounts for screen readers', () => {
    expect(speakPaise(p(-125050))).toBe('minus 1,250 rupees 50 paise');
    expect(speakPaise(p(100))).toBe('1 rupees');
  });
});

describe('arithmetic', () => {
  it('sums exactly and refuses to leave the safe range', () => {
    expect(sumPaise([p(10), p(20), p(-5)])).toBe(25);
    expect(() => sumPaise([p(Number.MAX_SAFE_INTEGER), p(1)])).toThrow();
  });

  it('basis points are integers and bounded', () => {
    expect(basisPoints(p(1), p(3))).toBe(3333);
    expect(basisPoints(p(5), p(0))).toBe(0);
    expect(basisPoints(p(10), p(5))).toBe(10000);
  });
});
