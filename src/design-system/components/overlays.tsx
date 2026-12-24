import { useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, type IconName } from '../icons';
import { useMotionOff, useRotation } from '../motion';
import { colors, motion, radius, size, space, type } from '../tokens';
import { Button } from './Button';

/** Slide-up sheet with drag-to-dismiss; Android back closes it (DESIGN_SYSTEM §7). */
export function BottomSheet({ visible, onClose, title, children, footer }: { visible: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const off = useMotionOff();
  const y = useSharedValue(height);
  const [mounted, setMounted] = useState(visible);
  // Mount as soon as it becomes visible (state adjusted during render, not in an effect).
  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    if (visible) y.set(off ? 0 : withTiming(0, { duration: motion.page, easing: Easing.out(Easing.cubic) }));
    else y.set(withTiming(height, { duration: off ? 0 : motion.reveal }, (done) => {
      'worklet';
      if (done) scheduleOnRN(setMounted, false);
    }));
  }, [visible, off, height, y]);

  const pan = usePanGesture({
    onUpdate: (e) => {
      'worklet';
      y.set(Math.max(0, e.translationY));
    },
    onDeactivate: (e) => {
      'worklet';
      if (e.translationY > 120 || e.velocityY > 800) scheduleOnRN(onClose);
      else y.set(withTiming(0, { duration: motion.reveal }));
    },
  });

  const sheet = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  const backdrop = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, y.value / height) }));

  if (!mounted) return null;
  return (
    <Modal transparent visible onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent animationType="none">
      <GestureHandlerRootView style={styles.flex}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdrop]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close" style={styles.flex} onPress={onClose} />
        </Animated.View>
        <KeyboardAvoidingView behavior="padding" style={styles.avoider} pointerEvents="box-none">
        <Animated.View style={[styles.sheet, { maxHeight: height * 0.88, paddingBottom: insets.bottom + space.lg }, sheet]} accessibilityViewIsModal>
          <GestureDetector gesture={pan}>
            <View style={styles.grab}>
              <View style={styles.handle} />
              <View style={styles.sheetHeader}>
                <Text style={type.section} accessibilityRole="header">
                  {title}
                </Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={12}>
                  <Icon name="x" color={colors.grey} />
                </Pressable>
              </View>
            </View>
          </GestureDetector>
          <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={styles.sheetFooter}>{footer}</View> : null}
        </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

export function Dialog({
  visible, title, body, confirmLabel, onConfirm, onCancel, cancelLabel = 'Cancel', destructive, loading, children,
}: {
  visible: boolean; title: string; body?: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void; cancelLabel?: string;
  destructive?: boolean; loading?: boolean; children?: ReactNode;
}) {
  return (
    <Modal transparent visible={visible} onRequestClose={onCancel} statusBarTranslucent animationType="fade">
      <View style={[styles.flex, styles.backdrop, styles.dialogWrap]}>
        <View style={styles.dialog} accessibilityViewIsModal accessibilityRole="alert">
          <Text style={type.section}>{title}</Text>
          {body ? <Text style={[type.body, { color: colors.grey }]}>{body}</Text> : null}
          {children}
          <View style={styles.dialogActions}>
            <Button label={cancelLabel} variant="secondary" onPress={onCancel} style={styles.flex} />
            <Button label={confirmLabel} variant={destructive ? 'danger' : 'primary'} onPress={onConfirm} loading={loading} style={styles.flex} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export type SelectOption<T extends string> = { value: T; label: string; detail?: string; icon?: IconName; disabled?: boolean; disabledReason?: string };

/** Dropdown look; opens a bottom-sheet list (no tiny popovers on Android). */
export function SelectField<T extends string>({
  label, value, options, onChange, placeholder = 'Choose', error,
}: { label: string; value: T | null; options: SelectOption<T>[]; onChange: (v: T) => void; placeholder?: string; error?: string | null }) {
  const [open, setOpen] = useState(false);
  const chevron = useRotation(open, 180);
  const selected = options.find((o) => o.value === value);
  return (
    <View style={{ gap: space.sm }}>
      <Text style={type.captionMedium}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${selected?.label ?? 'not selected'}`}
        accessibilityHint={error ?? undefined}
        onPress={() => setOpen(true)}
        style={[styles.select, !!error && { borderColor: colors.danger }]}
      >
        {selected?.icon ? <Icon name={selected.icon} color={colors.grey} size={20} /> : null}
        <Text style={[type.bodyMedium, styles.flex, !selected && { color: colors.grey }]} numberOfLines={1}>
          {selected?.label ?? placeholder}
        </Text>
        <Animated.View style={chevron}>
          <Icon name="chevron-down" color={colors.grey} size={20} />
        </Animated.View>
      </Pressable>
      {error ? <Text style={[type.caption, { color: colors.danger }]}>{error}</Text> : null}
      <BottomSheet visible={open} onClose={() => setOpen(false)} title={label}>
        {options.length === 0 ? <Text style={[type.body, { color: colors.grey }]}>Nothing to choose yet.</Text> : null}
        {options.map((o) => (
          <Pressable
            key={o.value}
            accessibilityRole="button"
            accessibilityState={{ selected: o.value === value, disabled: o.disabled }}
            accessibilityLabel={o.disabled && o.disabledReason ? `${o.label}, unavailable: ${o.disabledReason}` : o.label}
            disabled={o.disabled}
            onPress={() => {
              onChange(o.value);
              setOpen(false);
            }}
            style={[styles.option, o.disabled && { opacity: 0.4 }]}
          >
            {o.icon ? (
              <View style={styles.optionIcon}>
                <Icon name={o.icon} color={o.value === value ? colors.lime : colors.grey} size={20} />
              </View>
            ) : null}
            <View style={styles.flex}>
              <Text style={[type.bodyMedium, o.value === value && { color: colors.lime }]}>{o.label}</Text>
              {o.disabled && o.disabledReason ? <Text style={type.caption}>{o.disabledReason}</Text> : o.detail ? <Text style={type.caption}>{o.detail}</Text> : null}
            </View>
            {o.value === value ? <Icon name="check" color={colors.lime} size={20} /> : null}
          </Pressable>
        ))}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { backgroundColor: colors.backdrop },
  avoider: { flex: 1, justifyContent: 'flex-end' },
  sheet: { flexShrink: 1, backgroundColor: colors.bg, borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card, borderTopWidth: 1, borderColor: colors.divider },
  grab: { paddingTop: space.sm, paddingHorizontal: space.xl },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.divider, marginBottom: space.md },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: space.md },
  sheetBody: { paddingHorizontal: space.xl, gap: space.md, paddingBottom: space.lg },
  sheetFooter: { paddingHorizontal: space.xl, paddingTop: space.sm, gap: space.sm },
  dialogWrap: { justifyContent: 'center', padding: space.xl },
  dialog: { backgroundColor: colors.card, borderRadius: radius.card, padding: space.xl, gap: space.md },
  dialogActions: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  select: { minHeight: size.control, borderRadius: radius.input, backgroundColor: colors.input, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, borderWidth: 1.5, borderColor: colors.outline },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
  optionIcon: { width: 40, height: 40, borderRadius: radius.input, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
});
