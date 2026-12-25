import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { paisaAndroid, type NativeSharePayload } from '../../../../modules/paisa-android';
import { useSession } from '../../../app/state/session';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { makeVault } from '../../../../test/vaultHarness';
import { ShareReceiptScreen } from '../ShareReceiptScreen';

const mockPreventRemove = jest.fn();
jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({}), usePreventRemove: (on: boolean) => mockPreventRemove(on) }));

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

    expect(await screen.findByText(/Check the details, then approve\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Receipt date: 15 Nov 2026. Change' })).toBeTruthy();

    // Enforce input maxLengths
    expect(screen.getByLabelText('Merchant / description').props.maxLength).toBe(60);
    expect(screen.getByLabelText('Reference / UTR (optional)').props.maxLength).toBe(64);

    // Edit date to 12 Nov 2026 via DateField
    await fireEvent.press(screen.getByRole('button', { name: 'Receipt date: 15 Nov 2026. Change' }));
    expect(await screen.findByRole('button', { name: 'Receipt date: 12 Nov 2026. Change' })).toBeTruthy();

    // Select HDFC Savings account so transaction is created immediately
    await fireEvent.press(screen.getByRole('button', { name: /^Account:/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'HDFC Savings' }));

    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));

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

    expect(await screen.findByText(/More than one amount on this receipt.*No date on this receipt, so today is filled in/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Receipt date: 20 Nov 2026. Change' })).toBeTruthy();

    // Zero / invalid amount shows danger validation banner without calling ingestObservation
    await fireEvent.changeText(screen.getByLabelText('Amount'), '0');
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    // Under the field and again beside Approve.
    expect(await screen.findAllByText('Enter a valid amount.')).toHaveLength(2);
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
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(async () => {
      const accounts = await v.ctx.repos.accounts.list();
      const tx = (await v.ingestion.listUnclassified())[0];
      expect(accounts.find((a) => a.id === tx?.entries[0]?.accountId)?.name).toBe('B');
    });
    await first.unmount();

    get.mockResolvedValue(share('Paid ₹90 to Cafe\n15 Nov 2026\nCompleted'));
    const second = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={route} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Saved — needs an account')).toBeTruthy();
    expect(await screen.findByText(/Pick the account and category in Pending\./)).toBeTruthy();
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
      await screen.findByText(/This receipt says the payment failed, so it will not change your balance\./),
    ).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: /^Account:/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'SBI Savings' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(async () => {
      const list = await v.ingestion.listUnclassified();
      expect(list).toHaveLength(1);
      expect(list[0]!.status).toBe('failed');
      expect(list[0]!.localDate).toBe('2026-11-18');
    });

    const bal = await v.accounts.listWithBalances();
    expect(bal.ok && bal.value.accounts[0]!.calculated).toBe(200000);
    expect(await screen.findByText('Kept as a failed payment. It does not change any balance.')).toBeTruthy();
    await u.unmount();
  });
  it('never defaults an unknown direction to debit; approving confirms an unknown status', async () => {
    const { v, nav } = await mountVault();
    const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '4444', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!acc.ok) throw new Error('setup');
    const ingestSpy = jest.spyOn(v.ingestion, 'ingestObservation');
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'text', mimeType: 'text/plain', text: 'Transaction details\n₹300.00\nA/c XX4444', fileUri: null, fileSizeBytes: 40, receivedAt: Date.now() });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);

    expect(await screen.findByText(/Could not tell whether money went out or came in/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Choose whether money went out or came in.')).toBeTruthy();
    expect(ingestSpy).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('radio', { name: 'Money out' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(async () => {
      const list = await v.ingestion.listUnclassified();
      expect(list).toHaveLength(1);
      expect(list[0]!.status).toBe('completed');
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
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Saved, but not classified')).toBeTruthy();
    expect(await screen.findByText(/Choose an active expense category\./)).toBeTruthy();
    expect(await v.ingestion.listUnclassified()).toHaveLength(1);
    await u.unmount();
  });

  /** Opens the screen on one shared text, with the given accounts (name, last four digits). */
  async function open(text: string, accounts: [string, string][], over: Partial<NativeSharePayload> = {}) {
    const { v, nav } = await mountVault();
    for (const [name, last4] of accounts) await v.accounts.create({ name, kind: 'savings', last4, openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    const ingest = jest.spyOn(v.ingestion, 'ingestObservation');
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'text', mimeType: 'text/plain', text, fileUri: null, fileSizeBytes: 90, receivedAt: 1, ...over });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);
    await screen.findByRole('button', { name: 'Approve' });
    const balance = async () => {
      const r = await v.accounts.listWithBalances();
      return r.ok ? r.value.accounts[0]!.calculated : null;
    };
    return { v, u, ingest, balance };
  }

  it('lets the user correct a receipt that was misread as failed', async () => {
    const { u, balance } = await open('Payment of ₹600.00 to Electricity failed\n18 Nov 2026\nA/c XX9988', [['SBI', '9988']]);
    await fireEvent.press(screen.getByRole('button', { name: 'Status: Failed' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Completed' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(async () => expect(await balance()).toBe(40000));
    await u.unmount();
  });

  it('does not post a receipt from another account to the only one here', async () => {
    const { u, v, balance } = await open('Paid ₹80 to Shop\n15 Nov 2026\nA/c XX9988\nCompleted', [['SBI', '1234']]);
    expect(screen.getByRole('button', { name: 'Account: not selected' })).toBeTruthy();
    expect(screen.getByText('Receipt shows an account ending 9988.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Saved — needs an account')).toBeTruthy();
    expect(await balance()).toBe(100000);
    expect(await v.ingestion.listUnclassified()).toHaveLength(0);
    await u.unmount();
  });

  it('keeps an explicit Unassigned, and asks for the account when only a category is chosen', async () => {
    const { u, ingest, balance } = await open('Paid ₹80 to Shop\n15 Nov 2026\nA/c XX1234\nCompleted', [['SBI', '1234']]);
    await fireEvent.press(screen.getByRole('button', { name: 'Account: SBI' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Unassigned for now' }));
    await fireEvent.press(screen.getByRole('button', { name: /^Category \(optional\):/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Food & Dining' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect((await screen.findAllByText('Choose the account too, or set the category to Later.')).length).toBeGreaterThan(0);
    expect(ingest).not.toHaveBeenCalled();

    // Changing the direction clears a category of the other kind.
    await fireEvent.press(screen.getByRole('radio', { name: 'Money in' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Money out' }));
    expect(screen.getByRole('button', { name: 'Category (optional): not selected' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Saved — needs an account')).toBeTruthy();
    expect(await balance()).toBe(100000);
    await u.unmount();
  });

  it('adds a different payment of the same amount without asking twice', async () => {
    const { v, nav } = await mountVault();
    const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '1234', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!acc.ok) throw new Error('setup');
    const food = await v.category('Food & Dining');
    await v.transactions.create({ type: 'expense', amount: 8000, accountId: acc.value.id, categoryId: food, description: 'Shop', occurredAt: Date.parse('2026-11-15T06:30:00Z'), tzOffsetMin: 330 });
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'text', mimeType: 'text/plain', text: 'Paid ₹80 to Shop\n15 Nov 2026\nA/c XX1234\nCompleted', fileUri: null, fileSizeBytes: 60, receivedAt: 1 });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);
    expect(await screen.findByText('Already recorded')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'It is a different payment' }));
    await fireEvent.press(await screen.findByRole('button', { name: /^Category \(optional\):/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Food & Dining' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Receipt saved')).toBeTruthy();
    const both = await v.transactions.search({ types: ['expense'], categoryIds: [food] }, null);
    expect(both.items).toHaveLength(2);
    await u.unmount();
  });

  it('asks again when a payment said to be different is changed to match another one', async () => {
    const { v, nav } = await mountVault();
    const acc = await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '1234', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    if (!acc.ok) throw new Error('setup');
    const food = await v.category('Food & Dining');
    for (const [amount, description] of [[8000, 'Shop'], [9000, 'Cafe']] as const) {
      await v.transactions.create({ type: 'expense', amount, accountId: acc.value.id, categoryId: food, description, occurredAt: Date.parse('2026-11-15T06:30:00Z'), tzOffsetMin: 330 });
    }
    const ingest = jest.spyOn(v.ingestion, 'ingestObservation');
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'text', mimeType: 'text/plain', text: 'Paid ₹80 to Shop\n15 Nov 2026\nA/c XX1234\nCompleted', fileUri: null, fileSizeBytes: 60, receivedAt: 1 });
    jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'It is a different payment' }));
    await fireEvent.changeText(await screen.findByLabelText('Amount'), '90');
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/Cafe/)).toBeTruthy();
    expect(screen.getByText('Already recorded')).toBeTruthy();
    expect(ingest).not.toHaveBeenCalled();
    await u.unmount();
  });

  it('shows what was shared, and says when only the first file was read', async () => {
    jest.spyOn(paisaAndroid, 'recognizeTextFromImage').mockRejectedValue(new Error('MLKit: internal'));
    const { u } = await open('', [['SBI', '1234']], { kind: 'image', mimeType: 'image/png', text: null, fileUri: 'file:///r.png', sharedCount: 5 });
    expect(screen.getByLabelText('Shared receipt picture')).toBeTruthy();
    expect(screen.getByText('Only the first of 5 files was read. Share the others one at a time.')).toBeTruthy();
    expect(screen.getByText(/Could not read this picture\. Type the details below\./)).toBeTruthy();
    expect(screen.queryByText(/MLKit/)).toBeNull();
    await u.unmount();
  });

  it('asks about a recorded payment when the user typed what the receipt did not say', async () => {
    const { v, u, ingest } = await open('Transaction details\n₹300.00\n15 Nov 2026\nA/c XX4444', [['SBI', '4444']]);
    const [acc] = await v.ctx.repos.accounts.list();
    await v.transactions.create({ type: 'expense', amount: 30000, accountId: acc!.id, categoryId: await v.category('Food & Dining'), description: 'Shop', occurredAt: Date.parse('2026-11-15T06:30:00Z'), tzOffsetMin: 330 });
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Choose whether money went out or came in.')).toBeTruthy();
    await fireEvent.press(screen.getByRole('radio', { name: 'Money out' }));
    // Correcting the form takes the old message away.
    expect(screen.queryByText('Choose whether money went out or came in.')).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: /^Category \(optional\):/ }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Food & Dining' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Already recorded')).toBeTruthy();
    expect(ingest).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'It is a different payment' }));
    expect(await screen.findByRole('button', { name: 'Category (optional): Food & Dining' })).toBeTruthy();
    await u.unmount();
  });

  it('keeps two unreadable receipts of the same amount when the user says they differ', async () => {
    const { v, u } = await open('', [['SBI', '1234']], { kind: 'image', mimeType: 'image/png', text: null, fileUri: 'file:///r.png' });
    await fireEvent.press(screen.getByRole('radio', { name: 'Money out' }));
    await fireEvent.changeText(screen.getByLabelText('Amount'), '20');
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Receipt saved')).toBeTruthy();
    await u.unmount();

    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'image', mimeType: 'image/png', text: null, fileUri: 'file:///s.png', fileSizeBytes: 90, receivedAt: 2 });
    const second = await renderUi(<ShareReceiptScreen navigation={fakeNavigation().nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);
    await fireEvent.press(await screen.findByRole('radio', { name: 'Money out' }));
    await fireEvent.changeText(screen.getByLabelText('Amount'), '20');
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'It is a different payment' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Receipt saved')).toBeTruthy();
    expect((await v.transactions.search({}, null)).items).toHaveLength(2);
    await second.unmount();
  });

  it('says a refund belongs in Pending, not under income', async () => {
    const { u } = await open('Refund of ₹300 credited to your account from Amazon\n15 Nov 2026', [['SBI', '1234']]);
    expect(screen.getByText(/This looks like a refund\./)).toBeTruthy();
    await u.unmount();
  });

  it('adds the receipt to the payment with the same reference, which gets its shop name', async () => {
    const { v, nav } = await mountVault();
    await v.accounts.create({ name: 'SBI', kind: 'savings', last4: '1234', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
    await v.ingestion.ingestObservation({ source: 'sms', sender: 'VM-SBIINB', rawText: 'Rs. 250.00 debited from A/c XX1234. UPI Ref: 611100000001', occurredAt: v.clock.now() });
    jest.spyOn(paisaAndroid, 'getPendingShare').mockResolvedValue({ kind: 'text', mimeType: 'text/plain', text: 'Paid ₹250 to Blue Tokai\n20 Nov 2026\nUPI transaction ID: 611100000001\nCompleted', fileUri: null, fileSizeBytes: 60, receivedAt: 1 });
    const clear = jest.spyOn(paisaAndroid, 'clearPendingShare').mockResolvedValue();
    const u = await renderUi(<ShareReceiptScreen navigation={nav.nav} route={{ key: 'ShareReceipt', name: 'ShareReceipt' } as never} />);
    expect(await screen.findByText(/same reference as this receipt/)).toBeTruthy();
    expect(clear).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Attach receipt' }));
    expect(await screen.findByRole('button', { name: 'Open Pending' })).toBeTruthy();
    expect(clear).toHaveBeenCalledTimes(1);
    const { items } = await v.transactions.search({}, null);
    expect(items.map((t) => [t.description, t.amount])).toEqual([['Blue Tokai', 25000]]);
    await u.unmount();
  });

  it('does not mark a receipt that is still pending as confirmed', async () => {
    const { v, u } = await open('Payment of ₹90.00 to Cafe is pending\n15 Nov 2026', [['A', '1111'], ['B', '2222']]);
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Saved — needs an account')).toBeTruthy();
    expect((await v.pending.list()).map((p) => p.confirmed)).toEqual([false]);
    await u.unmount();
  });

  it('asks before Back drops a correction, but not after Discard', async () => {
    const { u } = await open('Paid ₹80 to Shop\n15 Nov 2026\nA/c XX1234\nCompleted', [['SBI', '1234']]);
    expect(mockPreventRemove).toHaveBeenLastCalledWith(false);
    await fireEvent.changeText(screen.getByLabelText('Amount'), '90');
    expect(mockPreventRemove).toHaveBeenLastCalledWith(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Discard' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Yes, discard' }));
    await waitFor(() => expect(mockPreventRemove).toHaveBeenLastCalledWith(false));
    await u.unmount();
  });
});
