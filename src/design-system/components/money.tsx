import { StyleSheet, Text, type TextStyle } from 'react-native';
import { formatPaise, parsePaise, speakPaise, type Paise } from '../../domain/money/paise';
import { usePreferences } from '../../app/state/preferences';
import { colors, space, type } from '../tokens';
import { Card } from './layout';

/** Formatted and spoken amounts that honour "Hide amounts", for places that cannot use MoneyText. */
export function useMoney() {
  const hidden = usePreferences((s) => s.privacyMode);
  return {
    format: (value: Paise, opts?: Parameters<typeof formatPaise>[1]) => (hidden ? '₹ ••••' : formatPaise(value, opts)),
    speak: (value: Paise) => (hidden ? 'amount hidden' : speakPaise(value)),
  };
}

/** How typed text was read ("₹12,34,567"), for amounts where a slip is easy to miss: ₹1,000 or more, or typed with a comma. */
export function amountEcho(text: string, { allowNegative = true }: { allowNegative?: boolean } = {}): string | null {
  const p = parsePaise(text, { allowNegative });
  return p.ok && (Math.abs(p.value) >= 100_000 || text.includes(',')) ? formatPaise(p.value, { compactZeroPaise: true }) : null;
}

type Tone = 'income' | 'expense' | 'transfer' | 'neutral' | 'warning';

const toneColor: Record<Tone, string> = { income: colors.lime, expense: colors.white, transfer: colors.grey, neutral: colors.white, warning: colors.warning };

/**
 * The only way amounts render: exact formatting, sign, privacy mask, spoken label.
 * Colour comes from `tone` only: `style` sets size and layout (every `type.*` token carries its own colour).
 */
export function MoneyText({ value, sign = 'auto', tone = 'neutral', style, compact, prefix }: { value: Paise; sign?: 'auto' | 'always' | 'none'; tone?: Tone; style?: TextStyle; compact?: boolean; prefix?: string }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const text = `${prefix ?? ''}${hidden ? '₹ ••••' : formatPaise(value, { sign, compactZeroPaise: compact })}`;
  return (
    <Text
      style={[type.bodyMoney, style, { color: toneColor[tone] }]}
      accessibilityLabel={hidden && !prefix ? 'Amount hidden' : `${prefix ?? ''}${hidden ? 'amount hidden' : speakPaise(value)}`}
      numberOfLines={1}
      adjustsFontSizeToFit
    >
      {text}
    </Text>
  );
}

export function MetricCard({ label, value, tone, note, onPress }: { label: string; value: Paise | number; tone?: Tone; note?: string; onPress?: () => void }) {
  const isCount = tone === undefined;
  const money = useMoney();
  return (
    <Card onPress={onPress} style={styles.metric} accessibilityLabel={`${label}, ${isCount ? value : money.speak(value as Paise)}${note ? `, ${note}` : ''}`}>
      <Text style={type.caption}>{label}</Text>
      {isCount ? (
        <Text style={type.metric}>{String(value)}</Text>
      ) : (
        <MoneyText value={value as Paise} tone={tone} style={type.metric} compact />
      )}
      <Text style={type.caption}>{note ?? ' '}</Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  metric: { flex: 1, gap: space.xs, minHeight: 96 },
});
