import { useNavigation, type ParamListBase } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import type { AppError } from '../../domain/errors';
import type { Result } from '../../shared/result';
import type { PaymentSource, PaymentSourceKind } from '../../application/ports/repositories';
import { Banner, BottomSheet, Button, Card, Checkbox, colors, Dialog, EmptyState, ErrorState, ListRow, Screen, ScreenHeader, SelectField, SkeletonRows, space, TextField, type } from '../../design-system';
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
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const action = useCallback(
    async (): Promise<Result<PaymentSource, AppError>> =>
      services.catalog.savePaymentSource({ id: editing?.id, name: editing?.name ?? '', kind: editing?.kind ?? 'upi_app', accountIds: editing?.accountIds ?? [], defaultAccountId: editing?.defaultId }),
    [services, editing],
  );
  const { submit, busy, success, fieldErrors, formError, failures, reset } = useSubmit(action, () => setEditing(null), 300);

  const accounts = state.status === 'ready' ? state.data.accounts : [];
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? 'Archived account';

  const open = (source: NonNullable<typeof editing>) => {
    reset();
    setEditing(source);
  };

  const remove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      const r = await services.catalog.archivePaymentSource(removing.id);
      if (!r.ok) setRemoveError(r.error.message);
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : 'Something went wrong. Nothing was removed.');
    } finally {
      setRemoveBusy(false);
      setRemoving(null);
    }
  };

  return (
    <Screen
      footer={
        <>
          <Button label="Add payment source" variant="secondary" icon="plus" disabled={state.status !== 'ready'} onPress={() => open({ name: '', kind: 'upi_app', accountIds: accounts[0] ? [accounts[0].id] : [], defaultId: null })} />
          {onboarding ? <Button label="Done" onPress={() => navigation.goBack()} /> : null}
        </>
      }
    >
      <ScreenHeader title="Payment sources" onBack={navigation.goBack} subtitle={onboarding ? 'Optional' : undefined} />
      <Text style={[type.body, { color: colors.grey }]}>
        GPay, PhonePe or a debit card are ways to pay, not accounts. Link each one to the bank account it takes money from. Paisa uses the link when a payment alert does not say which account was used. If you link more than one, Paisa asks you.
      </Text>
      {removeError ? <Banner tone="danger" text={removeError} /> : null}
      {state.status === 'loading' ? <SkeletonRows count={2} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.sources.length === 0 ? <EmptyState icon="smartphone" title="No payment sources" body="Optional. Add the UPI apps and cards you use most." /> : null}
      {state.status === 'ready'
        ? state.data.sources.map((s) => (
            <Card key={s.id}>
              <ListRow
                icon="smartphone"
                title={s.name}
                detail={s.mappings.map((m) => name(m.accountId)).join(', ') || 'No account linked. Tap to choose one.'}
                // Archived accounts have no checkbox here and cannot be saved, so their links are left out.
                onPress={() => open({ id: s.id, name: s.name, kind: s.kind, accountIds: s.mappings.map((m) => m.accountId).filter((a) => accounts.some((x) => x.id === a)), defaultId: s.mappings.find((m) => m.isDefault)?.accountId ?? null })}
              />
            </Card>
          ))
        : null}

      <BottomSheet
        visible={!!editing}
        busy={busy}
        onClose={() => setEditing(null)}
        title={editing?.id ? 'Edit payment source' : 'Add payment source'}
        footer={
          <>
            {formError ? <Banner tone="danger" text={formError} /> : null}
            <Button label="Save" onPress={submit} loading={busy} success={success} failures={failures} disabled={!editing?.accountIds.length} />
            {editing?.id ? (
              <Button
                label="Remove source"
                variant="danger"
                disabled={busy}
                onPress={() => {
                  setRemoving({ id: editing.id!, name: state.status === 'ready' ? (state.data.sources.find((s) => s.id === editing.id)?.name ?? editing.name) : editing.name });
                  setEditing(null);
                }}
              />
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
            {accounts.length === 0 ? (
              <>
                <Text style={type.caption}>Add an account first. A payment source needs one to pay from.</Text>
                <Button
                  label="Add account"
                  variant="secondary"
                  icon="plus"
                  onPress={() => {
                    setEditing(null);
                    navigation.navigate('AccountForm');
                  }}
                />
              </>
            ) : null}
            {accounts.map((a) => (
              <Checkbox
                key={a.id}
                label={a.name}
                checked={editing.accountIds.includes(a.id)}
                onChange={(on) => setEditing({ ...editing, accountIds: on ? [...editing.accountIds, a.id] : editing.accountIds.filter((x) => x !== a.id) })}
              />
            ))}
            {accounts.length > 0 && editing.accountIds.length === 0 ? <Text style={type.caption}>Choose at least one account to save.</Text> : null}
            {fieldErrors.accountIds ? <Text style={[type.caption, { color: colors.danger }]}>{fieldErrors.accountIds}</Text> : null}
            {editing.accountIds.length > 1 ? <Text style={type.caption}>With more than one account, Paisa asks you which one a payment used.</Text> : null}
          </>
        ) : null}
      </BottomSheet>
      <Dialog
        visible={!!removing}
        title={`Remove ${removing?.name ?? 'source'}?`}
        body="This removes its link to your accounts. If Paisa sees another alert from this app, it is added again. Your transactions stay."
        confirmLabel="Remove"
        destructive
        loading={removeBusy}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
      />
    </Screen>
  );
}
