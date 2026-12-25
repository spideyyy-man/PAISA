import { fireEvent, render, screen } from '@testing-library/react-native';
import { act } from 'react';
import { StyleSheet } from 'react-native';
import type { Paise } from '../../domain/money/paise';
import type { TxStatus } from '../../domain/transactions/transaction';
import { usePreferences } from '../../app/state/preferences';
import { renderUi } from '../../../test/renderUi';
import { BarChart, DonutChart, LineChart, SERIES, shareLabel } from '../components/charts';
import { DateField } from '../components/DateField';
import { AmountInput, SearchField, TextField } from '../components/inputs';
import { amountEcho, MoneyText } from '../components/money';
import { AccountCard, TransactionRow } from '../components/rows';
import { colors, type } from '../tokens';

let mockMotionOff = true;
jest.mock('../motion', () => ({ ...jest.requireActual('../motion'), useMotionOff: () => mockMotionOff }));

const p = (n: number) => n as Paise;
const styleOf = (text: string | RegExp) => StyleSheet.flatten(screen.getByText(text).props.style);
const hide = (privacyMode: boolean) => act(async () => usePreferences.getState().set({ privacyMode }));

beforeEach(() => {
  usePreferences.getState().reset();
  mockMotionOff = true;
});

describe('MoneyText', () => {
  it('keeps the tone colour over a type token', async () => {
    await renderUi(<MoneyText value={p(45000)} tone="income" style={type.money} />);
    expect(styleOf('₹450.00')).toMatchObject({ color: colors.lime, fontSize: type.money.fontSize });
  });

  it('never brings back an old amount when amounts are shown again', async () => {
    mockMotionOff = false;
    // render, not renderUi: its provider is not in the rerendered tree, so the component would remount.
    const { rerender } = await render(<MoneyText value={p(45000)} />);
    await hide(true);
    await rerender(<MoneyText value={p(60000)} />);
    await hide(false);
    expect(screen.getByText('₹600.00')).toBeTruthy();
  });

  it('keeps its prefix while hidden', async () => {
    await renderUi(<MoneyText value={p(50000)} prefix="Pending, not included: " />);
    await hide(true);
    expect(screen.getByText('Pending, not included: ₹ ••••')).toBeTruthy();
    expect(screen.getByLabelText('Pending, not included: amount hidden')).toBeTruthy();
  });
});

describe('inputs', () => {
  it('echoes how an amount was read only when a slip is likely', () => {
    expect(amountEcho('1234567')).toBe('₹12,34,567');
    expect(amountEcho('12,50')).toBe('₹1,250');
    expect(amountEcho('-12,50')).toBe('−₹1,250');
    expect(amountEcho('-12,50', { allowNegative: false })).toBeNull();
    expect(amountEcho('450')).toBeNull();
    expect(amountEcho('')).toBeNull();
    expect(amountEcho('1..5')).toBeNull();
  });

  it('shows the echo under the amount, and the error instead when there is one', async () => {
    const { rerender } = await renderUi(<AmountInput value="100000" onChangeText={() => undefined} />);
    expect(screen.getByText('₹1,00,000')).toBeTruthy();
    await rerender(<AmountInput value="100000" onChangeText={() => undefined} error="Too much." />);
    expect(screen.queryByText('₹1,00,000')).toBeNull();
    expect(screen.getByText('Too much.').props.accessibilityLiveRegion).toBe('polite');
  });

  it('fills the box, takes a spoken name, and has a full-size clear button', async () => {
    await renderUi(
      <>
        <TextField label="Amount paid" spokenLabel="Amount paid to Swiggy" value="" onChangeText={() => undefined} />
        <SearchField value="a" onChangeText={() => undefined} />
        <DateField label="Date" value={'2026-11-15' as never} onChange={() => undefined} error="This date is in the future." />
      </>,
    );
    expect(StyleSheet.flatten(screen.getByLabelText('Amount paid to Swiggy').props.style).alignSelf).toBe('stretch');
    expect(StyleSheet.flatten(screen.getByRole('button', { name: 'Clear search' }).props.style)).toMatchObject({ width: 48, height: 48 });
    expect(screen.getByText('This date is in the future.')).toBeTruthy();
  });
});

describe('TransactionRow', () => {
  const row = (status: TxStatus, extra: object = {}) => (
    <TransactionRow
      item={{ id: 't1', type: 'income', status, amount: p(45000), signedAmount: p(45000), description: 'Salary', categoryName: 'Pay', categoryIcon: 'wallet', accountLabel: 'SBI', occurredAt: Date.parse('2026-11-15T06:30:00Z'), tzOffsetMin: 330, needsReview: false, ...extra }}
      onPress={() => undefined}
    />
  );

  it('uses the income colour only for money that counted', async () => {
    const { rerender } = await renderUi(row('completed'));
    expect(styleOf('+₹450.00').color).toBe(colors.lime);
    await rerender(row('pending'));
    expect(styleOf('+₹450.00').color).toBe(colors.grey);
    expect(styleOf('+₹450.00').textDecorationLine).toBeUndefined();
    await rerender(row('failed'));
    expect(styleOf('+₹450.00')).toMatchObject({ color: colors.grey, textDecorationLine: 'line-through' });
  });

  it.each(['transfer', 'cash_withdrawal', 'cash_deposit', 'adjustment'])('keeps a completed %s coming into one account grey', async (kind) => {
    await renderUi(row('completed', { type: kind }));
    expect(styleOf('+₹450.00').color).toBe(colors.grey);
  });

  it('strikes a deleted payment and has nothing left to review', async () => {
    const { item, onPress } = row('completed', { needsReview: true }).props;
    const { rerender } = await renderUi(<TransactionRow item={item} onPress={onPress} deleted />);
    expect(styleOf('+₹450.00')).toMatchObject({ color: colors.grey, textDecorationLine: 'line-through' });
    expect(screen.getByRole('button', { name: /^Income, Deleted: Salary/ })).toBeTruthy();
    expect(screen.queryByText('Needs review')).toBeNull();
    await rerender(<TransactionRow item={{ ...item, type: 'transfer', signedAmount: p(0) }} onPress={onPress} deleted />);
    expect(styleOf('₹450.00').textDecorationLine).toBe('line-through');
  });

  it('shows Needs review beside Pending', async () => {
    await renderUi(row('pending', { needsReview: true }));
    expect(screen.getByText('Pending')).toBeTruthy();
    expect(screen.getByText('Needs review')).toBeTruthy();
  });

  it('puts the time or day first and says when a row needs review', async () => {
    const { rerender } = await renderUi(row('completed', { needsReview: true }));
    expect(screen.getByText('12:00 · Pay · SBI')).toBeTruthy();
    expect(screen.getByText('Needs review')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Income, needs review: Salary/ })).toBeTruthy();
    const { item, onPress } = row('completed').props;
    await rerender(<TransactionRow item={item} onPress={onPress} showDate />);
    expect(screen.getByText('15 Nov 2026 · Pay · SBI')).toBeTruthy();
    await rerender(<TransactionRow item={item} onPress={onPress} dateLabel="Today" />);
    expect(screen.getByRole('button', { name: /Today · Pay · SBI, 12:00/ })).toBeTruthy();
  });
});

describe('AccountCard', () => {
  const card = { name: 'Card', institution: 'HDFC Bank', last4: '1234', pending: p(0), reconciliation: { label: 'Not checked', tone: 'none' as const }, onPress: () => undefined };

  it('leads with the last 4 digits, says Archived, and calls an overpaid card credit', async () => {
    await renderUi(<AccountCard {...card} kind="credit_card" balance={p(-50000)} archived />);
    expect(screen.getByText(/^Archived · ••1234 · HDFC Bank · /)).toBeTruthy();
    expect(screen.getByText('₹500.00')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Archived.*Card credit 500 rupees/ })).toBeTruthy();
  });
});

describe('charts', () => {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const months = Array.from({ length: 12 }, (_, i) => ({ key: `m${i}`, label: `M${i + 1}`, income: p(i * 1000), expenses: p(100), value: p(i * 1000 - 5000) }));

  it('keeps every series colour at 3:1 on a card', () => {
    for (const c of SERIES) expect((lum(c) + 0.05) / (lum(colors.card) + 0.05)).toBeGreaterThanOrEqual(3);
  });

  it('never rounds a real share down to 0%', () => {
    expect(shareLabel(p(1), p(1000))).toBe('<1%');
    expect(shareLabel(p(0), p(1000))).toBe('0%');
    expect(shareLabel(p(340), p(1000))).toBe('34%');
  });

  it('shows amount and share in the legend, masks both, and makes a static slice plain text', async () => {
    const onSelect = jest.fn();
    await renderUi(<DonutChart centerLabel="Spent" total={p(100000)} onSelect={onSelect} slices={[{ id: 'food', label: 'Food', value: p(80000) }, { id: 'other', label: 'Other', value: p(20000), static: true }]} />);
    expect(screen.getByText('₹800 · 80%')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /^Food/ }));
    expect(onSelect).toHaveBeenCalledWith('food');
    expect(screen.queryByRole('button', { name: /^Other/ })).toBeNull();
    await hide(true);
    expect(screen.queryByText(/%|₹800/)).toBeNull();
  });

  it('keeps all 12 months reachable, names the newest and masks the scale', async () => {
    const onSelect = jest.fn();
    await renderUi(
      <>
        <BarChart points={months} onSelect={onSelect} />
        <LineChart points={months} onSelect={onSelect} />
      </>,
    );
    expect(screen.getAllByRole('button')).toHaveLength(24);
    expect(screen.getAllByText('M12')).toHaveLength(2);
    expect(screen.getByText('Highest ₹110')).toBeTruthy();
    expect(screen.getByText('Highest +₹60 · Lowest −₹50')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /^M1: income/ }));
    expect(onSelect).toHaveBeenCalledWith('m0');
    await hide(true);
    expect(screen.queryByText(/₹\d/)).toBeNull();
  });
});
