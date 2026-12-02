import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AppError } from '../../domain/errors';
import type { Result } from '../../shared/result';
import type { Category, CategoryKind } from '../../application/ports/repositories';
import { CATEGORY_ICONS } from '../../application/use-cases/catalog';
import { Banner, BottomSheet, Button, Card, colors, Icon, ListRow, radius, Screen, ScreenHeader, Segmented, SkeletonRows, space, TextField, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import { useSubmit } from '../../app/useSubmit';

type Draft = { id?: string; name: string; icon: (typeof CATEGORY_ICONS)[number]; isSystem?: boolean; archived?: boolean };

/** S74 + S75 / P-22. Archive instead of delete so history keeps its categories. */
export function CategoriesScreen({ navigation }: AppScreen<'Categories'>) {
  const services = useServices();
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [draft, setDraft] = useState<Draft | null>(null);
  const { state, refetch } = useQuery(() => services.catalog.listCategories(kind, true), ['categories'], [kind]);

  const action = useCallback(
    async (): Promise<Result<unknown, AppError>> =>
      draft?.id ? services.catalog.updateCategory({ id: draft.id, name: draft.name, icon: draft.icon }) : services.catalog.createCategory({ name: draft?.name ?? '', kind, icon: draft?.icon }),
    [draft, kind, services],
  );
  const { submit, busy, success, fieldErrors, formError } = useSubmit(action, () => setDraft(null), 300);
  const archive = async (c: Draft, archived: boolean) => {
    if (!c.id) return;
    await services.catalog.setCategoryArchived(c.id, archived);
    setDraft(null);
    refetch();
  };

  const active = state.status === 'ready' ? state.data.filter((c) => !c.archivedAt) : [];
  const archived = state.status === 'ready' ? state.data.filter((c) => c.archivedAt) : [];
  const row = (c: Category) => (
    <ListRow key={c.id} icon={c.icon as never} title={c.name} detail={c.isSystem ? 'Built-in' : c.archivedAt ? 'Archived' : undefined} onPress={() => setDraft({ id: c.id, name: c.name, icon: c.icon as Draft['icon'], isSystem: c.isSystem, archived: !!c.archivedAt })} />
  );

  return (
    <Screen footer={<Button label="Add category" icon="plus" variant="secondary" onPress={() => setDraft({ name: '', icon: CATEGORY_ICONS[0] })} />}>
      <ScreenHeader title="Categories" onBack={navigation.goBack} />
      <Segmented label="Kind" value={kind} onChange={setKind} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
      {state.status === 'loading' ? <SkeletonRows count={6} /> : <Card>{active.map(row)}</Card>}
      {archived.length ? (
        <>
          <Text style={type.captionMedium}>Archived</Text>
          <Card>{archived.map(row)}</Card>
        </>
      ) : null}

      <BottomSheet
        visible={!!draft}
        onClose={() => setDraft(null)}
        title={draft?.id ? 'Edit category' : `New ${kind} category`}
        footer={
          <>
            <Button label="Save" onPress={submit} loading={busy} success={success} />
            {draft?.id && !draft.isSystem ? <Button label={draft.archived ? 'Unarchive' : 'Archive'} variant="secondary" onPress={() => void archive(draft, !draft.archived)} /> : null}
          </>
        }
      >
        {draft ? (
          <>
            <TextField label="Name" value={draft.name} onChangeText={(t) => setDraft({ ...draft, name: t })} maxLength={30} error={fieldErrors.name} />
            <Text style={type.captionMedium}>Icon</Text>
            <View style={styles.icons}>
              {CATEGORY_ICONS.map((i) => (
                <Pressable key={i} accessibilityRole="button" accessibilityLabel={`Icon ${i}`} accessibilityState={{ selected: draft.icon === i }} onPress={() => setDraft({ ...draft, icon: i })} style={[styles.icon, draft.icon === i && styles.iconOn]}>
                  <Icon name={i} color={draft.icon === i ? colors.lime : colors.grey} size={20} />
                </Pressable>
              ))}
            </View>
            {draft.isSystem ? <Text style={type.caption}>Built-in categories can be renamed but not archived.</Text> : null}
            {formError ? <Banner tone="danger" text={formError} /> : null}
          </>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  icons: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  icon: { width: 48, height: 48, borderRadius: radius.input, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  iconOn: { borderColor: colors.lime, backgroundColor: colors.limeSoft },
});
