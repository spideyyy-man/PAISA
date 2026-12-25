import { Text } from 'react-native';
import { ACCOUNT_KIND_LABEL } from '../../domain/accounts/account';
import { ok } from '../../shared/result';
import { Banner, Button, Card, colors, ErrorState, ListRow, MoneyText, Screen, ScreenHeader, SectionHeader, SkeletonRows, type } from '../../design-system';
import type { OnboardingScreen } from '../../app/navigation/routes';
import { completeOnboarding } from '../../app/sessionController';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';

const finishSetup = async () => {
  await completeOnboarding();
  return ok(undefined);
};

/** S14 + S15 / P-10. Summarises real configuration; completion is recorded only when the user confirms. */
export function OnboardingReviewScreen({ navigation }: OnboardingScreen<'Review'>) {
  const services = useServices();
  const finish = useSubmit<void>(finishSetup, undefined, 0);
  const { state, refetch } = useQuery(
    async () => {
      const [accounts, sources, health] = await Promise.all([unwrap(services.accounts.listWithBalances()), services.catalog.listPaymentSources(), services.catalog.collectionHealth()]);
      return { accounts, sources, health };
    },
    ['accounts', 'paymentSources', 'collection'],
  );

  return (
    <Screen
      footer={
        <>
          {finish.formError ? <Banner tone="danger" text={finish.formError} /> : null}
          <Button label="Finish setup" arrow="forward" onPress={finish.submit} loading={finish.busy} failures={finish.failures} />
        </>
      }
    >
      <ScreenHeader title="Review" onBack={navigation.goBack} subtitle="Step 2 of 2 · everything can be changed later" />
      {state.status === 'error' ? (
        <ErrorState message={state.message} onRetry={refetch} />
      ) : state.status !== 'ready' ? (
        <SkeletonRows count={3} />
      ) : (
        <>
          <SectionHeader title={`Accounts (${state.data.accounts.accounts.length})`} action="Edit" onAction={() => navigation.popTo('Accounts')} />
          {state.data.accounts.accounts.length === 0 ? <Text style={type.caption}>None yet. You can add them later from Home.</Text> : null}
          {state.data.accounts.accounts.map((a) => (
            <ListRow key={a.id} icon="wallet" title={a.name} detail={ACCOUNT_KIND_LABEL[a.kind]} right={<MoneyText value={a.displayBalance} />} />
          ))}
          <SectionHeader title="Payment apps" action="Manage" onAction={() => navigation.navigate('PaymentSources')} />
          {state.data.sources.length === 0 ? (
            <Text style={type.caption}>No payment app setup needed now. Paisa learns or asks when needed, and you can manage them anytime in Settings.</Text>
          ) : null}
          {state.data.sources.map((s) => (
            <ListRow key={s.id} icon="smartphone" title={s.name} detail={`${s.mappings.length} account${s.mappings.length === 1 ? '' : 's'}`} />
          ))}
          <SectionHeader title="Collection" action="Edit" onAction={() => navigation.navigate('Collection')} />
          <Card>
            <Text style={type.body}>
              Manual entry: {state.data.health.find((h) => h.source === 'manual')?.enabled ? 'on' : 'off'}. Statement import: {state.data.health.find((h) => h.source === 'csv_import')?.enabled ? 'on' : 'off'}.
            </Text>
            <Text style={[type.caption, { color: colors.grey, marginTop: 4 }]}>Bank SMS: {state.data.health.find((h) => h.source === 'sms')?.enabled ? 'on' : 'off'}. Payment alerts: {state.data.health.find((h) => h.source === 'notification')?.enabled ? 'on' : 'off'}.</Text>
          </Card>
          {state.data.health.some((h) => (h.source === 'sms' || h.source === 'notification') && h.enabled) ? null : (
            <Button label="Record payments automatically" variant="secondary" onPress={() => navigation.navigate('Collection')} />
          )}
        </>
      )}
    </Screen>
  );
}
