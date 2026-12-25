import { paisaAndroid, SMS_SPOOL_PREFIX } from '../../../modules/paisa-android';
import { toLocalDate, type EpochMs, type LocalDate } from '../../domain/dates/localDate';
import type { VaultContext } from './context';

export type ReminderSettings = {
  enabled: boolean;
  hour: number;
  minute: number;
  snoozedUntilDate: LocalDate | null;
};

const DEFAULT_SETTINGS: ReminderSettings = {
  enabled: true,
  hour: 21,
  minute: 0,
  snoozedUntilDate: null,
};

export function reminderUseCases(ctx: VaultContext) {
  const { repos, clock, events } = ctx;
  const today = () => toLocalDate(clock.now(), clock.tzOffsetMin());

  async function resolveMultiUser(opts?: { isMultiUserDevice?: boolean }): Promise<boolean> {
    if (opts?.isMultiUserDevice !== undefined) return opts.isMultiUserDevice;
    if (ctx.isMultiUserDevice) return Boolean(await ctx.isMultiUserDevice());
    return false;
  }

  async function getSettings(): Promise<ReminderSettings> {
    const saved = await repos.settings.get<Partial<ReminderSettings>>('reconcile_reminder');
    return {
      enabled: saved?.enabled ?? DEFAULT_SETTINGS.enabled,
      hour: saved?.hour ?? DEFAULT_SETTINGS.hour,
      minute: saved?.minute ?? DEFAULT_SETTINGS.minute,
      snoozedUntilDate: saved?.snoozedUntilDate ?? null,
    };
  }

  async function accountsNeedingReconciliation(asOfDate?: LocalDate): Promise<{ id: string; name: string }[]> {
    const targetDate = asOfDate ?? today();
    const [accounts, latestRecons] = await Promise.all([
      repos.accounts.list(),
      repos.review.latestReconciliations(),
    ]);
    const reconciledToday = new Set(
      latestRecons
        .filter((r) => r.statementDate === targetDate && r.status !== 'difference_open')
        .map((r) => r.accountId),
    );
    return accounts.filter((a) => !reconciledToday.has(a.id)).map((a) => ({ id: a.id, name: a.name }));
  }

  async function syncSchedule(opts?: { isMultiUserDevice?: boolean }): Promise<void> {
    const cfg = await getSettings();
    const t = today();
    const snoozed = cfg.snoozedUntilDate !== null && cfg.snoozedUntilDate >= t;
    if (!cfg.enabled) {
      await paisaAndroid.cancelDailyReminder();
      return;
    }

    // Snoozed or already reconciled: skip today only. Cancelling would stop reminders until the app is reopened.
    const pending = await accountsNeedingReconciliation(t);
    const skipDate = snoozed || pending.length === 0 ? t : null;

    const isMultiUser = await resolveMultiUser(opts);

    // Multi-user privacy: never expose account names in OS notifications when multiple local profiles exist
    const body = isMultiUser || skipDate
      ? 'Open Paisa to reconcile your accounts for today.'
      : pending.length === 1
        ? `Check ${pending[0]!.name} against today's balance.`
        : `${pending.length} accounts (${pending.slice(0, 2).map((a) => a.name).join(', ')}) need a quick balance check.`;

    await paisaAndroid.scheduleDailyReminder(cfg.hour, cfg.minute, true, 'Daily reconciliation', body, skipDate);
  }

  async function updateSettings(patch: Partial<ReminderSettings>, opts?: { isMultiUserDevice?: boolean }): Promise<ReminderSettings> {
    const current = await getSettings();
    const next: ReminderSettings = {
      enabled: patch.enabled ?? current.enabled,
      hour: Math.max(0, Math.min(23, patch.hour ?? current.hour)),
      minute: Math.max(0, Math.min(59, patch.minute ?? current.minute)),
      snoozedUntilDate: patch.snoozedUntilDate !== undefined ? patch.snoozedUntilDate : current.snoozedUntilDate,
    };
    await repos.settings.set('reconcile_reminder', next, clock.now());
    await syncSchedule(opts);
    events.emit('settings');
    return next;
  }

  async function snoozeToday(opts?: { isMultiUserDevice?: boolean }): Promise<ReminderSettings> {
    return updateSettings({ snoozedUntilDate: today() }, opts);
  }

  async function inAppReminder(): Promise<{ show: boolean; accountId: string | null; accountNames: string[]; notificationsDisabled: boolean }> {
    const cfg = await getSettings();
    const t = today();
    const snoozed = cfg.snoozedUntilDate !== null && cfg.snoozedUntilDate >= t;
    if (!cfg.enabled || snoozed) return { show: false, accountId: null, accountNames: [], notificationsDisabled: false };
    const pending = await accountsNeedingReconciliation(t);
    if (pending.length === 0) return { show: false, accountId: null, accountNames: [], notificationsDisabled: false };
    const osEnabled = await paisaAndroid.areNotificationsEnabled();
    const nowMin = new Date(clock.now() + clock.tzOffsetMin() * 60_000).getUTCHours() * 60 + new Date(clock.now() + clock.tzOffsetMin() * 60_000).getUTCMinutes();
    const targetMin = cfg.hour * 60 + cfg.minute;
    const pastReminderTime = nowMin >= targetMin;
    return {
      show: !osEnabled || pastReminderTime,
      accountId: pending[0]!.id,
      accountNames: pending.map((a) => a.name),
      notificationsDisabled: !osEnabled,
    };
  }

  /**
   * Drains native notification spool into ingestion pipeline idempotently,
   * strictly gated on both per-vault collection enablement and device-level owner userId match.
   */
  async function drainOnce(
    ingest: (
      item:
        | { source: 'notification'; externalEventId: string; packageName: string; title: string | null; rawText: string; occurredAt: EpochMs; parserVersion: string }
        | { source: 'sms'; externalEventId: string; sender: string; rawText: string; occurredAt: EpochMs },
    ) => Promise<{ ok: boolean }>,
    opts?: { userId?: string },
  ): Promise<number> {
    const activeUserId = (opts?.userId ?? ctx.userId ?? '').trim();
    if (!activeUserId) return 0;

    const health = await repos.collection.list();
    const smsOn = Boolean(health.find((h) => h.source === 'sms')?.enabled);
    const notifOn = Boolean(health.find((h) => h.source === 'notification')?.enabled) && (await paisaAndroid.isNotificationAccessEnabled());
    if (!notifOn && !smsOn) return 0;

    // Native queues are per profile and sealed to it, so this reads only events captured for this user.
    const items = await paisaAndroid.drainNotificationSpool(activeUserId);
    if (!items.length) return 0;
    const acked: string[] = [];
    const failed = new Set<'sms' | 'notification'>();
    for (const item of items) {
      const isSms = item.packageName.startsWith(SMS_SPOOL_PREFIX);
      // An item whose source is off stays queued until it is turned back on.
      if (isSms ? !smsOn : !notifOn) continue;
      const res = await ingest(
        isSms
          ? { source: 'sms', externalEventId: item.eventId, sender: item.packageName.slice(SMS_SPOOL_PREFIX.length), rawText: item.body, occurredAt: item.postedAt }
          : {
              source: 'notification',
              externalEventId: item.eventId,
              packageName: item.packageName,
              title: item.title,
              rawText: item.body,
              occurredAt: item.postedAt,
              parserVersion: item.parserVersion,
            },
      ).catch(() => ({ ok: false }));
      // One message that cannot be saved stays queued and must not hold back the ones after it.
      if (res.ok) acked.push(item.eventId);
      else failed.add(isSms ? 'sms' : 'notification');
    }
    await paisaAndroid.acknowledgeNotificationSpool(activeUserId, acked);
    for (const source of failed)
      await repos.collection.recordEvent(source, { ok: false, message: 'A captured payment could not be saved. Paisa will try it again.' }, clock.now()).catch(() => undefined);
    if (failed.size) events.emit('collection');
    return acked.length;
  }

  let lastDrain: Promise<unknown> = Promise.resolve();
  /** One at a time: opening the app and a payment caught just then would otherwise read the same queue twice. */
  function drainNativeNotifications(...args: Parameters<typeof drainOnce>): Promise<number> {
    const run = lastDrain.then(() => drainOnce(...args));
    lastDrain = run.catch(() => undefined);
    return run;
  }

  return { getSettings, updateSettings, snoozeToday, accountsNeedingReconciliation, syncSchedule, inAppReminder, drainNativeNotifications };
}
