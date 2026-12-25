import { createAuthService } from '../authService';
import { servicesForVault } from '../../app/composition';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { memoryOpener } from '../../../test/sqliteNode';

const alice = { phone: '98765 43210', displayName: 'Alice', password: 'green-mango-42', rememberMe: false };

async function setup() {
  const opener = memoryOpener();
  const clock = fixedClock();
  const auth = await createAuthService({ opener, crypto: testCrypto, secureStore: memorySecureStore(), clock, ids: nodeIds });
  const r = await auth.signUp(alice);
  if (!r.ok) throw new Error();
  const { vault, recoveryCode } = r.value;
  const services = servicesForVault(vault.db, clock, nodeIds);
  const acct = await services.accounts.create({ name: 'SBI', kind: 'savings', openingBalance: 1000000, openingBalanceDate: '2026-11-01' });
  if (!acct.ok) throw new Error();
  const food = (await services.catalog.listCategories('expense')).find((c) => c.name === 'Food & Dining')!.id;
  const swiggy = await services.transactions.create({ type: 'expense', amount: 45000, accountId: acct.value.id, categoryId: food, description: 'Swiggy', occurredAt: Date.parse('2026-11-03T08:00:00Z'), tzOffsetMin: 330 });
  if (!swiggy.ok) throw new Error();
  await services.transactions.recordRefund({ refundOfId: swiggy.value.id, amount: 5000, accountId: acct.value.id, occurredAt: Date.parse('2026-11-04T08:00:00Z'), tzOffsetMin: 330 });
  return { auth, opener, clock, vault, recoveryCode, services, acct: acct.value };
}

const balance = async (services: ReturnType<typeof servicesForVault>, id: string) => {
  const r = await services.accounts.get(id);
  if (!r.ok) throw new Error(r.error.message);
  return r.value.calculated;
};

describe('backup and restore (W5)', () => {
  it('exports an encrypted file that reveals nothing readable', async () => {
    const s = await setup();
    const wrong = await s.auth.exportBackup({ userId: s.vault.userId, password: 'nope-nope-1', db: s.vault.db, appVersion: '1.0.0' });
    expect(!wrong.ok && wrong.error.code).toBe('validation');
    const b = await s.auth.exportBackup({ userId: s.vault.userId, password: alice.password, db: s.vault.db, appVersion: '1.0.0' });
    if (!b.ok) throw new Error(b.error.message);
    expect(b.value.fileName).toBe('paisa-2026-11-15.paisabackup');
    for (const leak of ['Swiggy', '"SBI', '9876543210', 'Alice']) expect(b.value.text).not.toContain(leak);
    expect(s.auth.inspectBackup(b.value.text)).toEqual({ ok: true, value: { createdAt: s.clock.now(), appVersion: '1.0.0' } });
    expect(s.auth.inspectBackup('{"format":"other"}').ok).toBe(false);
  });

  it('replaces my data from a backup made with my old password; a failure leaves data untouched', async () => {
    const s = await setup();
    const b = await s.auth.exportBackup({ userId: s.vault.userId, password: alice.password, db: s.vault.db, appVersion: '1.0.0' });
    if (!b.ok) throw new Error();
    // Changes after the backup, then a password change.
    await s.services.accounts.correctOpeningBalance({ accountId: s.acct.id, correctedOpeningBalance: 2000000 });
    expect(await balance(s.services, s.acct.id)).toBe(2000000 - 45000 + 5000);
    expect((await s.auth.changePassword({ userId: s.vault.userId, current: alice.password, newPassword: 'blue-guava-77' })).ok).toBe(true);

    // Tampered file: rejected, current data still there.
    const tampered = b.value.text.replace(/"payload":"(.)/, (_m, c: string) => `"payload":"${c === 'A' ? 'B' : 'A'}`);
    const bad = await s.auth.restoreReplace({ userId: s.vault.userId, password: 'blue-guava-77', fileText: tampered, secret: alice.password, rememberMe: false, closeCurrent: async () => undefined });
    expect(bad.ok).toBe(false);
    expect(await balance(s.services, s.acct.id)).toBe(1960000);

    let closed = false;
    const r = await s.auth.restoreReplace({ userId: s.vault.userId, password: 'blue-guava-77', fileText: b.value.text, secret: alice.password, rememberMe: false, closeCurrent: async () => void (closed = true) });
    if (!r.ok) throw new Error(r.error.message);
    expect(closed).toBe(true);
    const restored = servicesForVault(r.value.db, s.clock, nodeIds);
    expect(await balance(restored, s.acct.id)).toBe(1000000 - 45000 + 5000);
    const tx = await restored.transactions.search({}, null, 10);
    expect(tx.items.map((t) => t.type).sort()).toEqual(['expense', 'refund']);
    expect(s.opener.files.has(`vault_${s.vault.userId}.db`)).toBe(false);
    // Sign-in afterwards opens the restored vault.
    const again = await s.auth.signIn({ phone: alice.phone, password: 'blue-guava-77', rememberMe: false });
    expect(again.ok && (await again.value.db.all('SELECT id FROM transactions')).length).toBe(2);
  });

  it('restores as a new user (signed out) with the recovery code, then refuses a second copy', async () => {
    const s = await setup();
    const b = await s.auth.exportBackup({ userId: s.vault.userId, password: alice.password, db: s.vault.db, appVersion: '1.0.0' });
    if (!b.ok) throw new Error();
    const other = await createAuthService({ opener: memoryOpener(), crypto: testCrypto, secureStore: memorySecureStore(), clock: s.clock, ids: nodeIds });
    expect((await other.restoreAsNewUser({ fileText: b.value.text, secret: 'wrong-secret-9', newPassword: 'new-pass-word-5', rememberMe: false })).ok).toBe(false);
    const r = await other.restoreAsNewUser({ fileText: b.value.text, secret: s.recoveryCode.toLowerCase(), newPassword: 'new-pass-word-5', rememberMe: false });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.vault.displayName).toBe('Alice');
    expect(r.value.recoveryCode).not.toBe(s.recoveryCode);
    const restored = servicesForVault(r.value.vault.db, s.clock, nodeIds);
    expect(await balance(restored, s.acct.id)).toBe(960000);
    const dup = await other.restoreAsNewUser({ fileText: b.value.text, secret: alice.password, newPassword: 'new-pass-word-5', rememberMe: false });
    expect(!dup.ok && dup.error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/Lost recovery code.*finish or skip setup.*Settings > Restore/) });
  });

  it('gets the data back after password and code are lost: erase the locked space, then restore the backup', async () => {
    const s = await setup();
    const b = await s.auth.exportBackup({ userId: s.vault.userId, password: alice.password, db: s.vault.db, appVersion: '1.0.0' });
    if (!b.ok) throw new Error();
    const erased = await s.auth.resetForgottenUser({ phone: alice.phone, newPassword: 'fresh-tiger-88', confirmPhrase: 'ERASE', rememberMe: false });
    if (!erased.ok) throw new Error(erased.error.message);
    const r = await s.auth.restoreReplace({ userId: erased.value.vault.userId, password: 'fresh-tiger-88', fileText: b.value.text, secret: alice.password, rememberMe: false, closeCurrent: async () => undefined });
    if (!r.ok) throw new Error(r.error.message);
    expect(await balance(servicesForVault(r.value.db, s.clock, nodeIds), s.acct.id)).toBe(960000);
  });

  it('refuses to replace my data with someone else’s backup', async () => {
    const s = await setup();
    const bob = await s.auth.signUp({ ...alice, phone: '91234 56789', displayName: 'Bob' });
    if (!bob.ok) throw new Error();
    const b = await s.auth.exportBackup({ userId: bob.value.vault.userId, password: alice.password, db: bob.value.vault.db, appVersion: '1.0.0' });
    if (!b.ok) throw new Error();
    const r = await s.auth.restoreReplace({ userId: s.vault.userId, password: alice.password, fileText: b.value.text, secret: alice.password, rememberMe: false, closeCurrent: async () => undefined });
    expect(!r.ok && r.error.message).toMatch(/different phone number/);
  });
});

describe('security completion (W6)', () => {
  it('regenerates the recovery code: the new one works, the old one stops working', async () => {
    const s = await setup();
    const code = await s.auth.regenerateRecoveryCode({ userId: s.vault.userId, password: alice.password });
    if (!code.ok) throw new Error();
    const oldTry = await s.auth.recoverWithCode({ phone: alice.phone, recoveryCode: s.recoveryCode, newPassword: 'x-new-pass-1', rememberMe: false });
    expect(oldTry.ok).toBe(false);
    const newTry = await s.auth.recoverWithCode({ phone: alice.phone, recoveryCode: code.value, newPassword: 'x-new-pass-1', rememberMe: false });
    expect(newTry.ok).toBe(true);
  });

  it('recovery still works after a password change (KDF params are kept)', async () => {
    const s = await setup();
    let calls = 0;
    const calibrate = testCrypto.calibrate;
    testCrypto.calibrate = async () => ({ m: 19456 + 1024 * ++calls, t: 2, p: 1, v: 19 });
    try {
      expect((await s.auth.changePassword({ userId: s.vault.userId, current: alice.password, newPassword: 'blue-guava-77' })).ok).toBe(true);
    } finally {
      testCrypto.calibrate = calibrate;
    }
    expect((await s.auth.recoverWithCode({ phone: alice.phone, recoveryCode: s.recoveryCode, newPassword: 'x-new-pass-1', rememberMe: false })).ok).toBe(true);
  });

  it('deletes only my data after the password is confirmed', async () => {
    const s = await setup();
    const bob = await s.auth.signUp({ ...alice, phone: '91234 56789', displayName: 'Bob' });
    if (!bob.ok) throw new Error();
    expect((await s.auth.deleteUser({ userId: s.vault.userId, password: 'wrong-pass-1' })).ok).toBe(false);
    expect((await s.auth.deleteUser({ userId: s.vault.userId, password: alice.password })).ok).toBe(true);
    expect(s.opener.files.has(`vault_${s.vault.userId}.db`)).toBe(false);
    expect((await s.auth.listUsers()).map((u) => u.displayName)).toEqual(['Bob']);
    expect((await s.auth.signIn({ phone: alice.phone, password: alice.password, rememberMe: false })).ok).toBe(false);
    expect(await s.auth.resume()).toBeNull();
  });
});

describe('backup reminder', () => {
  it('asks for a backup once there is data, and stops after one is recorded', async () => {
    const s = await setup();
    expect((await s.services.notifications.list()).map((n) => n.id)).toContain('backup');
    await s.services.catalog.recordBackup({ kind: 'export', fileName: 'paisa.paisabackup', sizeBytes: 10, sha256: 'a'.repeat(64), schemaVersion: 1, appVersion: '1.0.0' });
    expect((await s.services.notifications.list()).map((n) => n.id)).not.toContain('backup');
    s.clock.advance(31 * 86_400_000);
    expect((await s.services.notifications.list()).find((n) => n.id === 'backup')?.title).toBe('Time for a new backup');
  });
});
