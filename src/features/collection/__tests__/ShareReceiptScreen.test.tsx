import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { paisaAndroid, type NativeSharePayload } from '../../../../modules/paisa-android';
import { useSession } from '../../../app/state/session';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { makeVault } from '../../../../test/vaultHarness';
import { ShareReceiptScreen } from '../ShareReceiptScreen';

async function mountVault() {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  useSession.getState().set({
    services: v,
    vault: { userId: 'u1', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false },
    status: 'signedIn',
  });
  const nav = fakeNavigation();
  return { v, nav };
}

describe('ShareReceiptScreen (PARS-03 & 01-UI-SPEC)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders loading skeletons while pending share is resolving', async () => {
    const { nav } = await mountVault();
    let resolveShare!: (val: NativeSharePayload | null) => void;
    jest.spyOn(paisaAndroid, 'getPendingShare').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveShare = resolve;
        }),
    );

    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);
    expect(screen.getAllByLabelText('Loading').length).toBeGreaterThan(0);

    await act(async () => {
      resolveShare(null);
    });
    expect(await screen.findByText('No shared receipt was found.')).toBeTruthy();
    await u.unmount();
  });

  it('renders ErrorState on missing or invalid share payload without calling ingestObservation', async () => {
    const { v, nav } = await mountVault();
    const ingestSpy = jest.spyOn(v.ingestion, 'ingestObservation');
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({
      kind: 'text',
      mimeType: 'text/plain',
      text: '   ',
      fileUri: null,
      fileSizeBytes: 3,
      receivedAt: Date.now(),
    });
    const clearSpy = jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();

    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);
    expect(await screen.findByText('The shared text is empty.')).toBeTruthy();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(ingestSpy).not.toHaveBeenCalled();
    await u.unmount();
  });

  it('prefills DateField from parsed.localDate, renders info banner, and forwards edited DateField date into ingestObservation', async () => {
    const { v, nav } = await mountVault();
    const acc = await v.accounts.create({
      name: 'HDFC Savings',
      institution: 'HDFC',
      kind: 'savings',
      last4: '1234',
      openingBalance: 100000,
      openingBalanceDate: '2026-11-01',
    });
    if (!acc.ok) throw new Error('account setup failed');

    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({
      kind: 'text',
      mimeType: 'text/plain',
      text: 'Google Pay\nPaid ₹750.50 to Blue Tokai\n15 Nov 2026\nUPI transaction ID: 612398765432\nA/c XX1234\nCompleted',
      fileUri: null,
      fileSizeBytes: 120,
      receivedAt: Date.now(),
    });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    jest.spyOn(DateTimePickerAndroid, 'open').mockImplementation((params) => {
      (params as unknown as { onValueChange?: (e: unknown, d?: Date) => void }).onValueChange?.({}, new Date(2026, 10, 12));
    });

    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);

    expect(await screen.findByText(/Confirm the date and details below, then save\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Receipt date: 15 Nov 2026. Change' })).toBeTruthy();

    // Enforce input maxLengths and 6-line OCR preview truncation
    expect(screen.getByLabelText('Merchant / Payee').props.maxLength).toBe(60);
    expect(screen.getByLabelText('UTR / Reference (optional)').props.maxLength).toBe(64);
    expect(screen.getByText(/Blue Tokai/).props.numberOfLines).toBe(6);

    // Edit date to 12 Nov 2026 via DateField
    await fireEvent.press(screen.getByRole('button', { name: 'Receipt date: 15 Nov 2026. Change' }));
    expect(await screen.findByRole('button', { name: 'Receipt date: 12 Nov 2026. Change' })).toBeTruthy();

    // Select HDFC Savings account so transaction is created immediately
    await fireEvent.press(screen.getByRole('button', { name: /^Account:/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'HDFC Savings' }));

    await fireEvent.press(screen.getByRole('button', { name: 'Save receipt' }));

    await waitFor(async () => {
      const list = await v.ingestion.listUnclassified();
      expect(list).toHaveLength(1);
      expect(list[0]!.localDate).toBe('2026-11-12');
      expect(list[0]!.amount).toBe(75050);
      expect(list[0]!.status).toBe('completed');
    });
    await u.unmount();
  });

  it('defaults DateField to today when receipt lacks a date, warns on ambiguous amounts, and validates zero/empty amounts', async () => {
    const { v, nav } = await mountVault();
    const ingestSpy = jest.spyOn(v.ingestion, 'ingestObservation');
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({
      kind: 'text',
      mimeType: 'text/plain',
      text: 'PhonePe\nPaid ₹500.00 to Shop\nTotal ₹520.00\nUTR: 612398765432',
      fileUri: null,
      fileSizeBytes: 80,
      receivedAt: Date.now(),
    });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();

    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);

    expect(await screen.findByText(/Multiple amounts or uncertain text detected/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Receipt date: 20 Nov 2026. Change' })).toBeTruthy();

    // Zero / invalid amount shows danger validation banner without calling ingestObservation
    await fireEvent.changeText(screen.getByLabelText('Amount (₹)'), '0');
    await fireEvent.press(screen.getByRole('button', { name: 'Save receipt' }));
    expect(await screen.findByText('Enter a valid amount.')).toBeTruthy();
    expect(ingestSpy).not.toHaveBeenCalled();
    await u.unmount();
  });

  it('keeps the account suffix, and says so when no transaction could be created', async () => {
    const { v, nav } = await mountVault();
    for (const [name, last4] of [['A', '1111'], ['B', '2222']] as const) {
      await v.accounts.create({ name, kind: 'savings', last4, openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    }
    const share = (text: string): NativeSharePayload => ({ kind: 'text', mimeType: 'text/plain', text, fileUri: null, fileSizeBytes: 90, receivedAt: Date.now() });
    const get = jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue(share('Paid ₹80 to Shop\n15 Nov 2026\nA/c XX2222\nCompleted'));
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const route = { key: 'ShareReceipt', name: 'ShareReceipt' } as never;

    const first = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={route} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Save receipt' }));
    await waitFor(async () => {
      const accounts = await v.ctx.repos.accounts.list();
      const tx = (await v.ingestion.listUnclassified())[0];
      expect(accounts.find((a) => a.id === tx?.entries[0]?.accountId)?.name).toBe('B');
    });
    await first.unmount();

    get.mockResolvedValue(share('Paid ₹90 to Cafe\n15 Nov 2026\nCompleted'));
    const second = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={route} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Save receipt' }));
    expect(await screen.findByText('Saved — needs an account')).toBeTruthy();
    expect(await screen.findByText(/Pick an account from Transactions\./)).toBeTruthy();
    await second.unmount();
  });

  it('surfaces danger/warning banner for failed/pending receipts and preserves non-completed status without altering confirmed balance', async () => {
    const { v, nav } = await mountVault();
    const acc = await v.accounts.create({
      name: 'SBI Savings',
      institution: 'SBI',
      kind: 'savings',
      last4: '9988',
      openingBalance: 200000,
      openingBalanceDate: '2026-11-01',
    });
    if (!acc.ok) throw new Error('account setup failed');

    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({
      kind: 'text',
      mimeType: 'text/plain',
      text: 'Google Pay\nPayment of ₹600.00 to Electricity failed\n18 Nov 2026\nUTR: 699988877766\nA/c XX9988',
      fileUri: null,
      fileSizeBytes: 110,
      receivedAt: Date.now(),
    });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();

    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);

    expect(
      await screen.findByText('Receipt status appears failed. Non-completed items do not change confirmed balances.'),
    ).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: /^Account:/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'SBI Savings' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save receipt' }));

    await waitFor(async () => {
      const list = await v.ingestion.listUnclassified();
      expect(list).toHaveLength(1);
      expect(list[0]!.status).toBe('failed');
      expect(list[0]!.localDate).toBe('2026-11-18');
    });

    const bal = await v.accounts.listWithBalances();
    expect(bal.ok && bal.value.accounts[0]!.calculated).toBe(200000);
    await u.unmount();
  });
  it('never defaults an unknown direction to debit, and keeps an unknown status unconfirmed', async () => {
    const { v, nav } = await mountVault();
    const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '4444', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!acc.ok) throw new Error('setup');
    const ingestSpy = jest.spyOn(v.ingestion, 'ingestObservation');
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'text', mimeType: 'text/plain', text: 'Transaction details\n₹300.00\nA/c XX4444', fileUri: null, fileSizeBytes: 40, receivedAt: Date.now() });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);

    expect(await screen.findByText(/Could not tell whether money went out or came in/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Save receipt' }));
    expect(await screen.findByText('Choose whether money went out or came in.')).toBeTruthy();
    expect(ingestSpy).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: /^Direction:/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Money out (Debit)' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save receipt' }));
    await waitFor(async () => {
      const list = await v.ingestion.listUnclassified();
      expect(list).toHaveLength(1);
      expect(list[0]!.status).toBe('unknown');
    });
    expect(await screen.findByText(/Saved to SBI\./)).toBeTruthy();
    await u.unmount();
  });

  it('reports a failed classification instead of claiming success', async () => {
    const { v, nav } = await mountVault();
    const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '5555', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!acc.ok) throw new Error('setup');
    jest.spyOn(v.ingestion, 'classifyTransaction').mockResolvedValue({ ok: false, error: { code: 'invariant', rule: 'category.kind', message: 'Choose an active expense category.' } } as never);
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'text', mimeType: 'text/plain', text: 'Paid ₹120.00 to Bakery\n15 Nov 2026\nA/c XX5555\nCompleted', fileUri: null, fileSizeBytes: 60, receivedAt: Date.now() });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);

    await fireEvent.press(await screen.findByRole('button', { name: /^Category \(optional\):/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Food & Dining' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Save & classify' }));
    expect(await screen.findByText('Saved, but not classified')).toBeTruthy();
    expect(await screen.findByText(/Choose an active expense category\./)).toBeTruthy();
    expect(await v.ingestion.listUnclassified()).toHaveLength(1);
    await u.unmount();
  });
});
