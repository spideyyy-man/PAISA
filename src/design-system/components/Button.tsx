import { useEffect, useRef } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { Icon, type IconName } from '../icons';
import { useMotionOff, usePressScale, useShake, useSuccessPop } from '../motion';
import { colors, motion, pressedStyle, radius, size, space, type } from '../tokens';

export type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  loading?: boolean;
  /** Only set after the operation actually succeeded (DESIGN_SYSTEM §6.3). */
  success?: boolean;
  /** Failed attempts, from useSubmit: the label shakes each time this rises. */
  failures?: number;
  disabled?: boolean;
  /** 'forward' animates the arrow left→right on press; 'back' right→left. */
  arrow?: 'forward' | 'back';
  icon?: IconName;
  accessibilityHint?: string;
  style?: ViewStyle;
  testID?: string;
};

export function Button({ label, onPress, variant = 'primary', loading, success, failures = 0, disabled, arrow, icon, accessibilityHint, style, testID }: ButtonProps) {
  const press = usePressScale();
  const off = useMotionOff();
  const nudge = useSharedValue(0);
  const arrowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: nudge.value }] }));
  const pop = useSuccessPop(!!success);
  const { style: shakeStyle, shake } = useShake();
  const inactive = disabled || loading || success;
  const fg = variant === 'primary' ? colors.onLime : variant === 'danger' ? colors.danger : colors.white;

  const seenFailures = useRef(failures);
  useEffect(() => {
    if (failures > seenFailures.current) shake();
    seenFailures.current = failures;
    // shake only when another attempt fails, not when mounted after one
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failures]);

  const handlePress = () => {
    if (inactive) return;
    if (arrow && !off) {
      const d = arrow === 'forward' ? 4 : -4;
      nudge.set(withSequence(withTiming(d, { duration: motion.icon / 2 }), withTiming(0, { duration: motion.icon / 2 })));
    }
    onPress();
  };

  return (
    <Animated.View style={[press.style, style]}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: !!disabled, busy: !!loading }}
        onPress={handlePress}
        onPressIn={inactive ? undefined : press.onPressIn}
        onPressOut={press.onPressOut}
        style={({ pressed }) => [styles.base, styles[variant], pressed && !inactive && pressedStyle, disabled && styles.disabled]}
      >
        {success ? (
          <Animated.View style={pop}>
            <Icon name="check" color={fg} />
          </Animated.View>
        ) : loading ? (
          <ActivityIndicator color={fg} />
        ) : (
          <Animated.View style={[styles.row, shakeStyle]}>
            {arrow === 'back' ? (
              <Animated.View style={arrowStyle}>
                <Icon name="arrow-left" color={fg} size={20} />
              </Animated.View>
            ) : null}
            {icon ? <Icon name={icon} color={fg} size={20} /> : null}
            <Text style={[type.button, styles.label, { color: fg }]}>{label}</Text>
            {arrow === 'forward' ? (
              <Animated.View style={arrowStyle}>
                <Icon name="arrow-right" color={fg} size={20} />
              </Animated.View>
            ) : null}
          </Animated.View>
        )}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: { minHeight: size.control, borderRadius: radius.button, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  label: { flexShrink: 1, textAlign: 'center' },
  primary: { backgroundColor: colors.lime },
  secondary: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.outline },
  danger: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.danger },
  ghost: { backgroundColor: 'transparent', minHeight: size.touch },
  disabled: { opacity: 0.4 },
});
