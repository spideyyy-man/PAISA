import { awaitsSorting } from '../../domain/transactions/autoFile';
import type { VaultContext } from './context';
import { pendingUseCases } from './pending';

export type AppNotification = {
  id: string;
  tone: 'warning' | 'danger' | 'info';
  title: string;
  body: string;
  /** Where tapping the row takes the user. Plain Routes names that already exist in the navigator. */
  target: 'Pending' | 'UnmatchedReview' | 'DuplicateReview' | 'Transactions/UnknownStatus' | 'ReconcileAccount' | 'Settings/CollectionHealth' | 'Backup';
};

export const BACKUP_REMINDER_DAYS = 30;

/** Derived, never stored (D-025): each item exists only while its cause exists. */
export function notificationUseCases(ctx: VaultContext) {
  const pending = pendingUseCases(ctx);

  async function list(): Promise<AppNotification[]> {
    const [waiting, statementRows, statementCopies, unknown, counts, health, backups, anyTx] = await Promise.all([
      pending.list(),
      ctx.repos.imports.pendingEvidence(false, 200, ['csv_import']),
      ctx.repos.imports.pendingEvidence(true, 200, ['csv_import']),
      ctx.repos.transactions.search({ statuses: ['unknown'] }, null, 200),
      ctx.repos.review.counts(),
      ctx.repos.collection.list(),
      ctx.repos.review.backups(20),
      ctx.repos.transactions.search({}, null, 1),
    ]);
    const out: AppNotification[] = [];
    // Each count is what the page behind it lists, so a tap never opens an empty one.
    const add = (id: string, n: number, title: string, body: string, target: AppNotification['target']) => {
      if (n > 0) out.push({ id, tone: 'warning', title: `${n} ${title.replace('(s)', n === 1 ? '' : 's')}`, body, target });
    };
    add('review', waiting.length, 'payment(s) to check', 'Open Pending to record or remove them.', 'Pending');
    add('statement-rows', statementRows.length, 'statement row(s) to sort', 'They are not in any balance yet.', 'UnmatchedReview');
    add('statement-duplicates', statementCopies.length, 'possible duplicate(s) from a statement', 'Check if they are payments you already have.', 'DuplicateReview');
    // Payments that can still be sorted are already counted under Pending.
    add('unknown-status', unknown.filter((t) => !awaitsSorting(t)).length, 'payment(s) with an unknown status', 'Open each one and say if it went through.', 'Transactions/UnknownStatus');
    if (counts.reconciliationDifferences > 0)
      out.push({ id: 'recon', tone: 'warning', title: 'Balance difference found', body: `${counts.reconciliationDifferences} account${counts.reconciliationDifferences === 1 ? ' has' : 's have'} a statement difference to resolve.`, target: 'ReconcileAccount' });
    for (const h of health)
      if (h.enabled && h.lastErrorAt && (!h.lastSuccessAt || h.lastErrorAt > h.lastSuccessAt))
        out.push({ id: `health-${h.source}`, tone: 'warning', title: 'A collection source failed', body: h.lastErrorMessage ?? 'Open Collection health for details.', target: 'Settings/CollectionHealth' });
    const lastExport = backups.find((b) => b.kind === 'export' && b.status === 'completed');
    if (anyTx.length && (!lastExport || ctx.clock.now() - lastExport.createdAt > BACKUP_REMINDER_DAYS * 86_400_000))
      out.push({ id: 'backup', tone: 'info', title: lastExport ? 'Time for a new backup' : 'Back up your data', body: lastExport ? `Your last backup is more than ${BACKUP_REMINDER_DAYS} days old.` : 'Your data exists only on this phone. Save an encrypted backup somewhere else.', target: 'Backup' });
    return out;
  }
  return { list };
}
