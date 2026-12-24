import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Icon } from '../icons';
import { useMotionOff, usePressScale } from '../motion';
import { colors, motion, radius, size, space, type } from '../tokens';

/** 52×32 switch; thumb slides, track fades grey→lime. */
export function Toggle({ value, onChange, label, disabled }: { value: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  const off = useMotionOff();
  const v = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    v.set(off ? (value ? 1 : 0) : withTiming(value ? 1 : 0, { duration: motion.icon }));
  }, [value, off, v]);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(v.value, [0, 1], [colors.divider, colors.lime]) }));
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: v.value * 20 }] }));
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onChange(!value)}
      hitSlop={8}
      style={disabled ? styles.dim : undefined}
    >
      <Animated.View style={[styles.track, track]}>
        <Animated.View style={[styles.thumb, { backgroundColor: value ? colors.onLime : colors.white }, thumb]} />
      </Animated.View>
    </Pressable>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={label}
      onPress={() => onChange(!checked)}
      style={styles.checkRow}
    >
      <View style={[styles.box, checked && styles.boxOn]}>{checked ? <Icon name="check" color={colors.onLime} size={16} /> : null}</View>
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
        hitSlop={6}
        style={[styles.chip, selected && styles.chipOn]}
      >
        <Text style={[type.bodyMedium, { color: selected ? colors.lime : colors.grey }]}>
          {label}
          {count ? ` · ${count}` : ''}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

/** Two-to-four option segmented control. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <View style={styles.segment} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => (
        <Pressable
          key={o.value}
          accessibilityRole="radio"
          accessibilityState={{ selected: o.value === value }}
          onPress={() => onChange(o.value)}
          hitSlop={2}
          style={[styles.segmentItem, o.value === value && styles.segmentOn]}
        >
          <Text style={[type.bodyMedium, { color: o.value === value ? colors.onLime : colors.grey }]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { width: 52, height: 32, borderRadius: 16, padding: 4 },
  thumb: { width: 24, height: 24, borderRadius: 12 },
  dim: { opacity: 0.4 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.touch },
  box: { width: 24, height: 24, borderRadius: 6, borderWidth: 1.5, borderColor: colors.grey, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: colors.lime, borderColor: colors.lime },
  flex: { flex: 1 },
  chip: { minHeight: 36, paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.outline, justifyContent: 'center' },
  chipOn: { backgroundColor: colors.limeSoft, borderColor: colors.lime },
  segment: { flexDirection: 'row', backgroundColor: colors.card, borderRadius: radius.button, padding: 4 },
  segmentItem: { flex: 1, minHeight: 44, borderRadius: radius.input, alignItems: 'center', justifyContent: 'center' },
  segmentOn: { backgroundColor: colors.lime },
});
