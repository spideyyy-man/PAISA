import { z } from 'zod';
import { paisaAndroid } from '../../../modules/paisa-android';
import { notFound, type AppError } from '../../domain/errors';
import { err, ok, type Result } from '../../shared/result';
import { isMerchantMemoryEntry, MERCHANT_MEMORY_KEY, merchantKeyOf, type MerchantMemory, type MerchantMemoryEntry } from '../../domain/transactions/merchantMemory';
import type { Category, CollectionSource, PaymentSource, VaultRepositories } from '../ports/repositories';
import { id } from '../schemas';
import { parseInput } from '../validate';
import type { VaultContext } from './context';
import type { Clock } from '../ports/platform';

export const CATEGORY_ICONS = [
  'utensils', 'shopping-cart', 'car', 'fuel', 'shopping-bag', 'receipt', 'home', 'heart-pulse', 'graduation-cap', 'clapperboard', 'plane', 'sparkles',
  'gift', 'landmark', 'circle-help', 'briefcase', 'building-2', 'percent', 'hand-coins', 'wallet', 'banknote', 'credit-card', 'smartphone', 'wifi',
  'baby', 'dog', 'dumbbell', 'coffee', 'shirt', 'wrench',
] as const;

const categoryInput = z.object({
  name: z.string().trim().min(1, 'Give the category a name.').max(30, 'Use at most 30 characters.'),
  kind: z.enum(['expense', 'income']),
  icon: z.enum(CATEGORY_ICONS),
});

/**
 * Merchant memory: remembers what the user classified each merchant as, so the next
 * payment from the same merchant pre-fills (or confirms in one tap). Backed by the
 * vault's `merchant_memory` setting; validates against live categories/accounts so a
 * deleted category or account never produces a stale suggestion.
 */
export function makeMerchantMemory(
  repos: VaultRepositories,
  clock: Clock,
  emit?: () => void,
) {
  async function load(): Promise<MerchantMemory> {
    const raw = await repos.settings.get<MerchantMemory>(MERCHANT_MEMORY_KEY);
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => isMerchantMemoryEntry(v))) as MerchantMemory;
  }

  /** Validates that the remembered category/account still exist and match the remembered kind. */
  async function validateEntry(entry: MerchantMemoryEntry): Promise<MerchantMemoryEntry | null> {
    const needsCategory = entry.targetType === 'expense' || entry.targetType === 'income';
    if (needsCategory) {
      if (!entry.categoryId) return null;
      const cat = await repos.categories.findById(entry.categoryId);
      if (!cat || cat.kind !== entry.targetType || cat.archivedAt) return null;
    }
    if (entry.counterpartyAccountId) {
      const acct = await repos.accounts.findById(entry.counterpartyAccountId);
      if (!acct) return null;
    }
    return entry;
  }

  /** The remembered classification for a merchant, or null when there is no valid memory. */
  async function merchantMemoryFor(merchant: string | null | undefined): Promise<MerchantMemoryEntry | null> {
    const key = merchantKeyOf(merchant);
    if (!key) return null;
    const memory = await load();
    const entry = memory[key];
    if (!entry) return null;
    return await validateEntry(entry);
  }

  /** Bulk lookup for list surfaces: one settings read, validated per distinct merchant. */
  async function merchantMemoryForMany(merchants: (string | null | undefined)[]): Promise<Record<string, MerchantMemoryEntry | null>> {
    const memory = await load();
    const out: Record<string, MerchantMemoryEntry | null> = {};
    for (const m of new Set(merchants.map(merchantKeyOf).filter((k): k is string => !!k))) {
      const entry = memory[m];
      out[m] = entry ? await validateEntry(entry) : null;
    }
    return out;
  }

  /** Upserts the user's last classification for a merchant. Pure learning — never changes the transaction. */
  async function recordMerchantMemory(merchant: string | null | undefined, entry: Omit<MerchantMemoryEntry, 'confirms' | 'updatedAt'>): Promise<void> {
    const key = merchantKeyOf(merchant);
    if (!key) return;
    const memory = await load();
    const previous = memory[key];
    memory[key] = {
      ...entry,
      // Only grows when the mapping is identical; a changed mapping resets to 1 so a
      // future auto-apply threshold never trusts a stale habit.
      confirms:
        previous && previous.targetType === entry.targetType && previous.categoryId === entry.categoryId && previous.counterpartyAccountId === entry.counterpartyAccountId
          ? previous.confirms + 1
          : 1,
      updatedAt: clock.now(),
    };
    await repos.settings.set(MERCHANT_MEMORY_KEY, memory, clock.now());
    emit?.();
  }

  return { merchantMemoryFor, merchantMemoryForMany, recordMerchantMemory };
}

/** Categories, payment sources, settings and collection preferences. */
export function catalogUseCases(ctx: VaultContext) {
  const { repos, uow, clock, ids, events } = ctx;

  async function createCategory(input: unknown): Promise<Result<Category, AppError>> {
    const parsed = parseInput(categoryInput, input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    if (await repos.categories.nameTaken(v.kind, v.name)) return err({ code: 'conflict', kind: 'duplicate_name', message: 'A category with this name already exists.' });
    const c: Category = { id: ids.uuid(), name: v.name, kind: v.kind, icon: v.icon, isSystem: false, displayOrder: 100, archivedAt: null };
    const now = clock.now();
    await uow.run(async (r) => {
      await r.categories.insert(c, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'category', entityId: c.id, action: 'create', after: c, at: now });
    });
    events.emit('categories');
    return ok(c);
  }

  async function updateCategory(input: unknown): Promise<Result<void, AppError>> {
    const parsed = parseInput(categoryInput.omit({ kind: true }).extend({ id }), input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const before = await repos.categories.findById(v.id);
    if (!before) return err(notFound('category'));
    // Imports, automatic filing and transfer fees find these rows by name.
    if (before.isSystem && v.name !== before.name) return err({ code: 'invariant', rule: 'category.system', message: 'Built-in categories keep their name. You can change the icon.' });
    if (await repos.categories.nameTaken(before.kind, v.name, v.id)) return err({ code: 'conflict', kind: 'duplicate_name', message: 'A category with this name already exists.' });
    const now = clock.now();
    await uow.run(async (r) => {
      await r.categories.update(v.id, { name: v.name, icon: v.icon }, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'category', entityId: v.id, action: 'update', before, after: v, at: now });
    });
    events.emit('categories', 'transactions');
    return ok(undefined);
  }

  /** System categories (Uncategorised, Bank charges) can be neither renamed nor archived. History keeps archived ones. */
  async function setCategoryArchived(categoryId: string, archived: boolean): Promise<Result<void, AppError>> {
    const c = await repos.categories.findById(categoryId);
    if (!c) return err(notFound('category'));
    if (c.isSystem && archived) return err({ code: 'invariant', rule: 'category.system', message: 'This built-in category cannot be archived.' });
    if (!archived && (await repos.categories.nameTaken(c.kind, c.name, c.id))) return err({ code: 'conflict', kind: 'duplicate_name', message: 'A category with this name already exists.' });
    const now = clock.now();
    await uow.run(async (r) => {
      await r.categories.setArchived(categoryId, archived ? now : null, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'category', entityId: categoryId, action: archived ? 'archive' : 'unarchive', at: now });
    });
    events.emit('categories');
    return ok(undefined);
  }

  const sourceInput = z.object({
    name: z.string().trim().min(1, 'Name the payment source.').max(40),
    kind: z.enum(['upi_app', 'debit_card', 'credit_card', 'net_banking', 'wallet_app', 'other']),
    accountIds: z.array(id).min(1, 'Choose at least one account this source pays from.'),
    defaultAccountId: id.nullish(),
  });

  async function savePaymentSource(input: unknown): Promise<Result<PaymentSource, AppError>> {
    const parsed = parseInput(sourceInput.extend({ id: id.optional() }), input);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const defaultId = v.defaultAccountId && v.accountIds.includes(v.defaultAccountId) ? v.defaultAccountId : v.accountIds[0]!;
    const mappings = [...new Set(v.accountIds)].map((accountId) => ({ accountId, isDefault: accountId === defaultId, vpa: null }));
    const now = clock.now();
    const sourceId = v.id ?? ids.uuid();
    const accounts = new Set((await repos.accounts.list()).map((a) => a.id));
    if (mappings.some((m) => !accounts.has(m.accountId))) return err(notFound('account'));
    if ((await repos.paymentSources.list()).some((s) => s.id !== sourceId && s.name.toLowerCase() === v.name.toLowerCase()))
      return err({ code: 'conflict', kind: 'duplicate_name', message: 'A payment source with this name already exists.' });
    await uow.run(async (r) => {
      if (v.id) await r.paymentSources.update(sourceId, { name: v.name, kind: v.kind }, now);
      else await r.paymentSources.insert({ id: sourceId, name: v.name, kind: v.kind, archivedAt: null }, now);
      await r.paymentSources.setMappings(sourceId, mappings, ids.uuid, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'payment_source', entityId: sourceId, action: v.id ? 'update' : 'create', after: { ...v, mappings }, at: now });
    });
    events.emit('paymentSources');
    return ok({ id: sourceId, name: v.name, kind: v.kind, archivedAt: null, mappings });
  }

  async function archivePaymentSource(sourceId: string): Promise<Result<void, AppError>> {
    const now = clock.now();
    await uow.run(async (r) => {
      await r.paymentSources.setArchived(sourceId, now, now);
      await r.audit.record({ id: ids.uuid(), entityType: 'payment_source', entityId: sourceId, action: 'archive', at: now });
    });
    events.emit('paymentSources');
    return ok(undefined);
  }

  async function setCollectionEnabled(source: CollectionSource, enabled: boolean): Promise<Result<void, AppError>> {
    // A build may lack either capability. Permission is asked below.
    const unavailable =
      source === 'account_aggregator' ||
      (enabled && source === 'sms' && !(await paisaAndroid.isSmsReceiverDeclared())) ||
      (enabled && source === 'notification' && !(await paisaAndroid.isNotificationCaptureAvailable()));
    if (unavailable)
      return err({
        code: 'feature_unavailable',
        feature: source === 'sms' ? 'SMS collection' : source === 'notification' ? 'Payment app notifications' : 'Bank connectivity (Account Aggregator)',
        phase: 2,
        message: 'This source is not available in this version. See Transaction collection for why.',
      });
    // Notifications and SMS share one native spool, so both belong to the same profile.
    if (source === 'notification' || source === 'sms') {
      const activeUserId = ctx.userId?.trim() || null;
      const currentOwner = await paisaAndroid.getNotificationOwnerUserId();
      const other = source === 'sms' ? 'notification' : 'sms';
      const otherOn = (await repos.collection.list()).some((h) => h.source === other && h.enabled);
      if (enabled) {
        if (currentOwner && activeUserId && currentOwner !== activeUserId) {
          return err({
            code: 'conflict',
            kind: 'duplicate_name',
            message: 'Automatic capture is already active for another profile on this phone. Turn it off there first so records never mix.',
          });
        }
        if (source === 'sms' && !(await paisaAndroid.requestSmsPermission())) {
          return err({
            code: 'feature_unavailable',
            feature: 'SMS collection',
            phase: 2,
            message: 'Android did not allow SMS access. If it says this is a restricted setting, open Settings → Apps → Paisa, tap ⋮, choose "Allow restricted settings", then try again.',
          });
        }
        if (activeUserId) {
          await paisaAndroid.setNotificationOwnerUserId(activeUserId);
        }
      } else if (activeUserId && currentOwner === activeUserId) {
        if (!otherOn) await paisaAndroid.setNotificationOwnerUserId(null);
      }
      // Every profile on the phone shares these two switches, so only the one that owns capture sets them.
      if (enabled || currentOwner === activeUserId) await paisaAndroid.setCaptureSources({ sms: source === 'sms' ? enabled : otherOn, notification: source === 'notification' ? enabled : otherOn });
    }
    await repos.collection.setEnabled(source, enabled, clock.now());
    events.emit('collection');
    return ok(undefined);
  }

  /** W5: called after the backup file is written (or a restore finished), so history and reminders stay true. */
  async function recordBackup(b: { kind: 'export' | 'restore'; fileName: string; sizeBytes: number | null; sha256: string | null; schemaVersion: number; appVersion: string }) {
    const now = clock.now();
    await repos.review.recordBackup({ id: ids.uuid(), status: 'completed', createdAt: now, ...b }, now);
    events.emit('settings');
  }

  async function setSetting(key: AppSettingKey, value: unknown): Promise<void> {
    await repos.settings.set(key, value, clock.now());
    events.emit('settings');
  }

  const merchantMemory = makeMerchantMemory(repos, clock, () => events.emit('settings'));
  const { merchantMemoryFor, merchantMemoryForMany, recordMerchantMemory } = merchantMemory;

  return {
    listCategories: (kind?: 'expense' | 'income', includeArchived = false) => repos.categories.list({ kind, includeArchived }),
    createCategory,
    updateCategory,
    setCategoryArchived,
    listPaymentSources: () => repos.paymentSources.list(),
    savePaymentSource,
    archivePaymentSource,
    collectionHealth: () => repos.collection.list(),
    setCollectionEnabled,
    getSetting: <T,>(key: AppSettingKey) => repos.settings.get<T>(key),
    setSetting,
    reviewCounts: () => repos.review.counts(),
    merchantMemoryFor,
    merchantMemoryForMany,
    recordMerchantMemory,
    importHistory: () => repos.review.importBatches(50),
    backups: () => repos.review.backups(20),
    recordBackup,
  };
}

export type AppSettingKey = 'privacy_mode' | 'default_account_id' | 'onboarding_completed_at' | 'reduce_motion' | 'auto_lock_minutes' | 'week_start' | 'block_screenshots' | 'merchant_memory' | 'auto_file_captured' | 'pending_confirmed';
