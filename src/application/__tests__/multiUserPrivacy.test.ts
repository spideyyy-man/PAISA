import { paisaAndroid, type NativeNotificationEvent } from '../../../modules/paisa-android';
import { boot, deleteMyData, enterVault, switchUser } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { memoryOpener } from '../../../test/sqliteNode';

describe('Multi-user notification spool isolation & OS reminder redaction (SEC-02, SEC-03)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('non-owner local profile receives 0 spooled notifications and cannot acknowledge or hijack owner queue, and deleting owner clears binding', async () => {
    let nativeOwner: string | null = null;
    let spooled: NativeNotificationEvent[] = [
      {
        eventId: 'evt-user-a-1',
        packageName: 'com.google.android.apps.nbu.paisa.user',
        title: 'Paid ₹350.00 to Cafe',
        body: 'Paid via SBI A/c XX1122. UTR: 611122223333',
        postedAt: Date.parse('2026-11-20T11:00:00+05:30'),
        parserVersion: 'kotlin-nl-2',
      },
    ];

    jest.spyOn(paisaAndroid, 'isNotificationCaptureAvailable').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'isNotificationAccessEnabled').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'getNotificationOwnerUserId').mockImplementation(async () => nativeOwner);
    jest.spyOn(paisaAndroid, 'setNotificationOwnerUserId').mockImplementation(async (nextId) => {
      if (nativeOwner !== nextId) {
        spooled = nextId === null ? [] : spooled;
      }
      nativeOwner = nextId;
    });
    const drainSpy = jest.spyOn(paisaAndroid, 'drainNotificationSpool').mockImplementation(async (callerId) => {
      return nativeOwner && callerId === nativeOwner ? [...spooled] : [];
    });
    const ackSpy = jest.spyOn(paisaAndroid, 'acknowledgeNotificationSpool').mockImplementation(async (callerId, ids) => {
      if (nativeOwner && callerId === nativeOwner) {
        const set = new Set(ids);
        spooled = spooled.filter((e) => !set.has(e.eventId));
      }
    });

    const opener = memoryOpener();
    const clock = fixedClock(Date.parse('2026-11-20T06:30:00Z'));
    await boot({
      opener,
      crypto: testCrypto,
      secureStore: memorySecureStore(),
      clock,
      ids: nodeIds,
      files: { pickText: async () => null, saveText: async () => null },
      screen: { setBlocked: async () => undefined },
      appVersion: '1.0.0',
    });

    const auth = useSession.getState().auth!;
    const userA = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    expect(userA.ok).toBe(true);
    if (!userA.ok) return;
    await enterVault(userA.value.vault);

    const servicesA = useSession.getState().services!;
    const sbiA = await servicesA.accounts.create({
      name: 'Asha SBI',
      institution: 'SBI',
      kind: 'savings',
      last4: '1122',
      openingBalance: 100000,
      openingBalanceDate: '2026-11-01',
    });
    expect(sbiA.ok).toBe(true);

    // Asha enables notification collection -> binds Asha as notification owner
    const enableA = await servicesA.catalog.setCollectionEnabled('notification', true);
    expect(enableA.ok).toBe(true);
    expect(nativeOwner).toBe(userA.value.vault.userId);

    // Switch to second local user (Rohan) on the same phone
    await switchUser();
    const userB = await auth.signUp({ phone: '9876543211', displayName: 'Rohan', password: 'blue-river-99', rememberMe: false });
    expect(userB.ok).toBe(true);
    if (!userB.ok) return;
    await enterVault(userB.value.vault);

    const servicesB = useSession.getState().services!;
    await servicesB.accounts.create({
      name: 'Rohan HDFC',
      institution: 'HDFC',
      kind: 'savings',
      last4: '1122',
      openingBalance: 100000,
      openingBalanceDate: '2026-11-01',
    });

    // Rohan cannot hijack notification capture while Asha owns it
    const hijackAttempt = await servicesB.catalog.setCollectionEnabled('notification', true);
    expect(hijackAttempt.ok).toBe(false);
    expect(nativeOwner).toBe(userA.value.vault.userId);

    // Even if Rohan's drainNativeNotifications is invoked, 0 items are drained or acknowledged
    const drainedByB = await servicesB.reminders.drainNativeNotifications((item) => servicesB.ingestion.ingestObservation(item));
    expect(drainedByB).toBe(0);
    expect(spooled).toHaveLength(1);
    expect((await servicesB.transactions.search({}, null, 10)).items).toHaveLength(0);

    // Asha signs back in and drains her queued notification cleanly
    await switchUser();
    const signInA = await auth.signIn({ phone: '9876543210', password: 'green-mango-42', rememberMe: false });
    expect(signInA.ok).toBe(true);
    if (!signInA.ok) return;
    await enterVault(signInA.value);

    const servicesA2 = useSession.getState().services!;
    const drainedByA = await servicesA2.reminders.drainNativeNotifications((item) => servicesA2.ingestion.ingestObservation(item));
    expect(drainedByA).toBe(1);
    expect(drainSpy).toHaveBeenCalledWith(userA.value.vault.userId);
    expect(ackSpy).toHaveBeenCalledWith(userA.value.vault.userId, ['evt-user-a-1']);
    expect(spooled).toHaveLength(0);
    expect((await servicesA2.transactions.search({}, null, 10)).items).toHaveLength(1);

    // Deleting Asha's profile clears native notification ownership so Rohan can later enable it cleanly
    const deleted = await deleteMyData('green-mango-42');
    expect(deleted.ok).toBe(true);
    expect(nativeOwner).toBeNull();
  });

  test('OS daily reconciliation reminder includes account name for a single local user and automatically redacts account names when >1 local user exists', async () => {
    const scheduledBodies: string[] = [];
    jest.spyOn(paisaAndroid, 'scheduleDailyReminder').mockImplementation(async (_h, _m, _en, _title, body) => {
      scheduledBodies.push(body);
      return true;
    });
    jest.spyOn(paisaAndroid, 'cancelDailyReminder').mockResolvedValue();

    const opener = memoryOpener();
    const clock = fixedClock(Date.parse('2026-11-20T06:30:00Z'));
    await boot({
      opener,
      crypto: testCrypto,
      secureStore: memorySecureStore(),
      clock,
      ids: nodeIds,
      files: { pickText: async () => null, saveText: async () => null },
      screen: { setBlocked: async () => undefined },
      appVersion: '1.0.0',
    });

    const auth = useSession.getState().auth!;
    const u1 = await auth.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
    if (!u1.ok) throw new Error('u1 signup failed');
    await enterVault(u1.value.vault);

    const s1 = useSession.getState().services!;
    await s1.accounts.create({ name: 'Private Salary Account', kind: 'savings', openingBalance: 500000, openingBalanceDate: '2026-11-01' });

    // Single user on device -> account name is permitted
    await s1.reminders.syncSchedule();
    expect(scheduledBodies.at(-1)).toBe("Check Private Salary Account against today's balance.");

    // Add second local user on device
    await switchUser();
    const u2 = await auth.signUp({ phone: '9876543211', displayName: 'Rohan', password: 'blue-river-99', rememberMe: false });
    if (!u2.ok) throw new Error('u2 signup failed');
    await enterVault(u2.value.vault);

    const s2 = useSession.getState().services!;
    await s2.accounts.create({ name: 'Rohan Secret Vault Account', kind: 'savings', openingBalance: 300000, openingBalanceDate: '2026-11-01' });

    // Multi-user device -> syncSchedule and updateSettings automatically redact private account names!
    await s2.reminders.syncSchedule();
    expect(scheduledBodies.at(-1)).toBe('Open Paisa to reconcile your accounts for today.');
    expect(scheduledBodies.at(-1)).not.toContain('Rohan Secret Vault Account');

    await s2.reminders.updateSettings({ hour: 20, minute: 0 });
    expect(scheduledBodies.at(-1)).toBe('Open Paisa to reconcile your accounts for today.');
  });
});
