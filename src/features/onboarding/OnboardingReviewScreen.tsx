import { useState } from 'react';
import { Text } from 'react-native';
import { ACCOUNT_KIND_LABEL } from '../../domain/accounts/account';
import { Button, Card, colors, ListRow, MoneyText, Screen, ScreenHeader, SectionHeader, SkeletonRows, type } from '../../design-system';
import type { OnboardingScreen } from '../../app/navigation/routes';
import { completeOnboarding } from '../../app/sessionController';
import { useServices } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';

/** S14 + S15 / P-10. Summarises real configuration; completion is recorded only when the user confirms. */
export function OnboardingReviewScreen({ navigation }: OnboardingScreen<'Review'>) {
  const services = useServices();
  const [done, setDone] = useState(false);
  const { state } = useQuery(
    async () => {
      const [accounts, sources, health] = await Promise.all([unwrap(services.accounts.listWithBalances()), services.catalog.listPaymentSources(), services.catalog.collectionHealth()]);
      return { accounts, sources, health };
    },
    ['accounts', 'paymentSources', 'collection'],
  );

  const finish = async () => {
    setDone(true);
    await completeOnboarding();
  };

  return (
    <Screen footer={<Button label="Finish setup" arrow="forward" onPress={finish} success={done} />}>
      <ScreenHeader title="Review" onBack={navigation.goBack} subtitle="Step 2 of 2 · everything can be changed later" />
      {state.status !== 'ready' ? (
        <SkeletonRows count={3} />
      ) : (
        <>
          <SectionHeader title={`Accounts (${state.data.accounts.accounts.length})`} action="Edit" onAction={() => navigation.navigate('Accounts')} />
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
