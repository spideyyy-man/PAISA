import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Polyline, Rect } from 'react-native-svg';
import { basisPoints, formatPaise, speakPaise, type Paise } from '../../domain/money/paise';
import { usePreferences } from '../../app/state/preferences';
import { colors, space, type } from '../tokens';

/** Lime first, then greys: one accent, no rainbow (DESIGN_SYSTEM §1). */
export const SERIES = [colors.lime, '#E9F79C', '#B5B5B5', '#8F8F8F', '#5C5C5C', '#3F3F3F'];

export type Slice = { id: string; label: string; value: Paise };

/** Donut + legend. Each legend row is a button (→ filtered transactions). Summary is spoken as text. */
export function DonutChart({ slices, total, onSelect, centerLabel }: { slices: Slice[]; total: Paise; onSelect?: (id: string) => void; centerLabel: string }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const r = 52;
  const c = 2 * Math.PI * r;
  const shares = slices.map((s) => basisPoints(s.value, total) / 10000);
  const starts = shares.map((_, i) => shares.slice(0, i).reduce((a, b) => a + b, 0) * c);
  const arcs = slices.map((s, i) => (
    <Circle key={s.id} cx={70} cy={70} r={r} stroke={SERIES[i % SERIES.length]} strokeWidth={18} fill="none" strokeDasharray={`${Math.max(0, shares[i]! * c - 2)} ${c}`} strokeDashoffset={-starts[i]!} />
  ));
  const summary = slices.map((s) => `${s.label} ${hidden ? 'hidden' : speakPaise(s.value)}`).join(', ');
  return (
    <View style={styles.donutRow}>
      <View accessible accessibilityRole="image" accessibilityLabel={`Spending breakdown. ${summary}`}>
        <Svg width={140} height={140}>
          <G transform="rotate(-90 70 70)">
            <Circle cx={70} cy={70} r={r} stroke={colors.divider} strokeWidth={18} fill="none" />
            {arcs}
          </G>
        </Svg>
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
          <Text style={type.caption}>{centerLabel}</Text>
          <Text style={type.bodyMoney}>{hidden ? '₹ ••••' : formatPaise(total, { compactZeroPaise: true })}</Text>
        </View>
      </View>
      <View style={styles.legend}>
        {slices.map((s, i) => (
          <Pressable key={s.id} accessibilityRole="button" accessibilityLabel={`${s.label}, ${hidden ? 'amount hidden' : speakPaise(s.value)}. Show transactions`} onPress={() => onSelect?.(s.id)} disabled={!onSelect} style={styles.legendRow}>
            <View style={[styles.swatch, { backgroundColor: SERIES[i % SERIES.length] }]} />
            <Text style={[type.caption, styles.flex, { color: colors.white }]} numberOfLines={1}>
              {s.label}
            </Text>
            <Text style={type.caption}>{hidden ? '••' : `${Math.round(basisPoints(s.value, total) / 100)}%`}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Grouped income/expense bars per month. Heights are integer basis points of the max. */
export function BarChart({ points, onSelect }: { points: { key: string; label: string; income: Paise; expenses: Paise }[]; onSelect?: (key: string) => void }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const max = Math.max(1, ...points.flatMap((p) => [p.income, p.expenses])) as Paise;
  const h = 120;
  return (
    <View>
      <View style={styles.bars}>
        {points.map((p) => {
          const ih = (basisPoints(p.income, max) / 10000) * h;
          const eh = (basisPoints(p.expenses, max) / 10000) * h;
          return (
            <Pressable
              key={p.key}
              accessibilityRole="button"
              accessibilityLabel={`${p.label}: income ${hidden ? 'hidden' : speakPaise(p.income)}, expenses ${hidden ? 'hidden' : speakPaise(p.expenses)}`}
              onPress={() => onSelect?.(p.key)}
              disabled={!onSelect}
              style={styles.barGroup}
            >
              <Svg width={28} height={h}>
                <Rect x={2} y={h - ih} width={11} height={Math.max(ih, p.income ? 2 : 0)} rx={3} fill={colors.lime} />
                <Rect x={15} y={h - eh} width={11} height={Math.max(eh, p.expenses ? 2 : 0)} rx={3} fill={colors.grey} />
              </Svg>
              <Text style={[type.caption, { fontSize: 11 }]}>{p.label}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.legendInline}>
        <View style={[styles.swatch, { backgroundColor: colors.lime }]} />
        <Text style={type.caption}>Income</Text>
        <View style={[styles.swatch, { backgroundColor: colors.grey, marginLeft: space.md }]} />
        <Text style={type.caption}>Expenses</Text>
      </View>
    </View>
  );
}

/** Net cash flow trend line with zero baseline and spoken summary (D-016 / P-18). */
export function LineChart({ points, onSelect }: { points: { key: string; label: string; value: Paise }[]; onSelect?: (key: string) => void }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const w = 300;
  const h = 110;
  const pad = 14;
  const values = points.map((p) => p.value);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const span = Math.max(1, max - min);
  const yOf = (v: number) => pad + ((max - v) / span) * (h - pad * 2);
  const xOf = (i: number) => (points.length <= 1 ? w / 2 : pad + (i / (points.length - 1)) * (w - pad * 2));
  const zeroY = yOf(0);
  const poly = points.map((p, i) => `${xOf(i)},${yOf(p.value)}`).join(' ');
  const summary = points.map((p) => `${p.label} ${hidden ? 'hidden' : speakPaise(p.value)}`).join(', ');

  return (
    <View>
      <View accessible accessibilityRole="image" accessibilityLabel={`Net cash flow trend. ${summary}`}>
        <Svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`}>
          <Line x1={pad} y1={zeroY} x2={w - pad} y2={zeroY} stroke={colors.divider} strokeDasharray="4 4" strokeWidth={1} />
          {points.length > 1 ? <Polyline points={poly} fill="none" stroke={colors.lime} strokeWidth={2.5} /> : null}
          {points.map((p, i) => (
            <Circle key={p.key} cx={xOf(i)} cy={yOf(p.value)} r={4} fill={p.value >= 0 ? colors.lime : colors.danger} />
          ))}
        </Svg>
      </View>
      <View style={styles.lineLabels}>
        {points.map((p) => (
          <Pressable key={p.key} accessibilityRole="button" accessibilityLabel={`${p.label}: ${hidden ? 'hidden' : speakPaise(p.value)}`} disabled={!onSelect} onPress={() => onSelect?.(p.key)}>
            <Text style={[type.caption, { fontSize: 11 }]}>{p.label}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  donutRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  center: { alignItems: 'center', justifyContent: 'center' },
  legend: { flex: 1, gap: 2 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 32 },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  bars: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', minHeight: 140 },
  barGroup: { alignItems: 'center', gap: 6, minWidth: 32 },
  legendInline: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.md },
  lineLabels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: space.xs },
});
