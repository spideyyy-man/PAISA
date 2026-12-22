import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useState } from 'react';
import { Text } from 'react-native';
import { ACCOUNT_KIND_LABEL, ACCOUNT_KINDS, displayBalance, type Account, type AccountKind, type BankBalanceType } from '../../domain/accounts/account';
import { INDIAN_BANKS } from '../../domain/connectivity/bankRegistry';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import type { AppError } from '../../domain/errors';
import { paiseToInput, parsePaise } from '../../domain/money/paise';
import { err, type Result } from '../../shared/result';
import { Banner, Button, Card, colors, DateField, Screen, ScreenHeader, SelectField, SkeletonRows, TextField, type, useMoney } from '../../design-system';
import type { AppStackParams } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';
import { useDiscardGuard } from '../shared/useDiscardGuard';

const KIND_ICON: Record<AccountKind, string> = { savings: 'landmark', current: 'building-2', wallet: 'wallet', cash: 'banknote', credit_card: 'credit-card' };

/** S41 / P-07: add or edit an account. Kind and opening balance are fixed after creation (FINANCIAL_RULES §2). */
export function AccountFormScreen() {
  const navigation = useNavigation();
  const { params } = useRoute<RouteProp<AppStackParams, 'AccountForm'>>();
  const services = useServices();
  const money = useMoney();
  const editId = params?.id;
  const [existing, setExisting] = useState<Account | null>(null);
  const [loading, setLoading] = useState(!!editId);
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

  useEffect(() => {
    if (!editId) return;
    void services.accounts.get(editId).then((r) => {
      if (r.ok) {
        setExisting(r.value);
        setKind(r.value.kind);
        setName(r.value.name);
        setInstitution(r.value.institution ?? '');
        setLast4(r.value.last4 ?? '');
        setOpening(paiseToInput(displayBalance(r.value.kind, r.value.openingBalance)));
        setDate(r.value.openingBalanceDate);
      }
      setLoading(false);
    });
  }, [editId, services]);

  const action = useCallback(async (): Promise<Result<unknown, AppError>> => {
    if (existing) return services.accounts.update({ id: existing.id, name, institution, last4 });
    const parsed = parsePaise(opening || '0', { allowNegative: kind !== 'credit_card' });
    if (!parsed.ok) return err({ code: 'validation', message: 'Check the balance.', fieldErrors: { openingBalance: moneyError(parsed.error) } });
    return services.accounts.create({ kind, name, institution, last4, openingBalance: parsed.value, openingBalanceDate: date, balanceType: kind === 'cash' ? undefined : balanceType });
  }, [existing, services, name, institution, last4, opening, kind, date, balanceType]);

  const inferredName = !name.trim() && kind !== 'cash'
    ? bankChoice === 'custom' || kind === 'wallet'
      ? (kind === 'wallet' ? 'Wallet' : 'Bank account').trim()
      : (() => {
          const b = INDIAN_BANKS.find((x) => x.id === bankChoice);
          return b ? `${b.shortName} ${kind === 'savings' ? 'Savings' : kind === 'current' ? 'Current' : ''}`.trim() : '';
        })()
    : '';

  const { submit, busy, success, fieldErrors, formError } = useSubmit(action, () => navigation.goBack());

  const dirty = existing
    ? name !== existing.name || institution !== (existing.institution ?? '') || last4 !== (existing.last4 ?? '')
    : !!(name || institution || last4 || opening);
  const discardDialog = useDiscardGuard(dirty && !success);

  if (loading) return <Screen><SkeletonRows count={4} /></Screen>;
  const isCard = kind === 'credit_card';

  return (
    <Screen footer={<Button label={existing ? 'Save changes' : 'Add account'} onPress={submit} loading={busy} success={success} />}>
      <ScreenHeader title={existing ? 'Edit account' : 'Add account'} onBack={navigation.goBack} />
      {existing ? (
        <Card>
          <Text style={type.caption}>Type</Text>
          <Text style={type.bodyMedium}>{ACCOUNT_KIND_LABEL[existing.kind]}</Text>
          <Text style={[type.caption, { marginTop: 8 }]}>{isCard ? 'Opening outstanding' : 'Opening balance'} on {formatLocalDate(existing.openingBalanceDate)}</Text>
          <Text style={type.bodyMoney}>{money.format(displayBalance(existing.kind, existing.openingBalance))}</Text>
          <Text style={[type.caption, { marginTop: 8 }]}>These are fixed so your history stays consistent. To fix a wrong opening balance, use “Correct opening balance” on the account page; it records an auditable adjustment.</Text>
        </Card>
      ) : (
        <SelectField
          label="Account type"
          value={kind}
          onChange={setKind}
          options={ACCOUNT_KINDS.map((k) => ({ value: k, label: ACCOUNT_KIND_LABEL[k], icon: KIND_ICON[k] as never }))}
        />
      )}
      {!existing && (kind === 'savings' || kind === 'current') ? (
        <>
          <SelectField
            label="Select bank"
            value={bankChoice}
            onChange={(v) => {
              setBankChoice(v);
              const b = INDIAN_BANKS.find((x) => x.id === v);
              if (b) {
                setInstitution(b.name);
                if (!name.trim()) setName(`${b.shortName} ${kind === 'savings' ? 'Savings' : 'Current'}`);
              }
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
              text={`Automatic bank connection is unavailable (${connInfo.reason ?? 'no provider configured'}). Add this account manually below — Paisa never asks for banking passwords, PINs, or OTPs.`}
            />
          ) : null}
        </>
      ) : null}
      <TextField label="Account name" value={name} onChangeText={setName} placeholder={inferredName || (isCard ? 'HDFC Millennia' : kind === 'cash' ? 'Cash' : kind === 'wallet' ? 'FamApp Wallet' : 'SBI Savings')} error={fieldErrors.name} maxLength={60} />
      {kind !== 'cash' && (existing || bankChoice === 'custom' || (kind !== 'savings' && kind !== 'current')) ? (
        <TextField label="Bank or provider (optional)" value={institution} onChangeText={setInstitution} error={fieldErrors.institution} maxLength={60} />
      ) : null}
      {kind !== 'cash' ? (
        <TextField label="Last 4 digits (optional)" value={last4} onChangeText={(t) => setLast4(t.replace(/\D/g, '').slice(0, 4))} keyboardType="number-pad" error={fieldErrors.last4} helper="Helps match statements later. Never enter the full number." />
      ) : null}
      {!existing ? (
        <>
          <TextField
            label={isCard ? 'Outstanding amount today (₹)' : 'Current balance (₹)'}
            value={opening}
            onChangeText={setOpening}
            keyboardType="decimal-pad"
            placeholder="0.00"
            error={fieldErrors.openingBalance}
            helper={isCard ? 'What you owe on this card right now. Enter it as a positive number.' : 'The balance shown by your bank today. A negative value means overdrawn.'}
          />
          {kind !== 'cash' ? (
            <SelectField
              label="Balance type (user-entered, unverified)"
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
      {formError ? <Banner tone="danger" text={formError} /> : null}
      {discardDialog}
    </Screen>
  );
}
