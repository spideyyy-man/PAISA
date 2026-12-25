import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatLocalDate } from '../../domain/dates/localDate';
import type { Paise } from '../../domain/money/paise';
import { Banner, Button, Card, colors, EmptyState, ErrorState, ListRow, MoneyText, Screen, ScreenHeader, SkeletonRows, space, type } from '../../design-system';
import type { AppScreen } from '../../app/navigation/routes';
import { useServices } from '../../app/state/session';
import { useQuery } from '../../app/useQuery';
import type { EvidenceView } from '../../application/use-cases/review';
import { useSettle } from '../shared/useSettle';
import { matchReasons } from './matchReasons';

/** S82 / P-28. Imported rows that look like an existing transaction. Paisa never merges them without user confirmation. */
export function DuplicateReviewScreen({ navigation }: AppScreen<'DuplicateReview'>) {
  const services = useServices();
  const { state, refetch, reload } = useQuery(() => services.review.duplicates(), ['transactions', 'accounts']);
  // The best match is part of the key: "Not the same" can put another one under the same button.
  const isSettling = useSettle(state.status === 'ready' ? state.data.map((e) => `${e.id}:${e.candidates[0]?.transactionId}`).join() : undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** The row just ignored, so a slip can be taken back: importing it again would not. */
  const [ignored, setIgnored] = useState<EvidenceView | null>(null);
  /** "Not the same" was the last answer needed, so the row left this page without being recorded. */
  const [moved, setMoved] = useState(false);

  const run = async (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, onOk?: () => void) => {
    setBusy(true);
    setError(null);
    setMoved(false);
    try {
      const r = await fn();
      if (!r.ok) return setError(r.error?.message ?? 'Could not save your decision.');
      onOk?.();
      await reload();
    } catch {
      setError('Could not save that. Nothing was changed.');
    } finally {
      setBusy(false);
    }
  };
  /** For the buttons on a card, which can move under the finger. */
  const decide: typeof run = async (fn, onOk) => {
    if (!isSettling()) await run(fn, onOk);
  };

  return (
    <Screen
      footer={
        ignored || moved ? (
          <>
            {moved ? <Banner tone="success" text="Moved to Unassigned. It is not in any balance yet. Tap to open." onPress={() => navigation.navigate('UnmatchedReview')} /> : null}
            {ignored ? (
              <Button
                label={`Undo ignore: ${ignored.merchant ?? 'Statement entry'}`}
                icon="undo-2"
                variant="secondary"
                onPress={() => void run(() => services.pending.undo({ transactionId: null, evidence: [ignored] }), () => setIgnored(null))}
                disabled={busy}
              />
            ) : null}
          </>
        ) : undefined
      }
    >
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
            const name = e.merchant ?? 'Statement entry';
            return (
              <Card key={e.id} style={styles.card}>
                <View style={styles.rowTop}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={type.captionMedium}>Statement row · {e.accountName}</Text>
                    <Text style={type.bodyMedium}>{name}</Text>
                    <Text style={type.caption}>
                      {e.localDate ? formatLocalDate(e.localDate) : ''}
                      {e.reference ? ` · Ref ${e.reference}` : ''}
                    </Text>
                  </View>
                  {e.amount !== null ? (
                    <View style={styles.rowAmount}>
                      <MoneyText value={e.direction === 'debit' ? (-e.amount as Paise) : e.amount} tone={e.direction === 'debit' ? 'expense' : 'transfer'} sign="always" />
                    </View>
                  ) : null}
                </View>

                {top ? (
                  <View style={styles.matchBox}>
                    <ListRow
                      icon="copy"
                      title={`Existing: ${top.description}`}
                      detail={`${formatLocalDate(top.localDate as never)}${matchReasons(top.reasons)}`}
                      right={<MoneyText value={top.amount as Paise} />}
                      onPress={() => navigation.navigate('TransactionDetails', { id: top.transactionId })}
                    />
                    {top.taken ? <Text style={type.caption}>Already matched to another imported row. If this is the same payment, ignore this row.</Text> : null}
                    <View style={styles.actions}>
                      {top.taken ? null : <Button label="Link as same" accessibilityHint={name} onPress={() => void decide(() => services.review.linkEvidence({ evidenceId: e.id, transactionId: top.transactionId }))} style={styles.btn} disabled={busy} />}
                      {top.candidateId ? (
                        <Button label="Not the same" accessibilityHint={name} variant="secondary" onPress={() => void decide(() => services.review.rejectCandidate(top.candidateId!), () => setMoved(e.candidates.length === 1))} style={styles.btn} disabled={busy} />
                      ) : null}
                    </View>
                  </View>
                ) : null}
                <Button label="Ignore statement row" accessibilityHint={name} variant="ghost" onPress={() => void decide(() => services.review.ignoreEvidence(e.id), () => setIgnored(e))} disabled={busy} />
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
  // As in ListRow: a large amount must not squeeze the name to nothing.
  rowAmount: { maxWidth: '50%', flexShrink: 0, alignItems: 'flex-end' },
  matchBox: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider, paddingTop: space.sm, gap: space.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  btn: { flexGrow: 1 },
});
