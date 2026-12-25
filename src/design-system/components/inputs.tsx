import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import Animated from 'react-native-reanimated';
import { Icon } from '../icons';
import { useShake } from '../motion';
import { colors, fonts, pressedStyle, radius, size, space, type } from '../tokens';
import { amountEcho } from './money';

export type TextFieldProps = Omit<TextInputProps, 'style'> & {
  label: string;
  /** Spoken instead of `label` when several fields share one, e.g. "Amount paid to Swiggy". */
  spokenLabel?: string;
  error?: string | null;
  helper?: string;
  prefix?: string;
  /** Adds an eye toggle (PasswordField behaviour). */
  secure?: boolean;
  inputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
};

/** Label above, 54dp field, lime focus border, error text below (DESIGN_SYSTEM §1.4, §7). */
export function TextField({ label, spokenLabel, error, helper, prefix, secure, editable = true, inputRef, ...rest }: TextFieldProps) {
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(true);
  const localRef = useRef<ComponentRef<typeof TextInput>>(null);
  const input = inputRef ?? localRef;
  const { style: shakeStyle, shake } = useShake();

  useEffect(() => {
    if (error) shake();
    // shake only when a new error appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  return (
    <View style={styles.wrap}>
      <Text style={type.captionMedium}>{label}</Text>
      {/* The whole box focuses the input, including its prefix and padding. */}
      <Animated.View onStartShouldSetResponder={() => editable} onResponderRelease={() => input.current?.focus()} style={[styles.field, focused && styles.focused, !!error && styles.errored, !editable && styles.readOnly, shakeStyle]}>
        {prefix ? <Text style={[type.body, styles.prefix]}>{prefix}</Text> : null}
        <TextInput
          ref={input}
          {...rest}
          accessibilityLabel={spokenLabel ?? label}
          accessibilityHint={error ?? helper}
          placeholderTextColor={colors.grey}
          selectionColor={colors.lime}
          cursorColor={colors.lime}
          editable={editable}
          secureTextEntry={secure && hidden}
          onFocus={(e) => {
            setFocused(true);
            rest.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            rest.onBlur?.(e);
          }}
          style={[styles.input, rest.multiline && styles.multiline]}
        />
        {secure ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
            onPress={() => setHidden((h) => !h)}
            hitSlop={8}
            style={({ pressed }) => [styles.eye, pressed && pressedStyle]}
          >
            <Icon name={hidden ? 'eye' : 'eye-off'} color={colors.grey} size={20} />
          </Pressable>
        ) : null}
      </Animated.View>
      {error ? (
        <Text style={[type.caption, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : helper ? (
        <Text style={type.caption}>{helper}</Text>
      ) : null}
    </View>
  );
}

/** Large ₹ entry. Holds text; callers parse with parsePaise (no floats). */
export function AmountInput({ value, onChangeText, error, label = 'Amount', autoFocus }: { value: string; onChangeText: (v: string) => void; error?: string | null; label?: string; autoFocus?: boolean }) {
  const [focused, setFocused] = useState(false);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const { style: shakeStyle, shake } = useShake();
  const echo = error ? null : amountEcho(value, { allowNegative: false });
  useEffect(() => {
    if (error) shake();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  return (
    <View style={styles.amountWrap}>
      <Text style={type.captionMedium}>{label}</Text>
      <Animated.View onStartShouldSetResponder={() => true} onResponderRelease={() => input.current?.focus()} style={[styles.amountRow, focused && styles.focused, !!error && styles.errored, shakeStyle]}>
        <Text style={[type.money, { color: colors.grey }]}>₹</Text>
        <TextInput
          ref={input}
          accessibilityLabel={label}
          accessibilityHint={error ?? 'Enter the amount in rupees'}
          value={value}
          onChangeText={(t) => onChangeText(t.replace(/[^0-9.,]/g, ''))}
          keyboardType="decimal-pad"
          placeholder="0"
          placeholderTextColor={colors.grey}
          selectionColor={colors.lime}
          cursorColor={colors.lime}
          autoFocus={autoFocus}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[type.money, styles.amountInput]}
          maxLength={18}
        />
      </Animated.View>
      {error ? (
        <Text style={[type.caption, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : echo ? (
        <Text style={type.caption} accessibilityLiveRegion="polite">
          {echo}
        </Text>
      ) : null}
    </View>
  );
}

/** Search field with a clear button; parent debounces via its own effect. */
export function SearchField({ value, onChangeText, placeholder = 'Search', onClose }: { value: string; onChangeText: (v: string) => void; placeholder?: string; onClose?: () => void }) {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  return (
    <View onStartShouldSetResponder={() => true} onResponderRelease={() => input.current?.focus()} style={[styles.field, styles.search]}>
      <Icon name="search" color={colors.grey} size={20} />
      <TextInput
        ref={input}
        accessibilityLabel={placeholder}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.grey}
        selectionColor={colors.lime}
        cursorColor={colors.lime}
        autoFocus
        returnKeyType="search"
        style={styles.input}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={value ? 'Clear search' : 'Close search'}
        style={({ pressed }) => [styles.eye, pressed && pressedStyle]}
        onPress={() => (value ? onChangeText('') : onClose?.())}
      >
        <Icon name="x" color={colors.grey} size={20} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm },
  field: {
    minHeight: size.control,
    borderRadius: radius.input,
    backgroundColor: colors.input,
    borderWidth: 1.5,
    borderColor: colors.outline,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  focused: { borderColor: colors.lime },
  errored: { borderColor: colors.danger },
  readOnly: { opacity: 0.6 },
  prefix: { color: colors.grey },
  // Fills the box between its two borders, so a tap anywhere in it lands on the input.
  input: { flex: 1, alignSelf: 'stretch', minHeight: size.control - 3, color: colors.white, fontFamily: fonts.medium, fontSize: 15, paddingVertical: 0 },
  multiline: { paddingVertical: space.md, lineHeight: 22, textAlignVertical: 'top' },
  eye: { width: size.touch, height: size.touch, alignItems: 'center', justifyContent: 'center', marginRight: -space.md },
  amountWrap: { gap: space.xs },
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderBottomWidth: 1.5, borderColor: colors.outline },
  amountInput: { flex: 1, paddingVertical: space.sm },
  search: { flex: 1 },
});
