import type { VaultContext } from './context';

export type AppNotification = {
  id: string;
  tone: 'warning' | 'danger' | 'info';
  title: string;
  body: string;
  /** Where tapping the row takes the user. Plain Routes names that already exist in the navigator. */
  target: 'Transactions/Unassigned' | 'ReconcileAccount' | 'Settings/CollectionHealth' | 'Main/Accounts' | 'Backup';
};

export const BACKUP_REMINDER_DAYS = 30;

/** Derived, never stored (D-025): each item exists only while its cause exists. */
export function notificationUseCases(ctx: VaultContext) {
  async function list(): Promise<AppNotification[]> {
    const [counts, health, backups, anyTx] = await Promise.all([
      ctx.repos.review.counts(),
      ctx.repos.collection.list(),
      ctx.repos.review.backups(20),
      ctx.repos.transactions.search({}, null, 1),
    ]);
    const out: AppNotification[] = [];
    const reviewTotal = counts.unmatchedEvidence + counts.openDuplicates + counts.transactionsNeedingReview;
    if (reviewTotal > 0)
      out.push({
        id: 'review',
        tone: 'warning',
        title: `${reviewTotal} transaction${reviewTotal === 1 ? '' : 's'} need your attention`,
        body: `Open Transactions and tap the ${reviewTotal === 1 ? 'row' : 'rows'} marked Unassigned or Needs review to finish them.`,
        target: 'Transactions/Unassigned',
      });
    if (counts.reconciliationDifferences > 0)
      out.push({ id: 'recon', tone: 'warning', title: 'Balance difference found', body: `${counts.reconciliationDifferences} account${counts.reconciliationDifferences === 1 ? ' has' : 's have'} a statement difference to resolve.`, target: 'Main/Accounts' });
    for (const h of health)
      if (h.enabled && h.lastErrorAt && (!h.lastSuccessAt || h.lastErrorAt > h.lastSuccessAt))
        out.push({ id: `health-${h.source}`, tone: 'danger', title: 'A collection source failed', body: h.lastErrorMessage ?? 'Open Collection health for details.', target: 'Settings/CollectionHealth' });
    const lastExport = backups.find((b) => b.kind === 'export' && b.status === 'completed');
    if (anyTx.length && (!lastExport || ctx.clock.now() - lastExport.createdAt > BACKUP_REMINDER_DAYS * 86_400_000))
      out.push({ id: 'backup', tone: 'info', title: lastExport ? 'Time for a new backup' : 'Back up your data', body: lastExport ? `Your last backup is more than ${BACKUP_REMINDER_DAYS} days old.` : 'Your data exists only on this phone. Save an encrypted backup somewhere else.', target: 'Backup' });
    return out;
  }
  return { list };
}
