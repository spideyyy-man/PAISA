import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ACCOUNT_KIND_LABEL, type AccountKind } from '../../domain/accounts/account';
import { formatLocalDate, toLocalDate, toLocalTime } from '../../domain/dates/localDate';
import { negatePaise, type Paise } from '../../domain/money/paise';
import { isMovement, TX_STATUS_LABEL, TX_TYPE_LABEL, type TxStatus, type TxType } from '../../domain/transactions/transaction';
import { Icon } from '../icons';
import { colors, pressedStyle, radius, size, space, type } from '../tokens';
import { Badge, StatusBadge } from './feedback';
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

/** 64dp row: icon tile, description, "14:32 · Category · Account" (when first: the end is what gets cut), signed amount, status (DESIGN_SYSTEM §7). */
export const TransactionRow = memo(function TransactionRow({
  item,
  onPress,
  showDate,
  dateLabel,
  confirm,
  deleted,
}: {
  item: TransactionRowData;
  onPress: (id: string) => void;
  /** Show the date instead of the time. */
  showDate?: boolean;
  /** Wording for the day, e.g. "Today"; replaces the time. */
  dateLabel?: string;
  confirm?: RowConfirm;
  /** In no balance: grey and struck through, with nothing left to review. */
  deleted?: boolean;
}) {
  const money = useMoney();
  const movement = isMovement(item.type) && item.signedAmount === 0;
  const muted = deleted || item.status === 'failed' || item.status === 'reversed';
  const needsReview = item.needsReview && !deleted;
  const time = toLocalTime(item.occurredAt, item.tzOffsetMin);
  const when = dateLabel ?? (showDate ? formatLocalDate(toLocalDate(item.occurredAt, item.tzOffsetMin)) : time);
  const meta = [when, item.categoryName ?? TX_TYPE_LABEL[item.type], item.accountLabel].filter(Boolean).join(' · ');
  // Lime is for completed money that is new to the user, not their own money moving in or a balance correction.
  const ownMoneyIn = item.signedAmount > 0 && (isMovement(item.type) || item.type === 'adjustment');
  const tone = deleted || movement || ownMoneyIn || item.status !== 'completed' ? 'transfer' : item.signedAmount < 0 ? 'expense' : item.signedAmount > 0 ? 'income' : 'neutral';
  const statusText = `${deleted ? ', Deleted' : ''}${item.status === 'completed' ? '' : `, ${TX_STATUS_LABEL[item.status]}`}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${TX_TYPE_LABEL[item.type]}${statusText}${needsReview ? ', needs review' : ''}: ${item.description}. ${money.speak(movement ? item.amount : item.signedAmount)}. ${meta}${when === time ? '' : `, ${time}`}`}
      onPress={() => onPress(item.id)}
      style={({ pressed }) => [styles.row, pressed && pressedStyle]}
    >
      <View style={styles.tile}>
        <Icon name={item.categoryIcon} color={movement ? colors.grey : colors.white} size={20} />
        {needsReview ? <View style={styles.reviewDot} /> : null}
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
            onPress={confirm.onConfirm}
            style={({ pressed }) => [styles.confirm, pressed && pressedStyle]}
          >
            <View style={styles.confirmPill}>
              <Icon name="check" color={colors.lime} size={12} />
              <Text style={styles.confirmText}>{confirm.label}</Text>
            </View>
          </Pressable>
        ) : null}
      </View>
      <View style={styles.trailing}>
        {movement ? (
          <View style={styles.transferAmt}>
            <Icon name="arrow-left-right" color={colors.grey} size={14} />
            <MoneyText value={item.amount} tone="transfer" sign="none" style={muted ? styles.struck : undefined} />
          </View>
        ) : (
          <MoneyText value={item.signedAmount} tone={tone} sign={item.signedAmount > 0 ? 'always' : 'auto'} style={muted ? styles.struck : undefined} />
        )}
        <StatusBadge status={item.status} />
        {needsReview && (item.status === 'completed' || item.status === 'pending') ? <Badge label="Needs review" color={colors.warning} /> : null}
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
  // The last 4 digits tell two accounts of one bank apart, so they must not be the part that is cut.
  const sub = [archived ? 'Archived' : null, last4 ? `••${last4}` : null, institution, ACCOUNT_KIND_LABEL[kind]].filter(Boolean).join(' · ');
  const overpaid = kind === 'credit_card' && balance < 0;
  const shownBalance = overpaid ? negatePaise(balance) : balance;
  const reconColor = reconciliation.tone === 'warning' ? colors.warning : reconciliation.tone === 'ok' ? colors.lime : colors.grey;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${sub}. ${overpaid ? 'Card credit' : kind === 'credit_card' ? 'Outstanding' : 'Calculated balance'} ${money.speak(shownBalance)}${pending !== 0 ? `, pending ${money.speak(pending)}` : ''}. ${reconciliation.label}`}
      onPress={onPress}
      style={({ pressed }) => [styles.account, pressed && pressedStyle]}
    >
      <View style={styles.tile}>
        <Icon name={KIND_ICON[kind]} color={archived ? colors.grey : colors.white} size={20} />
      </View>
      <View style={styles.body}>
        <Text style={[type.bodyMedium, archived && styles.muted]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={type.caption} numberOfLines={1}>
          {sub}
        </Text>
        <Text style={[type.caption, { color: reconColor }]}>{reconciliation.label}</Text>
      </View>
      <View style={styles.trailing}>
        <MoneyText value={shownBalance} tone={kind === 'credit_card' && balance > 0 ? 'expense' : 'neutral'} />
        <Text style={type.caption}>{overpaid ? 'card credit' : kind === 'credit_card' ? 'outstanding' : 'calculated'}</Text>
        {pending !== 0 ? <MoneyText value={pending} prefix="Pending " style={type.caption} tone="transfer" /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.row, paddingVertical: space.sm },
  confirm: { minHeight: size.touch, justifyContent: 'center', alignSelf: 'flex-start' },
  confirmPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.limeSoft },
  confirmText: { ...type.badge, color: colors.lime },
  account: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.accountRow, padding: space.lg, backgroundColor: colors.card, borderRadius: radius.card },
  tile: { width: 40, height: 40, borderRadius: radius.input, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
  reviewDot: { position: 'absolute', top: -2, right: -2, width: 10, height: 10, borderRadius: 5, backgroundColor: colors.warning, borderWidth: 2, borderColor: colors.bg },
  body: { flex: 1, gap: 2 },
  trailing: { alignItems: 'flex-end', gap: 4, maxWidth: '45%' },
  transferAmt: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  muted: { color: colors.grey },
  struck: { textDecorationLine: 'line-through' },
});
