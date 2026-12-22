import { tableToCsv } from '../import/pdfStatement';
import { paiseToInput, type Paise } from '../money/paise';

export type CsvTransaction = {
  localDate: string; type: string; status: string; amount: Paise; signedAmount: Paise;
  categoryName: string | null; accountLabel: string; description: string;
};

/** Spreadsheets run a cell starting with = + - @ as a formula; a leading quote keeps it text. */
const text = (value: string) => {
  const line = value.replace(/[\r\n\t]+/g, ' ');
  return /^\s*[=+\-@]/.test(line) ? `'${line}` : line;
};

export function transactionsToCsv(items: readonly CsvTransaction[]): string {
  return tableToCsv({
    header: ['Date', 'Type', 'Status', 'Amount (INR)', 'Category', 'Account', 'Description'],
    rows: items.map((t) => [
      t.localDate,
      t.type,
      t.status,
      // We format the number ourselves, so a leading minus is safe. Transfers carry no sign.
      paiseToInput(t.signedAmount || t.amount),
      text(t.categoryName ?? ''),
      text(t.accountLabel),
      text(t.description),
    ]),
  });
}
