import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet, colors, Icon, pressedStyle, size, space, type, useRotation, type IconName } from '../../design-system';
import type { AppStackParams } from './routes';
import { useServices } from '../state/session';
import { useQuery } from '../useQuery';

const TABS: Record<string, { label: string; icon: IconName }> = {
  Home: { label: 'Home', icon: 'home' },
  Pending: { label: 'Pending', icon: 'circle-check' },
  Transactions: { label: 'Transactions', icon: 'list-checks' },
  Accounts: { label: 'Accounts', icon: 'wallet' },
  Analytics: { label: 'Analytics', icon: 'chart-pie' },
};

/** Five items; the centre lime Add opens the Add flow as a modal (NAVIGATION_SPEC §3). Long-press shows shortcuts. */
export function TabBar({ state, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const root = useNavigation<NativeStackNavigationProp<AppStackParams>>();
  const [quick, setQuick] = useState(false);
  const plus = useRotation(quick, 45);
  const services = useServices();
  const { state: waiting } = useQuery(async () => (await services.pending.list()).length, ['transactions', 'accounts', 'settings']);
  const count = waiting.status === 'ready' ? waiting.data : 0;
  // Accounts keeps its tab route (Home opens it) but gives up its button so Pending fits.
  const items = state.routes.filter((r) => r.name !== 'Accounts').map((route) => {
    const focused = state.routes[state.index]?.key === route.key;
    const meta = TABS[route.name]!;
    const badge = route.name === 'Pending' ? count : 0;
    return (
      <Pressable
        key={route.key}
        accessibilityRole="tab"
        accessibilityState={{ selected: focused }}
        accessibilityLabel={badge ? `${meta.label}, ${badge} waiting` : meta.label}
        onPress={() => {
          const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!focused && !event.defaultPrevented) navigation.navigate(route.name);
        }}
        style={({ pressed }) => [styles.item, pressed && pressedStyle]}
      >
        <View>
          <Icon name={meta.icon} color={focused ? colors.lime : colors.grey} />
          {badge ? (
            <View style={styles.badge}>
              <Text style={[type.badge, { color: colors.onLime }]} maxFontSizeMultiplier={1.3}>{badge > 99 ? '99+' : badge}</Text>
            </View>
          ) : null}
        </View>
        <Text style={[type.nav, focused && { color: colors.lime }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} maxFontSizeMultiplier={1.15}>
          {meta.label}
        </Text>
      </Pressable>
    );
  });

  const add = (t?: 'expense' | 'income' | 'transfer') => {
    setQuick(false);
    root.navigate('AddTransaction', t ? { type: t } : undefined);
  };

  return (
    <View style={[styles.bar, { paddingBottom: insets.bottom, height: size.tabBar + insets.bottom }]}>
      {items.slice(0, 2)}
      <View style={styles.item}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add transaction"
          accessibilityHint="Long press for quick options"
          onPress={() => add()}
          onLongPress={() => setQuick(true)}
          style={({ pressed }) => [styles.add, pressed && pressedStyle]}
        >
          <Animated.View style={plus}>
            <Icon name="plus" color={colors.onLime} size={28} />
          </Animated.View>
        </Pressable>
      </View>
      {items.slice(2)}
      <BottomSheet visible={quick} onClose={() => setQuick(false)} title="Add">
        {(['expense', 'income', 'transfer'] as const).map((t) => (
          <Pressable key={t} accessibilityRole="button" onPress={() => add(t)} style={({ pressed }) => [styles.quick, pressed && pressedStyle]}>
            <Icon name={t === 'expense' ? 'arrow-up-right' : t === 'income' ? 'arrow-down-left' : 'arrow-left-right'} color={colors.lime} />
            <Text style={type.bodyMedium}>{t === 'expense' ? 'Expense' : t === 'income' ? 'Income' : 'Transfer'}</Text>
          </Pressable>
        ))}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', backgroundColor: colors.bg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  item: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: size.touch },
  add: { width: size.addButton, height: size.addButton, borderRadius: size.addButton / 2, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center', marginTop: -space.md },
  badge: { position: 'absolute', top: -6, left: 14, minWidth: 18, minHeight: 18, borderRadius: 9, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  quick: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
