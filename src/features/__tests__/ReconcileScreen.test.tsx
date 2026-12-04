import { screen } from '@testing-library/react-native';
import { useSession } from '../../app/state/session';
import type { LocalDate } from '../../domain/dates/localDate';
import { fakeNavigation, renderUi } from '../../../test/renderUi';
import { makeVault } from '../../../test/vaultHarness';
import { ReconcileScreen } from '../accounts/ReconcileScreen';

it('shows balance provenance, review counts and a way to add a missing transaction', async () => {
  const v = await makeVault();
  v.clock.set(Date.parse('2026-11-20T06:30:00Z'));
  useSession.getState().set({ services: v, vault: { userId: 'u1', displayName: 'Asha', phone: '+919876543210' as never, db: v.db, rememberMe: false }, status: 'signedIn' });
  const a = await v.accounts.create({ name: 'A', kind: 'savings', last4: '1111', openingBalance: 100000, openingBalanceDate: '2026-11-01' });
  if (!a.ok) throw new Error('setup');
  await v.reconciliation.reconcile({ accountId: a.value.id, statementDate: '2026-11-18', statementBalance: 100000 });
  await v.ingestion.ingestObservation({ source: 'share_intent', rawText: 'Paid Rs 50 from A/c XX1111', localDate: '2026-11-19' as LocalDate });

  const u = await renderUi(<ReconcileScreen navigation={fakeNavigation().nav} route={{ key: 'Reconcile', name: 'Reconcile', params: { accountId: a.value.id } } as never} />);
  expect(await screen.findByText(/entered by you, not verified · as of 20 Nov 2026/)).toBeTruthy();
  expect(screen.getByText(/Last reconciled 18 Nov 2026/)).toBeTruthy();
  expect(screen.getByText('1 unclassified on this account')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add a missing transaction' })).toBeTruthy();
  await u.unmount();
});
