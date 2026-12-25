import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Circle, G, Line, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { basisPoints, type Paise } from '../../domain/money/paise';
import { usePreferences } from '../../app/state/preferences';
import { useMotionOff, useReveal } from '../motion';
import { colors, fonts, motion, pressedStyle, size, space, type } from '../tokens';
import { useMoney } from './money';

/** Lime first, then cool blues and neutrals: each 3:1 on a card, and distinct from the others in colour-blind simulation. */
export const SERIES = [colors.lime, '#8CB2F1', '#F5F5F5', '#577AB5', '#61D9C6', colors.grey];

/** `static` marks a slice with nowhere to go (a combined "Other"), so its legend row is not a button. */
export type Slice = { id: string; label: string; value: Paise; static?: boolean };

/** "34%", or "<1%" for a real amount that would round to zero. */
export function shareLabel(part: Paise, whole: Paise): string {
  const pct = Math.round(basisPoints(part, whole) / 100);
  return pct === 0 && part > 0 ? '<1%' : `${pct}%`;
}

/** A chart part: a button when it leads somewhere, otherwise plain spoken content. */
function Part({ label, onPress, style, children }: { label: string; onPress?: () => void; style: ViewStyle; children: ReactNode }) {
  if (!onPress) return <View accessible accessibilityLabel={label} style={style}>{children}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [style, pressed && pressedStyle]}>
      {children}
    </Pressable>
  );
}

/** Donut + legend with amount and share. Summary is spoken as text; hidden amounts also hide the proportions. */
export function DonutChart({ slices, total, onSelect, centerLabel }: { slices: Slice[]; total: Paise; onSelect?: (id: string) => void; centerLabel: string }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const money = useMoney();
  const reveal = useReveal();
  const r = 52;
  const c = 2 * Math.PI * r;
  const shares = slices.map((s) => basisPoints(s.value, total) / 10000);
  const starts = shares.map((_, i) => shares.slice(0, i).reduce((a, b) => a + b, 0) * c);
  const arcs = slices.map((s, i) =>
    s.value > 0 ? (
      <Circle key={s.id} cx={70} cy={70} r={r} stroke={SERIES[i % SERIES.length]} strokeWidth={18} fill="none" strokeDasharray={`${Math.max(1.5, shares[i]! * c - 2)} ${c}`} strokeDashoffset={-starts[i]!} />
    ) : null,
  );
  const summary = slices.map((s) => `${s.label} ${money.speak(s.value)}`).join(', ');
  return (
    <View style={[styles.donutRow, slices.length > 4 && styles.top]}>
      <Animated.View style={reveal} accessible accessibilityRole="image" accessibilityLabel={`Spending breakdown. ${summary}`}>
        <Svg width={140} height={140}>
          <G transform="rotate(-90 70 70)">
            {hidden || slices.length === 0 ? <Circle cx={70} cy={70} r={r} stroke={colors.divider} strokeWidth={18} fill="none" /> : arcs}
          </G>
        </Svg>
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
          <Text style={[type.caption, styles.hole]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3}>
            {centerLabel}
          </Text>
          <Text style={[type.bodyMoney, styles.hole]} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3}>
            {money.format(total, { compactZeroPaise: true })}
          </Text>
        </View>
      </Animated.View>
      <View style={styles.legend}>
        {slices.map((s, i) => {
          const go = onSelect && !s.static ? () => onSelect(s.id) : undefined;
          const share = hidden ? '' : shareLabel(s.value, total);
          return (
            <Part key={s.id} label={`${s.label}, ${money.speak(s.value)}${share && `, ${share}`}${go ? '. Show details' : ''}`} onPress={go} style={go ? styles.legendButton : styles.legendRow}>
              <View style={[styles.swatch, { backgroundColor: SERIES[i % SERIES.length] }]} />
              <View style={styles.flex}>
                <Text style={[type.caption, { color: colors.white }]} numberOfLines={2}>
                  {s.label}
                </Text>
                <Text style={type.caption}>{hidden ? '••' : `${money.format(s.value, { compactZeroPaise: true })} · ${share}`}</Text>
              </View>
            </Part>
          );
        })}
      </View>
    </View>
  );
}

/** `spoken` is the full name for screen readers when `label` is short. */
type Point = { key: string; label: string; spoken?: string };

/** Month/day name under a plot. It may be wider than its column by `overhang` on each side, so it never takes its neighbour's taps. */
function AxisLabel({ text, overhang }: { text: string; overhang: number }) {
  return (
    <View pointerEvents="none" style={{ marginHorizontal: -overhang }}>
      <Text style={[type.nav, styles.axisText]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {text}
      </Text>
    </View>
  );
}

/** Bars grow from the baseline once, when the chart appears. */
function useGrow() {
  const off = useMotionOff();
  const v = useSharedValue(off ? 1 : 0);
  useEffect(() => {
    v.set(off ? 1 : withTiming(1, { duration: motion.page, easing: Easing.out(Easing.cubic) }));
  }, [off, v]);
  return useAnimatedStyle(() => ({ transform: [{ scaleY: v.value }] }));
}

const BAR_H = 120;

/** Grouped income/expense bars. Up to 7 share the width; more scroll sideways, opened at the newest, so each stays wide enough to tap. */
export function BarChart({ points, onSelect }: { points: (Point & { income: Paise; expenses: Paise })[]; onSelect?: (key: string) => void }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const money = useMoney();
  const grow = useGrow();
  const scroller = useRef<ScrollViewInstance>(null);
  const top = Math.max(0, ...points.flatMap((p) => [p.income, p.expenses])) as Paise;
  const scrolls = points.length > 7;
  // Hidden amounts must not show through as proportions.
  const barH = (v: Paise) => (hidden ? BAR_H / 2 : v > 0 ? Math.max(2, (basisPoints(v, top) / 10000) * BAR_H) : 0);
  const bars = points.map((p) => {
    const ih = barH(p.income);
    const eh = barH(p.expenses);
    return (
      <Part key={p.key} label={`${p.spoken ?? p.label}: income ${money.speak(p.income)}, expenses ${money.speak(p.expenses)}`} onPress={onSelect && (() => onSelect(p.key))} style={scrolls ? styles.barFixed : styles.barGroup}>
        <Animated.View style={[styles.barPlot, grow]}>
          <Svg width="100%" height={BAR_H} viewBox={`0 0 28 ${BAR_H}`} preserveAspectRatio="xMidYMax meet">
            <Rect x={2} y={BAR_H - ih} width={11} height={ih} rx={3} fill={hidden ? colors.grey : colors.lime} />
            <Rect x={15} y={BAR_H - eh} width={11} height={eh} rx={3} fill={colors.grey} />
          </Svg>
        </Animated.View>
        <AxisLabel text={p.label} overhang={scrolls ? 12 : 0} />
      </Part>
    );
  });
  return (
    <View>
      {top > 0 ? <Text style={[type.caption, styles.scale]}>Highest {money.format(top, { compactZeroPaise: true })}</Text> : null}
      {scrolls ? (
        <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.bars, styles.barsScroll]} onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
          {bars}
        </ScrollView>
      ) : (
        <View style={styles.bars}>{bars}</View>
      )}
      <View style={styles.legendInline}>
        <View style={[styles.swatch, { backgroundColor: hidden ? colors.grey : colors.lime }]} />
        <Text style={type.caption}>Income</Text>
        <View style={[styles.swatch, { backgroundColor: colors.grey, marginLeft: space.md }]} />
        <Text style={type.caption}>Expenses</Text>
      </View>
    </View>
  );
}

/** Net cash flow trend line with zero baseline and spoken summary (D-016 / P-18). */
export function LineChart({ points, onSelect }: { points: (Point & { value: Paise })[]; onSelect?: (key: string) => void }) {
  const hidden = usePreferences((s) => s.privacyMode);
  const money = useMoney();
  const reveal = useReveal();
  const [w, setW] = useState(300);
  const h = 110;
  const pad = 14;
  const n = points.length;
  // Hidden amounts: only the baseline is drawn, because the shape gives the proportions away.
  const plotted = hidden ? [] : points;
  const values = plotted.map((p) => p.value);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const span = Math.max(1, max - min);
  const yOf = (v: number) => pad + ((max - v) / span) * (h - pad * 2);
  // Centre of equal columns, the same columns the labels below use.
  const xOf = (i: number) => ((i + 0.5) * w) / Math.max(1, n);
  const zeroY = yOf(0);
  const poly = plotted.map((p, i) => `${xOf(i)},${yOf(p.value)}`).join(' ');
  const summary = points.map((p) => `${p.spoken ?? p.label} ${money.speak(p.value)}`).join(', ');
  const step = n > 12 ? Math.ceil(n / 6) : n > 7 ? 2 : 1;
  const signed = (v: number) => money.format(v as Paise, { sign: 'always', compactZeroPaise: true });

  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width || 300)}>
      {n > 0 ? (
        <Text style={[type.caption, styles.scale]}>
          Highest {signed(Math.max(...points.map((p) => p.value)))} · Lowest {signed(Math.min(...points.map((p) => p.value)))}
        </Text>
      ) : null}
      <Animated.View style={reveal} accessible accessibilityRole="image" accessibilityLabel={`Net cash flow trend. ${summary}`}>
        <Svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`}>
          <SvgText x={0} y={zeroY + 3} fontSize={10} fontFamily={fonts.medium} fill={colors.grey}>
            0
          </SvgText>
          <Line x1={9} y1={zeroY} x2={w} y2={zeroY} stroke={colors.grey} strokeDasharray="4 4" strokeWidth={1} />
          {plotted.length > 1 ? <Polyline points={poly} fill="none" stroke={colors.grey} strokeWidth={2.5} /> : null}
          {plotted.map((p, i) => (
            <Circle key={p.key} cx={xOf(i)} cy={yOf(p.value)} r={4} fill={p.value >= 0 ? colors.lime : colors.danger} />
          ))}
        </Svg>
      </Animated.View>
      <View style={styles.lineLabels}>
        {points.map((p, i) => (
          <Part key={p.key} label={`${p.spoken ?? p.label}: ${money.speak(p.value)}`} onPress={onSelect && (() => onSelect(p.key))} style={onSelect ? styles.lineButton : styles.lineLabel}>
            <AxisLabel text={(n - 1 - i) % step === 0 ? p.label : ' '} overhang={step > 2 ? 20 : step > 1 ? 12 : 0} />
          </Part>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  donutRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  top: { alignItems: 'flex-start' },
  center: { alignItems: 'center', justifyContent: 'center' },
  // The ring's hole is 86dp across; two lines of text have this much width inside it.
  hole: { width: 76, textAlign: 'center' },
  legend: { flex: 1, gap: 2 },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 32 },
  legendButton: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: size.touch },
  swatch: { width: 10, height: 10, borderRadius: 3 },
  scale: { textAlign: 'right', marginBottom: space.xs },
  bars: { flexDirection: 'row', alignItems: 'flex-end', minHeight: 140 },
  barGroup: { flex: 1, minWidth: 0, gap: 6 },
  barsScroll: { flexGrow: 1 },
  barFixed: { width: 40, flexGrow: 1, gap: 6 },
  barPlot: { transformOrigin: 'bottom' },
  axisText: { textAlign: 'center' },
  legendInline: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.md },
  lineLabels: { flexDirection: 'row', marginTop: space.xs },
  lineLabel: { flex: 1, minWidth: 0 },
  lineButton: { flex: 1, minWidth: 0, minHeight: size.touch },
});
