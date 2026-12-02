import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet, colors, Icon, size, space, type, useRotation, type IconName } from '../../design-system';
import type { AppStackParams } from './routes';

const TABS: Record<string, { label: string; icon: IconName }> = {
  Home: { label: 'Home', icon: 'home' },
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
  const items = state.routes.map((route, index) => {
    const focused = state.index === index;
    const meta = TABS[route.name]!;
    return (
      <Pressable
        key={route.key}
        accessibilityRole="tab"
        accessibilityState={{ selected: focused }}
        accessibilityLabel={meta.label}
        onPress={() => {
          const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!focused && !event.defaultPrevented) navigation.navigate(route.name);
        }}
        style={styles.item}
      >
        <Icon name={meta.icon} color={focused ? colors.lime : colors.grey} />
        <Text style={[type.nav, focused && { color: colors.lime }]} numberOfLines={1}>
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
          style={styles.add}
        >
          <Animated.View style={plus}>
            <Icon name="plus" color={colors.onLime} size={28} />
          </Animated.View>
        </Pressable>
      </View>
      {items.slice(2)}
      <BottomSheet visible={quick} onClose={() => setQuick(false)} title="Add">
        {(['expense', 'income', 'transfer'] as const).map((t) => (
          <Pressable key={t} accessibilityRole="button" onPress={() => add(t)} style={styles.quick}>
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
  quick: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
});
