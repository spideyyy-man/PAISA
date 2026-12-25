import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useState } from 'react';
import { Text } from 'react-native';
import { ACCOUNT_KIND_LABEL, ACCOUNT_KINDS, displayBalance, type Account, type AccountKind, type BankBalanceType } from '../../domain/accounts/account';
import { INDIAN_BANKS } from '../../domain/connectivity/bankRegistry';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { paiseToInput, parsePaise } from '../../domain/money/paise';
import { err, type Result } from '../../shared/result';
import { amountEcho, Banner, Button, Card, colors, DateField, ErrorState, Screen, ScreenHeader, SelectField, SkeletonRows, TextField, type, useMoney } from '../../design-system';
import type { AppStackParams } from '../../app/navigation/routes';
import { useServices, useSession } from '../../app/state/session';
import { unwrap } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';
import { useDiscardGuard } from '../shared/useDiscardGuard';

const KIND_ICON: Record<AccountKind, string> = { savings: 'landmark', current: 'building-2', wallet: 'wallet', cash: 'banknote', credit_card: 'credit-card' };
const PLACEHOLDER: Record<AccountKind, string> = { savings: 'SBI Savings', current: 'SBI Current', wallet: 'FamApp Wallet', cash: 'Cash', credit_card: 'HDFC Millennia' };

/** The name filled in from the bank picker, or '' when it says nothing about the name. */
function autoName(bankId: string, kind: AccountKind): string {
  const bank = kind === 'savings' || kind === 'current' ? INDIAN_BANKS.find((b) => b.id === bankId) : undefined;
  return bank ? `${bank.shortName} ${kind === 'savings' ? 'Savings' : 'Current'}` : '';
}

/** S41 / P-07: add or edit an account. Kind and opening balance are fixed after creation (FINANCIAL_RULES §2). */
export function AccountFormScreen() {
  const navigation = useNavigation();
  const { params } = useRoute<RouteProp<AppStackParams, 'AccountForm'>>();
  const services = useServices();
  const money = useMoney();
  const editId = params?.id;
  /** The account page is not reachable until setup is finished. */
  const onboarding = useSession((s) => s.status) === 'onboarding';
  const [existing, setExisting] = useState<Account | null>(null);
  const [loading, setLoading] = useState(!!editId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<AccountKind>('savings');
  const [name, setName] = useState('');
  const [institution, setInstitution] = useState('');
  const [last4, setLast4] = useState('');
  const [opening, setOpening] = useState('');
  const [balanceType, setBalanceType] = useState<BankBalanceType>('available');
  const [date, setDate] = useState<LocalDate>(services.summaries.today());
  const [bankChoice, setBankChoice] = useState<string>('custom');
  const [connInfo, setConnInfo] = useState<{ available: boolean; reason: string | null } | null>(null);

  useEffect(() => {
    void services.connectivity.availability().then(setConnInfo);
  }, [services]);

  const load = useCallback(() => {
    if (!editId) return;
    void unwrap(services.accounts.get(editId))
      .then((a) => {
        setExisting(a);
        setKind(a.kind);
        setName(a.name);
        setInstitution(a.institution ?? '');
        setLast4(a.last4 ?? '');
        setOpening(paiseToInput(displayBalance(a.kind, a.openingBalance)));
        setDate(a.openingBalanceDate);
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : 'Could not load this account.'))
      .finally(() => setLoading(false));
  }, [editId, services]);
  useEffect(load, [load]);

  const retry = () => {
    setLoadError(null);
    setLoading(true);
    load();
  };

  const action = useCallback(async (): Promise<Result<unknown, AppError>> => {
    // Cash hides both fields, so what was typed for another type must not be saved with it.
    const bank = kind === 'cash' ? { institution: null, last4: null } : { institution, last4 };
    if (existing) return services.accounts.update({ id: existing.id, name, ...bank });
    const parsed = parsePaise(opening, { allowNegative: true });
    if (!parsed.ok) return err({ code: 'validation', message: 'Check the balance.', fieldErrors: { openingBalance: moneyError(parsed.error) } });
    return services.accounts.create({ kind, name, ...bank, openingBalance: parsed.value, openingBalanceDate: date, balanceType: kind === 'cash' ? undefined : balanceType });
  }, [existing, services, name, institution, last4, opening, kind, date, balanceType]);

  /** Follows the bank and type until the user types a name of their own. */
  const renameFor = (bankId: string, nextKind: AccountKind) => {
    if (!name.trim() || name === autoName(bankChoice, kind)) setName(autoName(bankId, nextKind));
  };

  const { submit, busy, success, fieldErrors, formError, failures } = useSubmit(action, () => navigation.goBack());

  const dirty = existing
    ? name !== existing.name || institution !== (existing.institution ?? '') || last4 !== (existing.last4 ?? '')
    : !!(name || institution || last4 || opening);
  const discardDialog = useDiscardGuard(dirty && !success);

  if (loading || loadError) {
    return (
      <Screen>
        <ScreenHeader title="Edit account" onBack={navigation.goBack} />
        {loadError ? <ErrorState message={loadError} onRetry={retry} /> : <SkeletonRows count={4} />}
      </Screen>
    );
  }
  const isCard = kind === 'credit_card';

  return (
    <Screen
      footer={
        <>
          {formError ? <Banner tone="danger" text={formError} /> : null}
          <Button label={existing ? 'Save changes' : 'Add account'} onPress={submit} loading={busy} success={success} failures={failures} />
        </>
      }
    >
      <ScreenHeader title={existing ? 'Edit account' : 'Add account'} onBack={navigation.goBack} />
      {existing ? (
        <Card>
          <Text style={type.caption}>Type</Text>
          <Text style={type.bodyMedium}>{ACCOUNT_KIND_LABEL[existing.kind]}</Text>
          <Text style={[type.caption, { marginTop: 8 }]}>{isCard ? 'Opening outstanding' : 'Opening balance'} on {formatLocalDate(existing.openingBalanceDate)}</Text>
          <Text style={type.bodyMoney}>{money.format(displayBalance(existing.kind, existing.openingBalance))}</Text>
          <Text style={[type.caption, { marginTop: 8 }]}>These are fixed so your history stays consistent. To fix a wrong opening balance, {onboarding ? 'finish setup, then open the account and use “Correct opening balance”.' : 'use “Correct opening balance” on the account page; it records an auditable adjustment.'}</Text>
        </Card>
      ) : (
        <SelectField
          label="Account type"
          value={kind}
          onChange={(k) => {
            setKind(k);
            renameFor(bankChoice, k);
            // The provider field is hidden for a picked bank, so it must hold that bank again.
            if ((k === 'savings' || k === 'current') && bankChoice !== 'custom') setInstitution(INDIAN_BANKS.find((b) => b.id === bankChoice)?.name ?? '');
          }}
          options={ACCOUNT_KINDS.map((k) => ({ value: k, label: ACCOUNT_KIND_LABEL[k], icon: KIND_ICON[k] as never }))}
        />
      )}
      {!existing && (kind === 'savings' || kind === 'current') ? (
        <>
          <SelectField
            label="Select bank"
            value={bankChoice}
            onChange={(v) => {
              if (v === bankChoice) return;
              setBankChoice(v);
              renameFor(v, kind);
              setInstitution(INDIAN_BANKS.find((x) => x.id === v)?.name ?? '');
            }}
            options={[
              ...INDIAN_BANKS.map((b) => ({ value: b.id, label: b.name, icon: 'landmark' as never })),
              { value: 'custom', label: 'Other bank', icon: 'building-2' as never },
            ]}
          />
          {connInfo && !connInfo.available ? (
            <Banner
              tone="info"
              icon="info"
              text="Paisa never asks for banking passwords, PINs or OTPs."
            />
          ) : null}
        </>
      ) : null}
      <TextField label="Account name" value={name} onChangeText={setName} placeholder={PLACEHOLDER[kind]} error={fieldErrors.name} maxLength={60} />
      {kind !== 'cash' && (existing || bankChoice === 'custom' || (kind !== 'savings' && kind !== 'current')) ? (
        <TextField label="Bank or provider (optional)" value={institution} onChangeText={setInstitution} error={fieldErrors.institution} maxLength={60} />
      ) : null}
      {kind !== 'cash' ? (
        <TextField label="Last 4 digits (optional)" value={last4} onChangeText={(t) => setLast4(t.replace(/\D/g, '').slice(0, 4))} keyboardType="number-pad" error={fieldErrors.last4} helper="Matches bank SMS and statements to this account. Never enter the full number." />
      ) : null}
      {!existing ? (
        <>
          <TextField
            label={isCard ? 'Outstanding amount (₹)' : 'Balance (₹)'}
            value={opening}
            onChangeText={setOpening}
            // 'numeric' asks Android for a minus key; 'decimal-pad' does not.
            keyboardType="numeric"
            placeholder="0.00"
            error={fieldErrors.openingBalance}
            helper={
              amountEcho(opening) ??
              (isCard
                ? 'What you owed on the date below. Enter 0 if nothing. Use a minus if you had overpaid.'
                : kind === 'cash'
                  ? 'The cash you had on the date below. Enter 0 if none.'
                  : 'The balance on the date below. Enter 0 if it was empty. Use a minus if it was overdrawn.')
            }
          />
          {kind !== 'cash' ? (
            <SelectField
              label="Balance type"
              value={balanceType}
              onChange={setBalanceType}
              options={[
                { value: 'available', label: 'Available balance' },
                { value: 'ledger', label: 'Ledger / clear balance' },
              ]}
            />
          ) : null}
          <DateField label="Balance as of" value={date} onChange={setDate} maximumDate={services.summaries.today()} />
          <Text style={[type.caption, { color: colors.grey }]}>Transactions on or after this date change the balance. Earlier ones are kept as history only.</Text>
        </>
      ) : null}
      {discardDialog}
    </Screen>
  );
}
