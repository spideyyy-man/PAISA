import { Text } from 'react-native';
import { displayBalance } from '../../domain/accounts/account';
import { AccountCard, Button, colors, EmptyState, ErrorState, Screen, ScreenHeader, SkeletonRows, type, useMoney } from '../../design-system';
import type { OnboardingScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { reconciliationLabel } from '../accounts/reconciliationLabel';

/** S11 / P-07 (onboarding context). */
export function OnboardingAccountsScreen({ navigation }: OnboardingScreen<'Accounts'>) {
  const services = useServices();
  const money = useMoney();
  const { state, refetch } = useQuery(() => unwrap(services.accounts.listWithBalances()), ['accounts']);
  const count = state.status === 'ready' ? state.data.accounts.length : 0;
  const none = state.status === 'ready' && count === 0;
  return (
    <Screen
      footer={
        <>
          <Button label="Add an account" variant={none ? 'primary' : 'secondary'} icon="plus" onPress={() => navigation.navigate('AccountForm')} />
          {none ? (
            <Button label="Skip for now" variant="ghost" onPress={() => navigation.navigate('Review')} />
          ) : (
            <Button label="Continue" arrow="forward" disabled={count === 0} onPress={() => navigation.navigate('Review')} />
          )}
        </>
      }
    >
      <ScreenHeader title="Your accounts" onBack={navigation.goBack} subtitle="Step 1 of 2" />
      <Text style={[type.body, { color: colors.grey }]}>Add each real account you want to track. A Cash account is handy too. You can also skip this and add them later.</Text>
      {state.status === 'loading' ? <SkeletonRows count={2} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {none ? (
        <EmptyState icon="wallet" title="No accounts yet" body="Add your main bank account first. You will enter its current balance as the starting point." />
      ) : null}
      {state.status === 'ready'
        ? state.data.accounts.map((a) => (
            <AccountCard key={a.id} name={a.name} kind={a.kind} institution={a.institution} last4={a.last4} balance={a.displayBalance} pending={displayBalance(a.kind, a.pending)} reconciliation={reconciliationLabel(a.reconciliation, money.format)} onPress={() => navigation.navigate('AccountForm', { id: a.id })} />
          ))
        : null}
    </Screen>
  );
}
