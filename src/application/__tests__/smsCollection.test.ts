import { paisaAndroid, type NativeNotificationEvent } from '../../../modules/paisa-android';
import { boot, enterVault } from '../../app/sessionController';
import { useSession } from '../../app/state/session';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { memoryOpener } from '../../../test/sqliteNode';

async function signedInServices() {
  await boot({
    opener: memoryOpener(),
    crypto: testCrypto,
    secureStore: memorySecureStore(),
    clock: fixedClock(Date.parse('2026-11-20T06:30:00Z')),
    ids: nodeIds,
    files: { pickText: async () => null, saveText: async () => null },
    screen: { setBlocked: async () => undefined },
    appVersion: '1.0.0',
  });
  const u = await useSession.getState().auth!.signUp({ phone: '9876543210', displayName: 'Asha', password: 'green-mango-42', rememberMe: false });
  if (!u.ok) throw new Error('signup failed');
  await enterVault(u.value.vault);
  return { services: useSession.getState().services!, userId: u.value.vault.userId };
}

/** Fakes the native spool: one owner, items readable only by that owner. */
function fakeSpool(items: NativeNotificationEvent[]) {
  const state = { owner: null as string | null, items };
  jest.spyOn(paisaAndroid, 'getNotificationOwnerUserId').mockImplementation(async () => state.owner);
  jest.spyOn(paisaAndroid, 'setNotificationOwnerUserId').mockImplementation(async (id) => {
    if (state.owner !== id) state.items = [];
    state.owner = id;
  });
  jest.spyOn(paisaAndroid, 'drainNotificationSpool').mockImplementation(async (id) => (id === state.owner ? [...state.items] : []));
  jest.spyOn(paisaAndroid, 'acknowledgeNotificationSpool').mockImplementation(async (id, ids) => {
    if (id === state.owner) state.items = state.items.filter((e) => !ids.includes(e.eventId));
  });
  return state;
}

const bankSms: NativeNotificationEvent = {
  eventId: 'sms-1',
  packageName: 'sms:AX-HDFCBK-S',
  title: null,
  body: 'Rs.500.00 debited from A/c XX1122 on 20-11-26 to VPA cafe@okaxis. UPI Ref 611122223333',
  postedAt: Date.parse('2026-11-20T11:00:00+05:30'),
  parserVersion: 'kotlin-nl-2',
};

describe('Automatic capture per build (link vs Play)', () => {
  afterEach(() => jest.restoreAllMocks());

  test('a link build refuses payment notifications, which Play Protect blocks on sideloaded installs', async () => {
    jest.spyOn(paisaAndroid, 'isNotificationCaptureAvailable').mockResolvedValue(false);
    const { services } = await signedInServices();
    const res = await services.catalog.setCollectionEnabled('notification', true);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('feature_unavailable');
  });

  test('a build without SMS support refuses to turn SMS on', async () => {
    jest.spyOn(paisaAndroid, 'isSmsReceiverDeclared').mockResolvedValue(false);
    const { services } = await signedInServices();
    const res = await services.catalog.setCollectionEnabled('sms', true);
    expect(res.ok).toBe(false);
  });

  test('denied permission keeps SMS off and explains restricted settings', async () => {
    jest.spyOn(paisaAndroid, 'isSmsReceiverDeclared').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'requestSmsPermission').mockResolvedValue(false);
    const { services } = await signedInServices();
    const res = await services.catalog.setCollectionEnabled('sms', true);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.message).toMatch(/Allow restricted settings/);
    expect((await services.catalog.collectionHealth()).find((h) => h.source === 'sms')?.enabled).toBe(false);
  });

  test('a bank SMS is ingested as an sms transaction even with notification access off', async () => {
    jest.spyOn(paisaAndroid, 'isSmsReceiverDeclared').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'requestSmsPermission').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'isNotificationAccessEnabled').mockResolvedValue(false);
    const spool = fakeSpool([]);
    const { services, userId } = await signedInServices();
    await services.accounts.create({ name: 'Asha HDFC', institution: 'HDFC', kind: 'savings', last4: '1122', openingBalance: 100000, openingBalanceDate: '2026-11-01' });

    expect((await services.catalog.setCollectionEnabled('sms', true)).ok).toBe(true);
    expect(spool.owner).toBe(userId);
    spool.items = [bankSms];

    const drained = await services.reminders.drainNativeNotifications((item) => services.ingestion.ingestObservation(item));
    expect(drained).toBe(1);
    expect(spool.items).toHaveLength(0);
    // Signed-in vaults file captured payments automatically.
    const txs = (await services.transactions.search({}, null, 10)).items;
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({ type: 'expense' });
  });

  test('turning notifications off keeps the spool owner while SMS is still on', async () => {
    jest.spyOn(paisaAndroid, 'isNotificationCaptureAvailable').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'isSmsReceiverDeclared').mockResolvedValue(true);
    jest.spyOn(paisaAndroid, 'requestSmsPermission').mockResolvedValue(true);
    const spool = fakeSpool([]);
    const { services, userId } = await signedInServices();
    await services.catalog.setCollectionEnabled('notification', true);
    await services.catalog.setCollectionEnabled('sms', true);
    await services.catalog.setCollectionEnabled('notification', false);
    expect(spool.owner).toBe(userId);
  });
});
