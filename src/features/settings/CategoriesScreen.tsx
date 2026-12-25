import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AppError } from '../../domain/errors';
import { paiseToInput, parsePaise, type Paise } from '../../domain/money/paise';
import { err, ok, type Result } from '../../shared/result';
import type { Category, CategoryKind } from '../../application/ports/repositories';
import { CATEGORY_ICONS } from '../../application/use-cases/catalog';
import { amountEcho, Banner, BottomSheet, Button, Card, colors, ErrorState, Icon, ListRow, pressedStyle, radius, Screen, ScreenHeader, Segmented, SkeletonRows, space, TextField, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';
import { moneyError } from '../shared/moneyError';

/** What a screen reader says for each icon; the icon codes do not describe the picture. */
const ICON_NAMES: Record<(typeof CATEGORY_ICONS)[number], string> = {
  utensils: 'Food', 'shopping-cart': 'Shopping cart', car: 'Car', fuel: 'Fuel pump', 'shopping-bag': 'Shopping bag', receipt: 'Bill', home: 'Home', 'heart-pulse': 'Health',
  'graduation-cap': 'Education', clapperboard: 'Films', plane: 'Travel', sparkles: 'Sparkles', gift: 'Gift', landmark: 'Bank', 'circle-help': 'Question mark', briefcase: 'Work',
  'building-2': 'Office building', percent: 'Percent', 'hand-coins': 'Hand with coins', wallet: 'Wallet', banknote: 'Cash', 'credit-card': 'Card', smartphone: 'Phone', wifi: 'Internet',
  baby: 'Baby', dog: 'Pet', dumbbell: 'Fitness', coffee: 'Coffee', shirt: 'Clothes', wrench: 'Repairs',
};

type Draft = { id?: string; name: string; icon: (typeof CATEGORY_ICONS)[number]; isSystem?: boolean; archived?: boolean; limit: string };

/** S74 + S75 / P-22. Archive instead of delete so history keeps its categories. */
export function CategoriesScreen({ navigation }: AppScreen<'Categories'>) {
  const services = useServices();
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const { state, refetch } = useQuery(
    async () => ({ kind, categories: await services.catalog.listCategories(kind, true), limits: await services.budgets.limits() }),
    ['categories', 'settings'],
    [kind],
  );
  // The last list stays, dimmed and not tappable, while the other kind loads.
  const [kept, setKept] = useState(state.data);
  if (state.data && state.data !== kept) setKept(state.data);
  const shown = state.data ?? kept;
  const stale = !!shown && shown.kind !== kind;

  const action = useCallback(async (): Promise<Result<unknown, AppError>> => {
    if (!draft) return ok(undefined);
    let limit: Paise | null = null;
    if (kind === 'expense' && draft.limit.trim()) {
      const parsed = parsePaise(draft.limit);
      if (!parsed.ok || parsed.value <= 0) {
        const message = parsed.ok ? 'Enter a limit above zero, or leave it empty.' : moneyError(parsed.error);
        return err({ code: 'validation', message, fieldErrors: { limit: message } });
      }
      limit = parsed.value;
    }
    let categoryId = draft.id;
    if (categoryId) {
      const updated = await services.catalog.updateCategory({ id: categoryId, name: draft.name, icon: draft.icon });
      if (!updated.ok) return updated;
    } else {
      const created = await services.catalog.createCategory({ name: draft.name, kind, icon: draft.icon });
      if (!created.ok) return created;
      categoryId = created.value.id;
    }
    return kind === 'expense' ? services.budgets.setLimit(categoryId, limit) : ok(undefined);
  }, [draft, kind, services]);
  const { submit, busy, success, fieldErrors, formError, failures, reset } = useSubmit(action, () => setDraft(null), 300);
  const open = (next: Draft) => {
    setArchiveError(null);
    reset();
    setDraft(next);
  };
  const archive = async (c: Draft, archived: boolean) => {
    if (!c.id) return;
    setArchiveError(null);
    reset();
    setArchiving(true);
    try {
      const r = await services.catalog.setCategoryArchived(c.id, archived);
      if (!r.ok) return setArchiveError(r.error.message);
    } catch (e) {
      return setArchiveError(e instanceof Error ? e.message : 'Something went wrong. Nothing was saved.');
    } finally {
      setArchiving(false);
    }
    setDraft(null);
    refetch();
  };

  const failed = state.status === 'error' && (!shown || stale);
  const listed = failed ? undefined : shown;
  const active = listed?.categories.filter((c) => !c.archivedAt) ?? [];
  const archived = listed?.categories.filter((c) => c.archivedAt) ?? [];
  const limitOf = (id: string) => {
    const v = listed?.limits[id];
    return v ? paiseToInput(v) : '';
  };
  const row = (c: Category) => (
    <ListRow key={c.id} icon={c.icon as never} title={c.name} detail={c.isSystem ? 'Built-in' : c.archivedAt ? 'Archived' : undefined} onPress={() => open({ limit: limitOf(c.id), id: c.id, name: c.name, icon: c.icon as Draft['icon'], isSystem: c.isSystem, archived: !!c.archivedAt })} />
  );

  return (
    <Screen footer={<Button label="Add category" icon="plus" variant="secondary" onPress={() => open({ name: '', icon: CATEGORY_ICONS[0], limit: '' })} />}>
      <ScreenHeader title="Categories" onBack={navigation.goBack} />
      <Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
      {state.status === 'loading' && !shown ? <SkeletonRows count={6} /> : null}
      {state.status === 'error' ? (
        failed ? <ErrorState message={state.message} onRetry={refetch} /> : <Banner tone="danger" text="Could not refresh. This list may be out of date. Tap to try again." onPress={refetch} />
      ) : null}
      {listed ? (
        <View style={[styles.lists, stale && styles.stale]} pointerEvents={stale ? 'none' : 'auto'}>
          <Card>{active.map(row)}</Card>
          {archived.length ? (
            <>
              <Text style={type.captionMedium}>Archived</Text>
              <Card>{archived.map(row)}</Card>
            </>
          ) : null}
        </View>
      ) : null}

      <BottomSheet
        visible={!!draft}
        busy={busy || archiving}
        onClose={() => setDraft(null)}
        title={draft?.id ? 'Edit category' : `New ${kind} category`}
        footer={
          <>
            {formError || archiveError ? <Banner tone="danger" text={(formError ?? archiveError)!} /> : null}
            <Button label="Save" onPress={() => { setArchiveError(null); void submit(); }} loading={busy} success={success} failures={failures} disabled={archiving} />
            {draft?.id && !draft.isSystem ? <Button label={draft.archived ? 'Unarchive' : 'Archive'} variant="secondary" onPress={() => void archive(draft, !draft.archived)} loading={archiving} disabled={busy} /> : null}
          </>
        }
      >
        {draft ? (
          <>
            <TextField label="Name" value={draft.name} onChangeText={(t) => setDraft({ ...draft, name: t })} maxLength={30} editable={!draft.isSystem} error={fieldErrors.name} />
            {kind === 'expense' && !draft.archived ? (
              <TextField label="Monthly limit (₹, optional)" value={draft.limit} onChangeText={(t) => setDraft({ ...draft, limit: t })} keyboardType="decimal-pad" error={fieldErrors.limit} helper={amountEcho(draft.limit, { allowNegative: false }) ?? "Home shows this month's spending against it. Leave empty for no limit."} />
            ) : null}
            <Text style={type.captionMedium}>Icon</Text>
            <View style={styles.icons}>
              {CATEGORY_ICONS.map((i) => (
                <Pressable key={i} accessibilityRole="button" accessibilityLabel={`${ICON_NAMES[i]} icon`} accessibilityState={{ selected: draft.icon === i }} onPress={() => setDraft({ ...draft, icon: i })} style={({ pressed }) => [styles.icon, draft.icon === i && styles.iconOn, pressed && pressedStyle]}>
                  <Icon name={i} color={draft.icon === i ? colors.lime : colors.grey} size={20} />
                </Pressable>
              ))}
            </View>
            {draft.isSystem ? <Text style={type.caption}>Built-in categories keep their name and cannot be archived. You can change the icon.</Text> : null}
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  lists: { gap: space.lg },
  stale: { opacity: 0.4 },
  icons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  icon: { width: 48, height: 48, borderRadius: radius.input, backgroundColor: colors.elevated, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  iconOn: { borderColor: colors.lime, backgroundColor: colors.limeSoft },
});
