import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View, type DimensionValue } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import type { TxStatus } from '../../domain/transactions/transaction';
import { Icon, type IconName } from '../icons';
import { useMotionOff } from '../motion';
import { colors, pressedStyle, radius, space, type } from '../tokens';
import { Button } from './Button';

export function EmptyState({ icon, title, body, action, onAction }: { icon: IconName; title: string; body: string; action?: string; onAction?: () => void }) {
  return (
    <View style={styles.state} accessibilityRole="summary">
      <View style={styles.ring}>
        <Icon name={icon} color={colors.lime} size={28} />
      </View>
      <Text style={[type.cardTitle, styles.center]}>{title}</Text>
      <Text style={[type.body, styles.center, { color: colors.grey }]}>{body}</Text>
      {action && onAction ? <Button label={action} onPress={onAction} style={styles.action} /> : null}
    </View>
  );
}

/** Plain-language failure with retry; never a stack trace. */
export function ErrorState({ message = 'Something went wrong while loading this.', onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <View style={styles.state} accessibilityRole="alert">
      <View style={[styles.ring, { borderColor: colors.danger }]}>
        <Icon name="circle-alert" color={colors.danger} size={28} />
      </View>
      <Text style={[type.body, styles.center]} accessibilityLiveRegion="polite">{message}</Text>
      {onRetry ? <Button label="Try again" variant="secondary" icon="refresh-cw" onPress={onRetry} style={styles.action} /> : null}
    </View>
  );
}

function usePulse() {
  const off = useMotionOff();
  const o = useSharedValue(1);
  useEffect(() => {
    o.set(off ? 0.7 : withRepeat(withTiming(0.5, { duration: 600 }), -1, true));
  }, [off, o]);
  return useAnimatedStyle(() => ({ opacity: o.value }));
}

const block = (width: DimensionValue, height: number, r: number = radius.badge) => ({ width, height, borderRadius: r, backgroundColor: colors.elevated });

/** Pulsing placeholder; static under reduced motion. Never a fake "0". */
export function Skeleton({ width = '100%', height = 16, radius: r }: { width?: DimensionValue; height?: number; radius?: number }) {
  const pulse = usePulse();
  return <Animated.View style={[block(width, height, r), pulse]} />;
}

export function SkeletonRows({ count = 5 }: { count?: number }) {
  const pulse = usePulse();
  return (
    <Animated.View style={[{ gap: space.md }, pulse]} accessible accessibilityRole="progressbar" accessibilityLabel="Loading">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.skelRow}>
          <View style={block(40, 40, radius.input)} />
          <View style={{ flex: 1, gap: 6 }}>
            <View style={block('60%', 14)} />
            <View style={block('40%', 12)} />
          </View>
          <View style={block(70, 14)} />
        </View>
      ))}
    </Animated.View>
  );
}

const STATUS: Record<Exclude<TxStatus, 'completed'>, { label: string; color: string }> = {
  pending: { label: 'Pending', color: colors.warning },
  failed: { label: 'Failed', color: colors.danger },
  reversed: { label: 'Reversed', color: colors.grey },
  unknown: { label: 'Unknown', color: colors.grey },
};

export function StatusBadge({ status }: { status: TxStatus }) {
  if (status === 'completed') return null;
  return <Badge {...STATUS[status]} />;
}

export function Badge({ label, color }: { label: string; color: string }) {
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <Text style={[type.badge, { color }]}>{label}</Text>
    </View>
  );
}

const BANNER_COLOR = { warning: colors.warning, danger: colors.danger, info: colors.grey, success: colors.lime } as const;

/** With `onPress` the banner itself is the button; never wrap one in a Pressable, or a screen reader stops on it twice. */
export function Banner({
  tone = 'warning', icon = tone === 'success' ? 'circle-check' : 'triangle-alert', text, spokenText = text, hint, onPress,
}: { tone?: keyof typeof BANNER_COLOR; icon?: IconName; text: string; spokenText?: string; hint?: string; onPress?: () => void }) {
  const c = BANNER_COLOR[tone];
  const look = [styles.banner, { borderColor: c }];
  const live = tone === 'danger' ? 'assertive' : tone === 'success' ? 'polite' : 'none';
  const content = (
    <>
      <Icon name={icon} color={c} size={20} />
      <Text style={[type.body, { flex: 1 }]}>{text}</Text>
    </>
  );
  return onPress ? (
    <Pressable accessibilityRole="button" accessibilityLabel={spokenText} accessibilityHint={hint} accessibilityLiveRegion={live} onPress={onPress} style={({ pressed }) => [look, pressed && pressedStyle]}>
      {content}
    </Pressable>
  ) : (
    <View style={look} accessible accessibilityRole="alert" accessibilityLabel={spokenText} accessibilityLiveRegion={live}>
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  state: { alignItems: 'center', gap: space.md, paddingVertical: space.x3, paddingHorizontal: space.lg },
  ring: { width: 64, height: 64, borderRadius: 32, borderWidth: 1.5, borderColor: colors.lime, alignItems: 'center', justifyContent: 'center', marginBottom: space.xs },
  center: { textAlign: 'center' },
  action: { alignSelf: 'stretch', marginTop: space.sm },
  skelRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  badge: { borderWidth: 1, borderRadius: radius.badge, paddingHorizontal: 6, paddingVertical: 2, alignSelf: 'flex-start' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: radius.card, borderWidth: 1, backgroundColor: colors.card },
});
