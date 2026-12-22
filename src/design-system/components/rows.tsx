import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ACCOUNT_KIND_LABEL, type AccountKind } from '../../domain/accounts/account';
import { formatLocalDate, toLocalDate, toLocalTime } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import { isMovement, TX_STATUS_LABEL, TX_TYPE_LABEL, type TxStatus, type TxType } from '../../domain/transactions/transaction';
import { Icon } from '../icons';
import { colors, radius, size, space, type } from '../tokens';
import { StatusBadge } from './feedback';
import { MoneyText, useMoney } from './money';

export type TransactionRowData = {
  id: string;
  type: TxType;
  status: TxStatus;
  amount: Paise;
  signedAmount: Paise;
  description: string;
  categoryName: string | null;
  categoryIcon: string;
  accountLabel: string;
  occurredAt: number;
  tzOffsetMin: number;
  needsReview: boolean;
};

/** One-tap classification offer for an unclassified row, e.g. "Confirm · Food & Dining". */
export type RowConfirm = { label: string; accessibilityLabel?: string; onConfirm: () => void };

/** 64dp row: icon tile, description, "Category · Account · 14:32", signed amount, status (DESIGN_SYSTEM §7). */
export const TransactionRow = memo(function TransactionRow({
  item,
  onPress,
  showDate,
  confirm,
}: {
  item: TransactionRowData;
  onPress: (id: string) => void;
  showDate?: boolean;
  confirm?: RowConfirm;
}) {
  const money = useMoney();
  const movement = isMovement(item.type) && item.signedAmount === 0;
  const muted = item.status === 'failed' || item.status === 'reversed';
  const time = toLocalTime(item.occurredAt, item.tzOffsetMin);
  const when = showDate ? `${formatLocalDate(toLocalDate(item.occurredAt, item.tzOffsetMin))}, ${time}` : time;
  const meta = [item.categoryName ?? TX_TYPE_LABEL[item.type], item.accountLabel, when].filter(Boolean).join(' · ');
  const tone = movement ? 'transfer' : item.signedAmount < 0 ? 'expense' : item.signedAmount > 0 ? 'income' : 'neutral';
  const statusText = item.status === 'completed' ? '' : `, ${TX_STATUS_LABEL[item.status]}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${TX_TYPE_LABEL[item.type]}${statusText}: ${item.description}. ${money.speak(movement ? item.amount : item.signedAmount)}. ${meta}`}
      onPress={() => onPress(item.id)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.tile}>
        <Icon name={item.categoryIcon} color={movement ? colors.grey : colors.white} size={20} />
        {item.needsReview ? <View style={styles.reviewDot} /> : null}
      </View>
      <View style={styles.body}>
        <Text style={[type.bodyMedium, muted && styles.muted]} numberOfLines={1}>
          {item.description}
        </Text>
        <Text style={type.caption} numberOfLines={1}>
          {meta}
        </Text>
        {confirm ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirm.accessibilityLabel ?? confirm.label}
            accessibilityHint="Classifies this transaction the way you did last time"
            hitSlop={6}
            onPress={confirm.onConfirm}
            style={styles.confirmPill}
          >
            <Icon name="check" color={colors.lime} size={12} />
            <Text style={styles.confirmText}>{confirm.label}</Text>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.trailing}>
        {movement ? (
          <View style={styles.transferAmt}>
            <Icon name="arrow-left-right" color={colors.grey} size={14} />
            <MoneyText value={item.amount} tone="transfer" sign="none" />
          </View>
        ) : (
          <MoneyText value={item.signedAmount} tone={tone} sign={item.signedAmount > 0 ? 'always' : 'auto'} style={muted ? styles.struck : undefined} />
        )}
        <StatusBadge status={item.status} />
      </View>
    </Pressable>
  );
});

const KIND_ICON: Record<AccountKind, string> = { savings: 'landmark', current: 'building-2', wallet: 'wallet', cash: 'banknote', credit_card: 'credit-card' };

export function AccountCard({
  name, kind, institution, last4, balance, pending, reconciliation, onPress, archived,
}: {
  name: string; kind: AccountKind; institution: string | null; last4: string | null; balance: Paise; pending: Paise;
  reconciliation: { label: string; tone: 'ok' | 'warning' | 'none' }; onPress: () => void; archived?: boolean;
}) {
  const money = useMoney();
  const sub = [institution, ACCOUNT_KIND_LABEL[kind], last4 ? `••${last4}` : null].filter(Boolean).join(' · ');
  const reconColor = reconciliation.tone === 'warning' ? colors.warning : reconciliation.tone === 'ok' ? colors.lime : colors.grey;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${sub}. ${kind === 'credit_card' ? 'Outstanding' : 'Calculated balance'} ${money.speak(balance)}${pending !== 0 ? `, pending ${money.speak(pending)}` : ''}. ${reconciliation.label}`}
      onPress={onPress}
      style={({ pressed }) => [styles.account, pressed && styles.pressed, archived && { opacity: 0.6 }]}
    >
      <View style={styles.tile}>
        <Icon name={KIND_ICON[kind]} color={colors.white} size={20} />
      </View>
      <View style={styles.body}>
        <Text style={type.bodyMedium} numberOfLines={1}>
          {name}
        </Text>
        <Text style={type.caption} numberOfLines={1}>
          {sub}
        </Text>
        <Text style={[type.caption, { color: reconColor, fontSize: 11 }]}>{reconciliation.label}</Text>
      </View>
      <View style={styles.trailing}>
        <MoneyText value={balance} tone={kind === 'credit_card' && balance > 0 ? 'expense' : 'neutral'} />
        <Text style={[type.caption, { fontSize: 11 }]}>{kind === 'credit_card' ? 'outstanding' : 'calculated'}</Text>
        {pending !== 0 ? <MoneyText value={pending} prefix="Pending " style={{ ...type.caption, fontSize: 11 }} tone="transfer" /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.row, paddingVertical: space.sm },
  confirmPill: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', marginTop: 2, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.limeSoft },
  confirmText: { ...type.badge, color: colors.lime, lineHeight: 14 },
  account: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.accountRow, padding: space.lg, backgroundColor: colors.card, borderRadius: radius.card },
  pressed: { opacity: 0.7 },
  tile: { width: 40, height: 40, borderRadius: radius.input, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  reviewDot: { position: 'absolute', top: -2, right: -2, width: 10, height: 10, borderRadius: 5, backgroundColor: colors.warning, borderWidth: 2, borderColor: colors.bg },
  body: { flex: 1, gap: 2 },
  trailing: { alignItems: 'flex-end', gap: 4, maxWidth: '45%' },
  transferAmt: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  muted: { color: colors.grey },
  struck: { textDecorationLine: 'line-through', color: colors.grey },
});
