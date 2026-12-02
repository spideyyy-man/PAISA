import { useEffect } from 'react';
import { StyleSheet, Text, View, type DimensionValue } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import type { TxStatus } from '../../domain/transactions/transaction';
import { Icon, type IconName } from '../icons';
import { useMotionOff } from '../motion';
import { colors, radius, space, type } from '../tokens';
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
      <Text style={[type.body, styles.center]}>{message}</Text>
      {onRetry ? <Button label="Try again" variant="secondary" icon="refresh-cw" onPress={onRetry} style={styles.action} /> : null}
    </View>
  );
}

/** Pulsing placeholder; static under reduced motion. Never a fake "0". */
export function Skeleton({ width = '100%', height = 16, radius: r = radius.badge }: { width?: DimensionValue; height?: number; radius?: number }) {
  const off = useMotionOff();
  const o = useSharedValue(1);
  useEffect(() => {
    o.set(off ? 0.7 : withRepeat(withTiming(0.5, { duration: 600 }), -1, true));
  }, [off, o]);
  const style = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View accessibilityLabel="Loading" style={[{ width, height, borderRadius: r, backgroundColor: colors.card }, style]} />;
}

export function SkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <View style={{ gap: space.md }} accessibilityLabel="Loading">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={styles.skelRow}>
          <Skeleton width={40} height={40} radius={radius.input} />
          <View style={{ flex: 1, gap: 6 }}>
            <Skeleton width="60%" height={14} />
            <Skeleton width="40%" height={12} />
          </View>
          <Skeleton width={70} height={14} />
        </View>
      ))}
    </View>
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
  const s = STATUS[status];
  return (
    <View style={[styles.badge, { borderColor: s.color }]}>
      <Text style={[type.badge, { color: s.color }]}>{s.label}</Text>
    </View>
  );
}

export function Banner({ tone = 'warning', icon = 'triangle-alert', text }: { tone?: 'warning' | 'danger' | 'info'; icon?: IconName; text: string }) {
  const c = tone === 'danger' ? colors.danger : tone === 'info' ? colors.grey : colors.warning;
  return (
    <View style={[styles.banner, { borderColor: c }]} accessibilityRole="alert">
      <Icon name={icon} color={c} size={20} />
      <Text style={[type.body, { flex: 1 }]}>{text}</Text>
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
