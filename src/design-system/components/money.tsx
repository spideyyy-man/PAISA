import { useEffect, useState } from 'react';
import { StyleSheet, Text, View, type TextStyle } from 'react-native';
import { Easing, useAnimatedReaction, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { formatPaise, speakPaise, type Paise } from '../../domain/money/paise';
import { usePreferences } from '../../app/state/preferences';
import { useMotionOff } from '../motion';
import { colors, motion, space, type } from '../tokens';
import { Card } from './layout';

/** Formatted and spoken amounts that honour "Hide amounts", for places that cannot use MoneyText. */
export function useMoney() {
  const hidden = usePreferences((s) => s.privacyMode);
  return {
    format: (value: Paise, opts?: Parameters<typeof formatPaise>[1]) => (hidden ? '₹ ••••' : formatPaise(value, opts)),
    speak: (value: Paise) => (hidden ? 'amount hidden' : speakPaise(value)),
  };
}

type Tone = 'income' | 'expense' | 'transfer' | 'neutral';

const toneColor: Record<Tone, string> = { income: colors.lime, expense: colors.white, transfer: colors.grey, neutral: colors.white };

/**
 * The only way amounts render: exact formatting, sign, privacy mask, tabular figures, spoken label.
 * `countUp` animates from 0 to the real value once, after data loaded (never shows a temporary 0 as data).
 */
export function MoneyText({ value, sign = 'auto', tone = 'neutral', style, countUp, compact, prefix }: { value: Paise; sign?: 'auto' | 'always' | 'none'; tone?: Tone; style?: TextStyle; countUp?: boolean; compact?: boolean; prefix?: string }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const off = useMotionOff();
  const animate = countUp && !off && !hidden && value !== 0;
  const [shown, setShown] = useState<number>(animate ? 0 : value);
  const sv = useSharedValue(animate ? 0 : value);

  useEffect(() => {
    sv.set(animate ? withTiming(value, { duration: motion.count, easing: Easing.out(Easing.cubic) }) : value);
  }, [value, animate, sv]);

  useAnimatedReaction(
    () => Math.round(sv.value),
    (v, prev) => {
      if (animate && v !== prev) scheduleOnRN(setShown, v);
    },
  );

  const display = (animate ? shown : value) as Paise;
  const text = hidden ? '₹ ••••' : `${prefix ?? ''}${formatPaise(display, { sign, compactZeroPaise: compact })}`;
  return (
    <Text
      style={[type.bodyMoney, { color: toneColor[tone] }, style]}
      accessibilityLabel={hidden ? 'Amount hidden' : `${prefix ?? ''}${speakPaise(value)}`}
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
        <MoneyText value={value as Paise} tone={tone} style={type.metric} countUp compact />
      )}
      {note ? <Text style={[type.caption, { fontSize: 11 }]}>{note}</Text> : <View style={{ height: 14 }} />}
    </Card>
  );
}

const styles = StyleSheet.create({
  metric: { flex: 1, gap: space.xs, minHeight: 96 },
});
