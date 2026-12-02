import { fireEvent, screen } from '@testing-library/react-native';
import { act } from 'react';
import type { Paise } from '../../domain/money/paise';
import { usePreferences } from '../../app/state/preferences';
import { renderUi } from '../../../test/renderUi';
import { Button } from '../components/Button';
import { EmptyState, StatusBadge } from '../components/feedback';
import { TextField } from '../components/inputs';
import { MoneyText } from '../components/money';
import { TransactionRow } from '../components/rows';
import { Toggle } from '../components/selection';

const p = (n: number) => n as Paise;

describe('MoneyText', () => {
  it('formats exactly, speaks the amount and honours privacy mode', async () => {
    await renderUi(<MoneyText value={p(-12500050)} />);
    expect(screen.getByText('−₹1,25,000.50')).toBeTruthy();
    expect(screen.getByLabelText('minus 1,25,000 rupees 50 paise')).toBeTruthy();
    await act(async () => usePreferences.getState().set({ privacyMode: true }));
    expect(screen.getByText('₹ ••••')).toBeTruthy();
    expect(screen.getByLabelText('Amount hidden')).toBeTruthy();
  });

  it('shows the final value at once when motion is reduced (no temporary zero)', async () => {
    await renderUi(<MoneyText value={p(45000)} countUp />);
    expect(screen.getByText('₹450.00')).toBeTruthy();
  });
});

describe('Button', () => {
  it('fires once per press and not while loading or disabled', async () => {
    const onPress = jest.fn();
    const { rerender } = await renderUi(<Button label="Save" onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(onPress).toHaveBeenCalledTimes(1);
    await rerender(<Button label="Save" onPress={onPress} loading />);
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await rerender(<Button label="Save" onPress={onPress} disabled />);
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('TextField', () => {
  it('shows its error text and exposes the label', async () => {
    await renderUi(<TextField label="Phone number" value="" onChangeText={() => undefined} error="Enter a 10-digit mobile number." />);
    expect(screen.getByLabelText('Phone number')).toBeTruthy();
    expect(screen.getByText('Enter a 10-digit mobile number.')).toBeTruthy();
  });

  it('toggles password visibility', async () => {
    await renderUi(<TextField label="Password" value="secret" onChangeText={() => undefined} secure />);
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password').props.secureTextEntry).toBe(false);
  });
});

describe('Toggle', () => {
  it('is a switch with checked state', async () => {
    const onChange = jest.fn();
    await renderUi(<Toggle label="Hide amounts" value={false} onChange={onChange} />);
    await fireEvent.press(screen.getByRole('switch', { name: 'Hide amounts' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe('TransactionRow', () => {
  const base = { id: 't1', status: 'completed' as const, categoryName: null, categoryIcon: 'arrow-left-right', occurredAt: Date.parse('2026-11-15T06:30:00Z'), tzOffsetMin: 330, needsReview: false };

  it('shows transfers without a sign, as movement', async () => {
    await renderUi(<TransactionRow item={{ ...base, type: 'transfer', amount: p(100000), signedAmount: p(0), description: 'Transfer to Cash', accountLabel: 'SBI → Cash' }} onPress={() => undefined} />);
    expect(screen.getByText('₹1,000.00')).toBeTruthy();
    expect(screen.getByText(/SBI → Cash · 12:00/)).toBeTruthy();
  });

  it('labels status for screen readers and opens details on press', async () => {
    const onPress = jest.fn();
    await renderUi(<TransactionRow item={{ ...base, type: 'expense', status: 'pending', amount: p(99900), signedAmount: p(-99900), description: 'Amazon', categoryName: 'Shopping', categoryIcon: 'shopping-bag', accountLabel: 'SBI' }} onPress={onPress} />);
    await fireEvent.press(screen.getByRole('button', { name: /Expense, Pending: Amazon/ }));
    expect(onPress).toHaveBeenCalledWith('t1');
    expect(screen.getByText('Pending')).toBeTruthy();
  });
});

describe('feedback', () => {
  it('renders nothing for completed status and an action for empty states', async () => {
    const onAction = jest.fn();
    await renderUi(
      <>
        <StatusBadge status="completed" />
        <EmptyState icon="wallet" title="No accounts" body="Add one." action="Add account" onAction={onAction} />
      </>,
    );
    expect(screen.queryByText('Completed')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Add account' }));
    expect(onAction).toHaveBeenCalled();
  });
});
