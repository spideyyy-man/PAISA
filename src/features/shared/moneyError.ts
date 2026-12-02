import type { ParseMoneyError } from '../../domain/money/paise';

export function moneyError(e: ParseMoneyError): string {
  switch (e) {
    case 'empty':
      return 'Enter an amount.';
    case 'too_many_decimals':
      return 'Use at most 2 decimal places (paise).';
    case 'overflow':
      return 'That amount is too large.';
    case 'negative':
      return 'Enter a positive amount.';
    default:
      return 'Enter a valid amount, like 1250 or 1,250.50.';
  }
}
