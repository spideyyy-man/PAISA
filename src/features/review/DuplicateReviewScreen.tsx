import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatLocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import { Banner, Button, Card, colors, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader, SkeletonRows, space, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';

/** S82 / P-28. Imported rows that look like an existing transaction. Paisa never merges them without user confirmation. */
export function DuplicateReviewScreen({ navigation }: AppScreen<'DuplicateReview'>) {
  const services = useServices();
  const { state, refetch } = useQuery(() => services.review.duplicates(), ['transactions', 'accounts']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<{ ok: boolean; error?: { message: string } }>) => {
    setBusy(true);
    setError(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) setError(r.error?.message ?? 'Could not save your decision.');
    else refetch();
  };

  return (
    <Screen>
      <ScreenHeader title="Possible duplicates" onBack={navigation.goBack} />
      <Text style={[type.body, { color: colors.grey }]}>
        Each imported statement row below looks similar to a transaction you already recorded. Link them if they are the same payment, or mark “Not the same” to review it separately.
      </Text>
      {error ? <Banner tone="danger" text={error} /> : null}
      {state.status === 'loading' ? <SkeletonRows count={4} /> : null}
      {state.status === 'error' ? <ErrorState message={state.message} onRetry={refetch} /> : null}
      {state.status === 'ready' && state.data.length === 0 ? (
        <EmptyState icon="circle-check" title="No possible duplicates" body="There are no duplicate candidates waiting for your decision." />
      ) : null}
      {state.status === 'ready'
        ? state.data.map((e) => {
            const top = e.candidates[0];
            return (
              <Card key={e.id} style={styles.card}>
                <View style={styles.rowTop}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={type.captionMedium}>Statement row · {e.accountName}</Text>
                    <Text style={type.bodyMedium}>{e.merchant ?? 'Statement entry'}</Text>
                    <Text style={type.caption}>
                      {e.localDate ? formatLocalDate(e.localDate) : ''}
                      {e.reference ? ` · Ref ${e.reference}` : ''}
                    </Text>
                  </View>
                  {e.amount !== null ? (
                    <MoneyText value={e.direction === 'debit' ? (-e.amount as Paise) : e.amount} tone={e.direction === 'debit' ? 'expense' : 'income'} sign="always" />
                  ) : null}
                </View>

                {top ? (
                  <View style={styles.matchBox}>
                    <ListRow
                      icon="copy"
                      title={`Existing: ${top.description}`}
                      detail={`${formatLocalDate(top.localDate as never)}${top.reasons.length ? ` · matched on ${top.reasons.join(', ')}` : ''}`}
                      right={<MoneyText value={top.amount as Paise} />}
                      onPress={() => navigation.navigate('TransactionDetails', { id: top.transactionId })}
                    />
                    <View style={styles.actions}>
                      <Button label="Link as same" onPress={() => void run(() => services.review.linkEvidence({ evidenceId: e.id, transactionId: top.transactionId }))} style={styles.btn} disabled={busy} />
                      {top.candidateId ? (
                        <Button label="Not the same" variant="secondary" onPress={() => void run(() => services.review.rejectCandidate(top.candidateId!))} style={styles.btn} disabled={busy} />
                      ) : null}
                    </View>
                  </View>
                ) : null}
                <Button label="Ignore statement row" variant="ghost" onPress={() => void run(() => services.review.ignoreEvidence(e.id))} disabled={busy} />
              </Card>
            );
          })
        : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { gap: space.md },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  matchBox: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider, paddingTop: space.sm, gap: space.sm },
  actions: { flexDirection: 'row', gap: space.sm },
  btn: { flex: 1 },
});
