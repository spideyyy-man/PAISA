import { memo, useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, type IconName } from '../icons';
import { useMotionOff, useRotation } from '../motion';
import { colors, motion, pressedStyle, radius, size, space, type } from '../tokens';
import { Button } from './Button';

type SheetProps = { visible: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; busy?: boolean };

/** Slide-up sheet with drag-to-dismiss; Android back closes it (DESIGN_SYSTEM §7). Costs nothing while closed. Pass `busy` during a save: nothing closes it then. */
export function BottomSheet(props: SheetProps) {
  const [mounted, setMounted] = useState(props.visible);
  // Mount as soon as it becomes visible (state adjusted during render, not in an effect).
  if (props.visible && !mounted) setMounted(true);
  return mounted ? <SheetBody {...props} setMounted={setMounted} /> : null;
}

function SheetBody({ visible, onClose, title, children, footer, busy, setMounted }: SheetProps & { setMounted: (v: boolean) => void }) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const off = useMotionOff();
  /** 1 is closed, 0 is open. */
  const y = useSharedValue(1);
  /** Travel distance: the sheet's own height once measured. */
  const h = useSharedValue(height);
  const startY = useSharedValue(0);
  /** The finger started the close, so the sheet is already moving. */
  const dragged = useSharedValue(false);

  useEffect(() => {
    if (visible) y.set(off ? 0 : withTiming(0, { duration: motion.sheetIn, easing: Easing.out(Easing.cubic) }));
    else {
      // After a drag, keep moving over the distance left instead of starting again from a standstill.
      const out = dragged.value
        ? { duration: Math.max(80, motion.sheetOut * (1 - y.value)), easing: Easing.out(Easing.cubic) }
        : { duration: motion.sheetOut, easing: Easing.in(Easing.cubic) };
      y.set(withTiming(1, off ? { duration: 0 } : out, (done) => {
        'worklet';
        if (done) scheduleOnRN(setMounted, false);
      }));
    }
  }, [visible, off, y, dragged, setMounted]);

  const close = () => {
    if (!busy) onClose();
  };

  const pan = usePanGesture({
    onActivate: () => {
      'worklet';
      startY.set(y.value);
      dragged.set(false);
    },
    onUpdate: (e) => {
      'worklet';
      y.set(Math.max(0, startY.value + e.translationY / h.value));
    },
    onDeactivate: (e) => {
      'worklet';
      if (!busy && (e.translationY > 120 || e.velocityY > 800)) {
        dragged.set(true);
        scheduleOnRN(onClose);
      } else y.set(off ? 0 : withTiming(0, { duration: motion.reveal }));
    },
  });

  const sheet = useAnimatedStyle(() => ({ transform: [{ translateY: y.value * h.value }] }));
  const backdrop = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, y.value) }));

  return (
    <Modal transparent visible onRequestClose={close} statusBarTranslucent navigationBarTranslucent animationType="none">
      <GestureHandlerRootView style={styles.flex} pointerEvents={visible ? 'auto' : 'none'}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, backdrop]}>
          {/* Touch only: screen readers use the X or Back, and should hear the title first. */}
          <Pressable accessible={false} importantForAccessibility="no" style={styles.flex} onPress={close} />
        </Animated.View>
        <KeyboardAvoidingView behavior="padding" style={styles.avoider} pointerEvents="box-none">
        <Animated.View
          onLayout={(e) => h.set(e.nativeEvent.layout.height)}
          style={[styles.sheet, { maxHeight: height * 0.88, paddingBottom: insets.bottom + space.lg }, sheet]}
          accessibilityViewIsModal
        >
          <SheetContent visible={visible} onClose={close} title={title} footer={footer} busy={busy} pan={pan}>
            {children}
          </SheetContent>
        </Animated.View>
        </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

/** Stops updating once the sheet is closing, so it does not empty or change title while it slides away. */
const SheetContent = memo(
  function SheetContent({ onClose, title, children, footer, busy, pan }: SheetProps & { pan: ReturnType<typeof usePanGesture> }) {
    return (
      <>
        <GestureDetector gesture={pan}>
          <View style={styles.grab}>
            <View style={styles.handle} />
            <View style={styles.sheetHeader}>
              <Text style={[type.section, styles.flex]} accessibilityRole="header">
                {title}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Close ${title}`} disabled={busy} onPress={onClose} style={({ pressed }) => [styles.close, pressed && pressedStyle]}>
                <Icon name="x" color={colors.grey} />
              </Pressable>
            </View>
          </View>
        </GestureDetector>
        <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
        {footer ? <View style={styles.sheetFooter}>{footer}</View> : null}
      </>
    );
  },
  (_prev, next) => !next.visible,
);

/** `onDismiss` is what Android Back does; it defaults to the cancel button. Neither works while `loading`. */
export function Dialog({
  visible, title, body, confirmLabel, onConfirm, onCancel, onDismiss = onCancel, cancelLabel = 'Cancel', destructive, loading, children,
}: {
  visible: boolean; title: string; body?: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void; onDismiss?: () => void; cancelLabel?: string;
  destructive?: boolean; loading?: boolean; children?: ReactNode;
}) {
  const off = useMotionOff();
  const stacked = useWindowDimensions().fontScale > 1.3;
  const button = stacked ? undefined : styles.flex;
  return (
    <Modal
      transparent
      visible={visible}
      onRequestClose={() => {
        if (!loading) onDismiss();
      }}
      statusBarTranslucent
      animationType={off ? 'none' : 'fade'}
    >
      <View style={[styles.flex, styles.backdrop, styles.dialogWrap]}>
        <View style={styles.dialog} accessibilityViewIsModal accessibilityRole="alert">
          <ScrollView style={styles.dialogScroll} contentContainerStyle={styles.dialogBody} keyboardShouldPersistTaps="handled">
            <Text style={type.section} accessibilityRole="header">{title}</Text>
            {body ? <Text style={[type.body, { color: colors.grey }]}>{body}</Text> : null}
            {children}
          </ScrollView>
          <View style={[styles.dialogActions, stacked && styles.dialogStacked]}>
            <Button label={cancelLabel} variant="secondary" onPress={onCancel} disabled={loading} style={button} />
            <Button label={confirmLabel} variant={destructive ? 'danger' : 'primary'} onPress={onConfirm} loading={loading} style={button} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

export type SelectOption<T extends string> = { value: T; label: string; detail?: string; icon?: IconName; disabled?: boolean; disabledReason?: string };

/** Dropdown look; opens a bottom-sheet list (no tiny popovers on Android). `spokenLabel` replaces the label for screen readers, when a page repeats it. */
export function SelectField<T extends string>({
  label, spokenLabel = label, value, options, onChange, placeholder = 'Choose', error,
}: { label: string; spokenLabel?: string; value: T | null; options: SelectOption<T>[]; onChange: (v: T) => void; placeholder?: string; error?: string | null }) {
  const [open, setOpen] = useState(false);
  const chevron = useRotation(open, 180);
  const selected = options.find((o) => o.value === value);
  return (
    <View style={{ gap: space.sm }}>
      <Text style={type.captionMedium}>{label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${spokenLabel}: ${selected?.label ?? (value ? placeholder : 'not selected')}`}
        accessibilityHint={error ?? undefined}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.select, !!error && { borderColor: colors.danger }, pressed && pressedStyle]}
      >
        {selected?.icon ? <Icon name={selected.icon} color={colors.grey} size={20} /> : null}
        <Text style={[type.bodyMedium, styles.flex, !selected && { color: colors.grey }]} numberOfLines={2}>
          {selected?.label ?? placeholder}
        </Text>
        <Animated.View style={chevron}>
          <Icon name="chevron-down" color={colors.grey} size={20} />
        </Animated.View>
      </Pressable>
      {error ? <Text style={[type.caption, { color: colors.danger }]} accessibilityLiveRegion="polite">{error}</Text> : null}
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
            style={({ pressed }) => [styles.option, pressed && pressedStyle]}
          >
            {o.icon ? (
              <View style={styles.optionIcon}>
                <Icon name={o.icon} color={o.disabled ? colors.disabled : o.value === value ? colors.lime : colors.grey} size={20} />
              </View>
            ) : null}
            <View style={styles.flex}>
              <Text style={[type.bodyMedium, o.value === value && { color: colors.lime }, o.disabled && { color: colors.grey }]}>{o.label}</Text>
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
  sheet: { flexShrink: 1, backgroundColor: colors.card, borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card, borderTopWidth: 1, borderColor: colors.divider },
  grab: { paddingTop: space.sm, paddingHorizontal: space.xl },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.outline, marginBottom: space.md },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingBottom: space.md },
  /** Full 48dp target; the margins keep the header as tall as its title. */
  close: { width: size.touch, height: size.touch, marginVertical: -space.md, marginRight: -space.md, alignItems: 'center', justifyContent: 'center' },
  sheetBody: { paddingHorizontal: space.xl, gap: space.md, paddingBottom: space.lg },
  sheetFooter: { paddingHorizontal: space.xl, paddingTop: space.sm, gap: space.sm },
  dialogWrap: { justifyContent: 'center', padding: space.xl },
  dialog: { backgroundColor: colors.card, borderRadius: radius.card, padding: space.xl, gap: space.md, maxHeight: '88%' },
  dialogScroll: { flexGrow: 0, flexShrink: 1 },
  dialogBody: { gap: space.md },
  dialogActions: { flexDirection: 'row', gap: space.md, marginTop: space.sm },
  dialogStacked: { flexDirection: 'column-reverse' },
  select: { minHeight: size.control, borderRadius: radius.input, backgroundColor: colors.input, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm, borderWidth: 1.5, borderColor: colors.outline },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 56 },
  optionIcon: { width: 40, height: 40, borderRadius: radius.input, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center' },
});
