import { useEffect, useState, type ComponentRef, type RefObject } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import Animated from 'react-native-reanimated';
import { Icon } from '../icons';
import { useShake } from '../motion';
import { colors, fonts, radius, size, space, type } from '../tokens';

export type TextFieldProps = Omit<TextInputProps, 'style'> & {
  label: string;
  error?: string | null;
  helper?: string;
  prefix?: string;
  /** Adds an eye toggle (PasswordField behaviour). */
  secure?: boolean;
  inputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
};

/** Label above, 54dp field, lime focus border, error text below (DESIGN_SYSTEM §1.4, §7). */
export function TextField({ label, error, helper, prefix, secure, editable = true, inputRef, ...rest }: TextFieldProps) {
  const [focused, setFocused] = useState(false);
  const [hidden, setHidden] = useState(true);
  const { style: shakeStyle, shake } = useShake();

  useEffect(() => {
    if (error) shake();
    // shake only when a new error appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  return (
    <View style={styles.wrap}>
      <Text style={type.captionMedium}>{label}</Text>
      <Animated.View style={[styles.field, focused && styles.focused, !!error && styles.errored, !editable && styles.readOnly, shakeStyle]}>
        {prefix ? <Text style={[type.body, styles.prefix]}>{prefix}</Text> : null}
        <TextInput
          ref={inputRef}
          {...rest}
          accessibilityLabel={label}
          accessibilityHint={error ?? helper}
          placeholderTextColor={colors.disabled}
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
          style={styles.input}
        />
        {secure ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
            onPress={() => setHidden((h) => !h)}
            hitSlop={8}
            style={styles.eye}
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
  const { style: shakeStyle, shake } = useShake();
  useEffect(() => {
    if (error) shake();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  return (
    <View style={styles.amountWrap}>
      <Text style={type.captionMedium}>{label}</Text>
      <Animated.View style={[styles.amountRow, shakeStyle]}>
        <Text style={[type.money, { color: colors.grey }]}>₹</Text>
        <TextInput
          accessibilityLabel={label}
          accessibilityHint={error ?? 'Enter the amount in rupees'}
          value={value}
          onChangeText={(t) => onChangeText(t.replace(/[^0-9.,]/g, ''))}
          keyboardType="decimal-pad"
          placeholder="0"
          placeholderTextColor={colors.disabled}
          selectionColor={colors.lime}
          cursorColor={colors.lime}
          autoFocus={autoFocus}
          style={[type.money, styles.amountInput]}
          maxLength={18}
        />
      </Animated.View>
      {error ? <Text style={[type.caption, { color: colors.danger }]}>{error}</Text> : null}
    </View>
  );
}

/** Search field with a clear button; parent debounces via its own effect. */
export function SearchField({ value, onChangeText, placeholder = 'Search', onClose }: { value: string; onChangeText: (v: string) => void; placeholder?: string; onClose?: () => void }) {
  return (
    <View style={[styles.field, styles.search]}>
      <Icon name="search" color={colors.grey} size={20} />
      <TextInput
        accessibilityLabel={placeholder}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.disabled}
        selectionColor={colors.lime}
        cursorColor={colors.lime}
        autoFocus
        returnKeyType="search"
        style={styles.input}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={value ? 'Clear search' : 'Close search'}
        hitSlop={8}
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
    height: size.control,
    borderRadius: radius.input,
    backgroundColor: colors.input,
    borderWidth: 1.5,
    borderColor: 'transparent',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.lg,
    gap: space.sm,
  },
  focused: { borderColor: colors.lime },
  errored: { borderColor: colors.danger },
  readOnly: { opacity: 0.6 },
  prefix: { color: colors.grey },
  input: { flex: 1, color: colors.white, fontFamily: fonts.medium, fontSize: 15, paddingVertical: 0 },
  eye: { width: size.touch, height: size.touch, alignItems: 'center', justifyContent: 'center', marginRight: -space.md },
  amountWrap: { gap: space.xs },
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  amountInput: { flex: 1, paddingVertical: space.sm },
  search: { flex: 1 },
});
