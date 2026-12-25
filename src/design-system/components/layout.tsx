import { memo, useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Defs, Line, RadialGradient, Rect, Stop } from 'react-native-svg';
import { Icon, type IconName } from '../icons';
import { usePressScale } from '../motion';
import { colors, pagePadding, pressedStyle, radius, size, space, type } from '../tokens';
import { SwitchTrack } from './selection';

/** Grid at 6% white, a few arcs top-right, one faint lime glow (DESIGN_SYSTEM §4). Rendered once, memoised. */
export const GeometricBackground = memo(function GeometricBackground() {
  const w = 420;
  const h = 900;
  const lines = [];
  for (let x = 0; x <= w; x += 48) lines.push(<Line key={`v${x}`} x1={x} y1={0} x2={x} y2={h} stroke="#FFFFFF" strokeOpacity={0.04} strokeWidth={1} />);
  for (let y = 0; y <= h; y += 48) lines.push(<Line key={`h${y}`} x1={0} y1={y} x2={w} y2={y} stroke="#FFFFFF" strokeOpacity={0.04} strokeWidth={1} />);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants">
      <Svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMin slice">
        <Defs>
          <RadialGradient id="glow" cx="85%" cy="8%" r="60%">
            <Stop offset="0" stopColor={colors.lime} stopOpacity={0.1} />
            <Stop offset="1" stopColor={colors.lime} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={0} y={0} width={w} height={h} fill="url(#glow)" />
        {lines}
        <Circle cx={w - 20} cy={40} r={120} stroke="#FFFFFF" strokeOpacity={0.07} fill="none" />
        <Circle cx={w - 20} cy={40} r={180} stroke="#FFFFFF" strokeOpacity={0.05} fill="none" />
        <Line x1={w - 260} y1={0} x2={w} y2={260} stroke={colors.lime} strokeOpacity={0.12} strokeWidth={1} />
      </Svg>
    </View>
  );
});

type ScreenProps = {
  children: ReactNode;
  scroll?: boolean;
  background?: boolean;
  footer?: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Extra bottom space when the tab bar overlays the screen. */
  tabBarSpace?: boolean;
  contentStyle?: ViewStyle;
  scrollRef?: RefObject<ComponentRef<typeof ScrollView> | null>;
};

/** Safe-area aware page with 24dp horizontal padding, keyboard avoidance, Android Back keyboard-first dismissal, and an optional sticky footer. */
export function Screen({ children, scroll = true, background, footer, onRefresh, refreshing = false, tabBarSpace, contentStyle, scrollRef }: ScreenProps) {
  const insets = useSafeAreaInsets();
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const internalScrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const activeScrollRef = scrollRef ?? internalScrollRef;

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (!keyboardVisible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      Keyboard.dismiss();
      return true;
    });
    return () => sub.remove();
  }, [keyboardVisible]);

  const bottom = (tabBarSpace ? size.tabBar + space.xl : space.xl) + (footer ? 0 : insets.bottom);
  const content = [styles.content, { paddingTop: space.sm, paddingBottom: bottom }, contentStyle];
  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      {background ? <GeometricBackground /> : null}
      {scroll ? (
        <ScrollView
          ref={activeScrollRef}
          style={{ marginTop: insets.top }}
          contentContainerStyle={content}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
          refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.lime} colors={[colors.onLime]} progressBackgroundColor={colors.lime} /> : undefined}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[content, styles.flex, { marginTop: insets.top }]}>{children}</View>
      )}
      {footer ? <View style={[styles.footer, { paddingBottom: (keyboardVisible ? space.md : insets.bottom + space.lg) }]}>{footer}</View> : null}
    </KeyboardAvoidingView>
  );
}

export function ScreenHeader({ title, onBack, right, subtitle }: { title: string; onBack?: () => void; right?: ReactNode; subtitle?: string }) {
  return (
    <View style={styles.header}>
      {onBack ? <IconButton icon="arrow-left" label="Back" onPress={onBack} /> : null}
      <View style={styles.flex}>
        <Text style={onBack ? type.section : type.page} accessibilityRole="header" numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? <Text style={type.caption}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

export function SectionHeader({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={styles.section}>
      <Text style={[type.section, styles.flex]} accessibilityRole="header">
        {title}
      </Text>
      {action && onAction ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${action}: ${title}`} onPress={onAction} hitSlop={14} style={({ pressed }) => pressed && pressedStyle}>
          <Text style={[type.bodyMedium, { color: colors.lime }]}>{action} ›</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** `badgeWord` finishes the spoken count: "Notifications, 2 new", "Filters, 2 active". */
export function IconButton({ icon, label, onPress, badge, badgeWord = 'new', color = colors.white, disabled }: { icon: IconName; label: string; onPress: () => void; badge?: number; badgeWord?: string; color?: string; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label}, ${badge} ${badgeWord}` : label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, pressed && pressedStyle]}
      hitSlop={4}
    >
      <Icon name={icon} color={disabled ? colors.disabled : color} />
      {badge ? (
        <View style={styles.badge}>
          <Text style={[type.badge, { color: colors.onLime }]} maxFontSizeMultiplier={1.3}>{badge > 9 ? '9+' : badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

export function Card({ children, onPress, style, accessibilityLabel }: { children: ReactNode; onPress?: () => void; style?: ViewStyle; accessibilityLabel?: string }) {
  const press = usePressScale(0.98);
  if (!onPress) return <View style={[styles.card, style]}>{children}</View>;
  // The press wrapper is the flex child, so it has to carry the card's share of the row.
  return (
    <Animated.View style={[press.style, style?.flex ? { flex: style.flex } : null]}>
      <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress} onPressIn={press.onPressIn} onPressOut={press.onPressOut} style={({ pressed }) => [styles.card, style, pressed && pressedStyle]}>
        {children}
      </Pressable>
    </Animated.View>
  );
}

type ListRowProps = {
  icon?: IconName;
  iconColor?: string;
  title: string;
  detail?: string;
  onPress?: () => void;
  right?: ReactNode;
  tone?: 'danger';
  /** Makes the whole row one switch; replaces `onPress` and `right`. */
  toggle?: { value: boolean; onChange: (v: boolean) => void };
};

/** A tappable settings/list row with icon, title, optional detail and chevron. */
export function ListRow({ icon, iconColor = colors.grey, title, detail, onPress, right, tone, toggle }: ListRowProps) {
  const color = tone === 'danger' ? colors.danger : colors.white;
  const body = (
    <>
      {icon ? (
        <View style={styles.rowIcon}>
          <Icon name={icon} color={tone === 'danger' ? colors.danger : iconColor} size={20} />
        </View>
      ) : null}
      <View style={styles.flex}>
        <Text style={[type.bodyMedium, { color }]}>{title}</Text>
        {detail ? <Text style={type.caption}>{detail}</Text> : null}
      </View>
      {toggle ? <SwitchTrack value={toggle.value} /> : right ? <View style={styles.rowRight}>{right}</View> : onPress ? <Icon name="chevron-right" color={colors.grey} size={20} /> : null}
    </>
  );
  if (toggle) {
    return (
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel={title}
        accessibilityHint={detail}
        accessibilityState={{ checked: toggle.value }}
        onPress={() => toggle.onChange(!toggle.value)}
        style={({ pressed }) => [styles.listRow, pressed && pressedStyle]}
      >
        {body}
      </Pressable>
    );
  }
  return onPress ? (
    <Pressable accessibilityRole="button" accessibilityLabel={right ? undefined : detail ? `${title}. ${detail}` : title} onPress={onPress} style={({ pressed }) => [styles.listRow, pressed && pressedStyle]}>
      {body}
    </Pressable>
  ) : (
    <View style={styles.listRow} accessible accessibilityLabel={right ? undefined : detail ? `${title}. ${detail}` : title}>
      {body}
    </View>
  );
}

export const Gap = ({ h = space.xl }: { h?: number }) => <View style={{ height: h }} />;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  content: { paddingHorizontal: pagePadding, gap: space.lg },
  footer: { paddingHorizontal: pagePadding, paddingTop: space.md, backgroundColor: colors.bg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider, gap: space.sm },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 56 },
  section: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.sm },
  iconButton: { width: size.touch, height: size.touch, alignItems: 'center', justifyContent: 'center', borderRadius: size.touch / 2 },
  badge: { position: 'absolute', top: 6, right: 4, minWidth: 18, minHeight: 18, borderRadius: 9, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  card: { backgroundColor: colors.card, borderRadius: radius.card, padding: space.lg },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 60, paddingVertical: space.sm },
  rowRight: { maxWidth: '50%', flexShrink: 0, alignItems: 'flex-end' },
  rowIcon: { width: 40, height: 40, borderRadius: radius.input, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
});
