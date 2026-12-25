import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Icon } from '../icons';
import { useMotionOff, usePressScale, useSuccessPop } from '../motion';
import { colors, motion, pressedStyle, radius, size, space, type } from '../tokens';

/** The 52×32 switch drawing only; thumb slides, track fades grey→lime. */
export function SwitchTrack({ value }: { value: boolean }) {
  const off = useMotionOff();
  const v = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    v.set(off ? (value ? 1 : 0) : withTiming(value ? 1 : 0, { duration: motion.icon }));
  }, [value, off, v]);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(v.value, [0, 1], [colors.outline, colors.lime]) }));
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: v.value * 20 }] }));
  return (
    <Animated.View style={[styles.track, track]}>
      <Animated.View style={[styles.thumb, { backgroundColor: value ? colors.onLime : colors.white }, thumb]} />
    </Animated.View>
  );
}

/** A switch on its own. In a list, use ListRow's `toggle` so the whole row works. */
export function Toggle({ value, onChange, label, disabled }: { value: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onChange(!value)}
      hitSlop={8}
      style={({ pressed }) => [disabled && styles.dim, pressed && pressedStyle]}
    >
      <SwitchTrack value={value} />
    </Pressable>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  const pop = useSuccessPop(checked);
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
      onPress={() => onChange(!checked)}
      style={({ pressed }) => [styles.checkRow, pressed && pressedStyle]}
    >
      <View style={[styles.box, checked && styles.boxOn]}>{checked ? <Animated.View style={pop}><Icon name="check" color={colors.onLime} size={16} /></Animated.View> : null}</View>
      <Text style={[type.body, styles.flex]}>{label}</Text>
    </Pressable>
  );
}

export function FilterChip({ label, selected, onPress, count }: { label: string; selected: boolean; onPress: () => void; count?: number }) {
  const press = usePressScale(0.96);
  return (
    <Animated.View style={press.style}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        accessibilityLabel={count ? `${label}, ${count} active` : label}
        onPress={onPress}
        onPressIn={press.onPressIn}
        onPressOut={press.onPressOut}
        style={({ pressed }) => [styles.chipTarget, pressed && pressedStyle]}
      >
        <View style={[styles.chip, selected && styles.chipOn]}>
          {selected ? <Icon name="check" color={colors.lime} size={16} /> : null}
          <Text style={[type.bodyMedium, styles.shrink, { color: selected ? colors.lime : colors.grey }]}>
            {label}
            {count ? ` · ${count}` : ''}
          </Text>
        </View>
      </Pressable>
    </Animated.View>
  );
}

/** The lime block behind the selected segment; it slides between options. */
function SegmentPill({ index, width }: { index: number; width: number }) {
  const off = useMotionOff();
  const x = useSharedValue(index * width);
  useEffect(() => {
    x.set(off ? index * width : withTiming(index * width, { duration: motion.icon, easing: Easing.inOut(Easing.cubic) }));
  }, [index, width, off, x]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return <Animated.View pointerEvents="none" style={[styles.segmentPill, { width }, style]} />;
}

/** Segmented control, best with two to four options. With larger text or on a narrow phone three or more wrap onto rows. `null` selects nothing. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { value: T; label: string }[]; value: T | null; onChange: (v: T) => void; label: string }) {
  const { fontScale, width: screen } = useWindowDimensions();
  // 'Last month' has about 3dp to spare in a quarter of a 360dp phone.
  const wrap = options.length > 2 && (screen < 350 || fontScale > (options.length > 4 ? 1 : 1.04));
  const [width, setWidth] = useState(0);
  const index = options.findIndex((o) => o.value === value);
  const slides = !wrap && width > 0;
  return (
    <View style={[styles.segment, wrap && styles.segmentWrap]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {slides && index >= 0 ? <SegmentPill index={index} width={(width - SEGMENT_INSET * 2) / options.length} /> : null}
      {options.map((o) => (
        <Pressable
          key={o.value}
          accessibilityRole="radio"
          accessibilityState={{ selected: o.value === value, checked: o.value === value }}
          onPress={() => onChange(o.value)}
          hitSlop={2}
          style={({ pressed }) => [
            styles.segmentItem,
            wrap ? { flexGrow: 1, flexBasis: options.length > 4 ? '30%' : '45%' } : styles.flex,
            o.value === value && !slides && styles.segmentOn,
            pressed && pressedStyle,
          ]}
        >
          <Text style={[options.length > 2 ? type.captionMedium : type.bodyMedium, styles.center, { color: o.value === value ? colors.onLime : colors.grey }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Border (1) plus padding (3) on each side of the segments. */
const SEGMENT_INSET = 4;

const styles = StyleSheet.create({
  track: { width: 52, height: 32, borderRadius: 16, padding: 4 },
  thumb: { width: 24, height: 24, borderRadius: 12 },
  dim: { opacity: 0.4 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.touch },
  box: { width: 24, height: 24, borderRadius: 6, borderWidth: 1.5, borderColor: colors.grey, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: colors.lime, borderColor: colors.lime },
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  center: { textAlign: 'center' },
  chipTarget: { minHeight: size.touch, justifyContent: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingVertical: 6, paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.outline },
  chipOn: { backgroundColor: colors.limeSoft, borderColor: colors.lime },
  segment: { flexDirection: 'row', backgroundColor: colors.card, borderRadius: radius.button, borderWidth: 1, borderColor: colors.outline, padding: 3 },
  segmentWrap: { flexWrap: 'wrap' },
  segmentPill: { position: 'absolute', top: 3, bottom: 3, left: 3, borderRadius: radius.input, backgroundColor: colors.lime },
  segmentItem: { minHeight: 44, paddingHorizontal: 4, borderRadius: radius.input, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: colors.lime },
});
