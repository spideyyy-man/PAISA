import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useSession } from '../../../app/state/session';
import { fakeNavigation, renderUi } from '../../../../test/renderUi';
import { makeVault, when } from '../../../../test/vaultHarness';
import { DuplicateReviewScreen } from '../DuplicateReviewScreen';
import { UnmatchedReviewScreen } from '../UnmatchedReviewScreen';

const route = (name: string) => ({ key: name, name }) as never;

async function vault() {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  useSession.getState().set({ services: v, vault: { userId: 'u', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const a = await v.accounts.create({ name: 'Bank', kind: 'savings', openingBalance: 2500000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('setup');
  return { v, accountId: a.value.id };
}

it('duplicates: "Not the same" says where the row went and opens it', async () => {
  const { v, accountId } = await vault();
  await v.transactions.create({ type: 'expense', amount: 99900, accountId, categoryId: await v.category('Shopping'), description: 'Amazon order', ...when('2026-11-06T08:00:00Z') });
  await v.imports.commit({
    accountId, fileName: 'n.csv', fileText: 'Date,Narration,Debit,Credit\n06/11/2026,Amazon,999.00,', dateFormat: 'DD/MM/YYYY',
    mapping: { hasHeader: true, date: 0, description: 1, amount: { kind: 'split', debit: 2, credit: 3 }, reference: null, balance: null },
  });
  const nav = fakeNavigation();
  await renderUi(<DuplicateReviewScreen navigation={nav.nav} route={route('DuplicateReview')} />);
  await waitFor(() => screen.getByRole('button', { name: 'Not the same' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Not the same' }));
  await waitFor(() => screen.getByRole('button', { name: /^Moved to Unassigned/ }));
  await fireEvent.press(screen.getByRole('button', { name: /^Moved to Unassigned/ }));
  expect(nav.calls).toContainEqual(['navigate', 'UnmatchedReview']);
  expect((await v.review.unmatched()).map((e) => e.merchant)).toEqual(['Amazon']);
});

it('unassigned: Link is offered only once the account is known', async () => {
  const { v, accountId } = await vault();
  const row = (id: string, account: string | null) =>
    v.ctx.repos.imports.insertEvidence({
      id, source: 'sms', dedupeKey: id.padEnd(64, '0'), importBatchId: null, rowNumber: null, rawText: 'x', receivedAt: v.clock.now(), localDate: '2026-11-03' as never, amount: 1000 as never,
      direction: 'debit', reference: null, merchant: account ? 'KNOWN' : 'UNKNOWN', balance: null, accountId: account, state: 'needs_review', transactionId: null, linkMethod: null,
    }, v.clock.now());
  await row('00000000-0000-4000-8000-0000000000a1', null);
  const first = await renderUi(<UnmatchedReviewScreen navigation={fakeNavigation().nav} route={route('UnmatchedReview')} />);
  await waitFor(() => screen.getByText('UNKNOWN'));
  expect(screen.queryByRole('button', { name: 'Link' })).toBeNull();
  await first.unmount();
  await row('00000000-0000-4000-8000-0000000000a2', accountId);
  await renderUi(<UnmatchedReviewScreen navigation={fakeNavigation().nav} route={route('UnmatchedReview')} />);
  await waitFor(() => screen.getByText('KNOWN'));
  expect(screen.getAllByRole('button', { name: 'Link' })).toHaveLength(1);
});
