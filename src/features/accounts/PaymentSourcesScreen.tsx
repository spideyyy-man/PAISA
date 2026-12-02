import { useNavigation, type ParamListBase } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import type { AppError } from '../../domain/errors';
import type { Result } from '../../shared/result';
import type { PaymentSource, PaymentSourceKind } from '../../application/ports/repositories';
import { Banner, BottomSheet, Button, Card, Checkbox, colors, EmptyState, ListRow, Screen, ScreenHeader, SelectField, SkeletonRows, space, TextField, type } from '../../design-system';
import { useServices, useSession } from '../../app/state/session';
import { unwrap, useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';

const KINDS: { value: PaymentSourceKind; label: string }[] = [
  { value: 'upi_app', label: 'UPI app' }, { value: 'debit_card', label: 'Debit card' }, { value: 'credit_card', label: 'Credit card' },
  { value: 'net_banking', label: 'Net banking' }, { value: 'wallet_app', label: 'Wallet app' }, { value: 'other', label: 'Other' },
];
const SUGGESTED = ['Google Pay', 'PhonePe', 'Paytm', 'BHIM', 'Amazon Pay'];

/** S12 / S7B / P-08. Payment apps are instruments mapped to real accounts, never accounts themselves. */
export function PaymentSourcesScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const onboarding = useSession((s) => s.status) === 'onboarding';
  const services = useServices();
  const { state, refetch } = useQuery(async () => ({ sources: await services.catalog.listPaymentSources(), accounts: (await unwrap(services.accounts.listWithBalances())).accounts }), ['paymentSources', 'accounts']);
  const [editing, setEditing] = useState<{ id?: string; name: string; kind: PaymentSourceKind; accountIds: string[]; defaultId: string | null } | null>(null);

  const action = useCallback(
    async (): Promise<Result<PaymentSource, AppError>> =>
      services.catalog.savePaymentSource({ id: editing?.id, name: editing?.name ?? '', kind: editing?.kind ?? 'upi_app', accountIds: editing?.accountIds ?? [], defaultAccountId: editing?.defaultId }),
    [services, editing],
  );
  const { submit, busy, success, fieldErrors, formError } = useSubmit(action, () => setEditing(null), 300);

  const accounts = state.status === 'ready' ? state.data.accounts : [];
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? 'Archived account';

  return (
    <Screen
      footer={
        <>
          <Button label="Add payment source" variant="secondary" icon="plus" onPress={() => setEditing({ name: '', kind: 'upi_app', accountIds: accounts[0] ? [accounts[0].id] : [], defaultId: null })} />
          {onboarding ? <Button label="Continue" arrow="forward" onPress={() => navigation.navigate('Collection')} /> : null}
        </>
      }
    >
      <ScreenHeader title="Payment sources" onBack={navigation.goBack} subtitle={onboarding ? 'Step 2 of 3 · optional' : undefined} />
      <Text style={[type.body, { color: colors.grey }]}>
        GPay, PhonePe or a debit card are ways to pay, not accounts. Map each one to the bank account it takes money from; Paisa pre-selects that account when you add an expense.
      </Text>
      {state.status === 'loading' ? <SkeletonRows count={2} /> : null}
      {state.status === 'error' ? <Banner tone="danger" text={state.message} /> : null}
      {state.status === 'ready' && state.data.sources.length === 0 ? <EmptyState icon="smartphone" title="No payment sources" body="Optional. Add the UPI apps and cards you use most." /> : null}
      {state.status === 'ready'
        ? state.data.sources.map((s) => (
            <Card key={s.id}>
              <ListRow
                icon="smartphone"
                title={s.name}
                detail={s.mappings.map((m) => `${name(m.accountId)}${m.isDefault && s.mappings.length > 1 ? ' (default)' : ''}`).join(', ')}
                onPress={() => setEditing({ id: s.id, name: s.name, kind: s.kind, accountIds: s.mappings.map((m) => m.accountId), defaultId: s.mappings.find((m) => m.isDefault)?.accountId ?? null })}
              />
            </Card>
          ))
        : null}

      <BottomSheet
        visible={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.id ? 'Edit payment source' : 'Add payment source'}
        footer={
          <>
            <Button label="Save" onPress={submit} loading={busy} success={success} disabled={!editing?.accountIds.length} />
            {editing?.id ? (
              <Button label="Remove source" variant="danger" onPress={() => void services.catalog.archivePaymentSource(editing.id!).then(() => { setEditing(null); refetch(); })} />
            ) : null}
          </>
        }
      >
        {editing ? (
          <>
            {!editing.id ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
                {SUGGESTED.map((s) => (
                  <Button key={s} label={s} variant="ghost" onPress={() => setEditing({ ...editing, name: s, kind: 'upi_app' })} style={{ flexGrow: 0 }} />
                ))}
              </View>
            ) : null}
            <TextField label="Name" value={editing.name} onChangeText={(t) => setEditing({ ...editing, name: t })} error={fieldErrors.name} />
            <SelectField label="Kind" value={editing.kind} onChange={(k) => setEditing({ ...editing, kind: k })} options={KINDS} />
            <Text style={type.captionMedium}>Pays from</Text>
            {accounts.map((a) => (
              <Checkbox
                key={a.id}
                label={a.name}
                checked={editing.accountIds.includes(a.id)}
                onChange={(on) => setEditing({ ...editing, accountIds: on ? [...editing.accountIds, a.id] : editing.accountIds.filter((x) => x !== a.id) })}
              />
            ))}
            {fieldErrors.accountIds ? <Text style={[type.caption, { color: colors.danger }]}>{fieldErrors.accountIds}</Text> : null}
            {editing.accountIds.length > 1 ? (
              <SelectField label="Default account" value={editing.defaultId ?? editing.accountIds[0]!} onChange={(d) => setEditing({ ...editing, defaultId: d })} options={editing.accountIds.map((id) => ({ value: id, label: name(id) }))} />
            ) : null}
            {formError ? <Banner tone="danger" text={formError} /> : null}
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}
