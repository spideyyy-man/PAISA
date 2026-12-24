import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { Icon, type IconName } from '../icons';
import { useMotionOff, usePressScale, useSuccessPop } from '../motion';
import { colors, motion, radius, size, space, type } from '../tokens';

export type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  loading?: boolean;
  /** Only set after the operation actually succeeded (DESIGN_SYSTEM §6.3). */
  success?: boolean;
  disabled?: boolean;
  /** 'forward' animates the arrow left→right on press; 'back' right→left. */
  arrow?: 'forward' | 'back';
  icon?: IconName;
  accessibilityHint?: string;
  style?: ViewStyle;
  testID?: string;
};

export function Button({ label, onPress, variant = 'primary', loading, success, disabled, arrow, icon, accessibilityHint, style, testID }: ButtonProps) {
  const press = usePressScale();
  const off = useMotionOff();
  const nudge = useSharedValue(0);
  const arrowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: nudge.value }] }));
  const pop = useSuccessPop(!!success);
  const inactive = disabled || loading || success;
  const fg = variant === 'primary' ? colors.onLime : variant === 'danger' ? colors.danger : colors.white;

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
        style={[styles.base, styles[variant], disabled && styles.disabled]}
      >
        {success ? (
          <Animated.View style={pop}>
            <Icon name="check" color={fg} />
          </Animated.View>
        ) : loading ? (
          <ActivityIndicator color={fg} />
        ) : (
          <View style={styles.row}>
            {arrow === 'back' ? (
              <Animated.View style={arrowStyle}>
                <Icon name="arrow-left" color={fg} size={20} />
              </Animated.View>
            ) : null}
            {icon ? <Icon name={icon} color={fg} size={20} /> : null}
            <Text style={[type.button, { color: fg }]}>{label}</Text>
            {arrow === 'forward' ? (
              <Animated.View style={arrowStyle}>
                <Icon name="arrow-right" color={fg} size={20} />
              </Animated.View>
            ) : null}
          </View>
        )}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: { minHeight: size.control, borderRadius: radius.button, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  primary: { backgroundColor: colors.lime },
  secondary: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.divider },
  danger: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.danger },
  ghost: { backgroundColor: 'transparent', minHeight: size.touch },
  disabled: { opacity: 0.4 },
});
