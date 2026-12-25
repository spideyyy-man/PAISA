import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatLocalDate, type LocalDate } from '../../domain/dates/localDate';
import { Icon } from '../icons';
import { colors, pressedStyle, radius, size, space, type } from '../tokens';

const toDate = (d: LocalDate) => new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const fromDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` as LocalDate;

/** Native Android date picker (S56). Value is a local calendar date. */
export function DateField({ label, value, onChange, maximumDate, error }: { label: string; value: LocalDate; onChange: (d: LocalDate) => void; maximumDate?: LocalDate; error?: string | null }) {
  const open = () =>
    DateTimePickerAndroid.open({
      value: toDate(value),
      mode: 'date',
      maximumDate: maximumDate ? toDate(maximumDate) : undefined,
      onValueChange: (_e, d) => d && onChange(fromDate(d)),
    });
  return (
    <View style={styles.wrap}>
      <Text style={type.captionMedium}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${formatLocalDate(value)}. Change`} accessibilityHint={error ?? undefined} onPress={open} style={({ pressed }) => [styles.field, !!error && styles.errored, pressed && pressedStyle]}>
        <Icon name="calendar" color={colors.grey} size={20} />
        <Text style={[type.bodyMedium, { flex: 1 }]}>{formatLocalDate(value)}</Text>
      </Pressable>
      {error ? (
        <Text style={[type.caption, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Native time picker, "HH:mm". */
export function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (t: string) => void }) {
  const open = () => {
    const d = new Date();
    d.setHours(Number(value.slice(0, 2)), Number(value.slice(3, 5)), 0, 0);
    DateTimePickerAndroid.open({
      value: d,
      mode: 'time',
      is24Hour: true,
      onValueChange: (_e, t) => t && onChange(`${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`),
    });
  };
  return (
    <View style={styles.wrap}>
      <Text style={type.captionMedium}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}. Change`} onPress={open} style={({ pressed }) => [styles.field, pressed && pressedStyle]}>
        <Icon name="clock" color={colors.grey} size={20} />
        <Text style={[type.bodyMedium, { flex: 1 }]}>{value}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm, flex: 1 },
  errored: { borderColor: colors.danger },
  field: { minHeight: size.control, borderWidth: 1.5, borderColor: colors.outline, borderRadius: radius.input, backgroundColor: colors.input, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.sm },
});
