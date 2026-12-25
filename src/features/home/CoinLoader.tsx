import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming } from 'react-native-reanimated';
import { colors, Icon, space, type, useMotionOff } from '../../design-system';

function Coin({ delay, x }: { delay: number; x: number }) {
  const y = useSharedValue(0);
  useEffect(() => {
    y.set(withDelay(delay, withRepeat(withTiming(1, { duration: 900, easing: Easing.in(Easing.quad) }), -1, false)));
  }, [delay, y]);
  const style = useAnimatedStyle(() => ({ opacity: 1 - y.value * 0.6, transform: [{ translateX: x }, { translateY: -60 + y.value * 60 }, { scale: 1 - y.value * 0.3 }] }));
  return <Animated.View style={[styles.coin, style]} />;
}

/**
 * Decorative first-load animation (P-17): coins fall into a wallet. It shows no numbers and claims no
 * processing; the caption says only that data is loading (brief Part 13, page 1).
 */
export function CoinLoader() {
  const off = useMotionOff();
  const o = useSharedValue(0);
  useEffect(() => {
    // A quick local read finishes before this shows, so the loader does not flash.
    o.set(withDelay(250, withTiming(1, { duration: off ? 0 : 100 })));
  }, [off, o]);
  const fade = useAnimatedStyle(() => ({ opacity: o.value }));
  return (
    <Animated.View style={[styles.wrap, fade]} accessible accessibilityLabel="Loading your data" accessibilityRole="progressbar">
      <View style={styles.stage}>
        {off ? null : [0, 300, 600].map((d, i) => <Coin key={d} delay={d} x={(i - 1) * 18} />)}
        <Icon name="wallet" color={colors.lime} size={44} />
      </View>
      <Text style={type.caption}>Loading your data…</Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: space.md, paddingVertical: space.x4 },
  stage: { height: 96, width: 120, alignItems: 'center', justifyContent: 'flex-end' },
  coin: { position: 'absolute', top: 30, width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: colors.lime },
});
