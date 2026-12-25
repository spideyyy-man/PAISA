import { createAuthService } from '../authService';
import { servicesForVault } from '../../app/composition';
import { fixedClock, memorySecureStore, nodeIds, testCrypto } from '../../../test/platformNode';
import { memoryOpener } from '../../../test/sqliteNode';

async function setup() {
  const opener = memoryOpener();
  const secureStore = memorySecureStore();
  const clock = fixedClock();
  const auth = await createAuthService({ opener, crypto: testCrypto, secureStore, clock, ids: nodeIds });
  return { auth, opener, secureStore, clock };
}

const alice = { phone: '98765 43210', displayName: 'Alice', password: 'green-mango-42', rememberMe: false };

describe('auth service (SECURITY_MODEL)', () => {
  it('signs up, seeds an encrypted vault and returns a recovery code once', async () => {
    const { auth, opener, secureStore } = await setup();
    const r = await auth.signUp(alice);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.value.recoveryCode).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{1,5}){5}$/);
    const cats = await r.value.vault.db.all('SELECT name FROM categories');
    expect(cats.length).toBeGreaterThan(10);
    expect(await r.value.vault.db.all('SELECT * FROM accounts')).toEqual([]);
    expect(opener.files.has(`vault_${r.value.vault.userId}.db`)).toBe(true);
    // No DEK in secure storage without Remember Me; only the registry key.
    expect([...secureStore.items.keys()]).toEqual(['paisa.registry.key']);
  });

  it('says the key is gone only when the registry was locked with another key', async () => {
    const failure = (name: string) => Object.assign(new Error(name), { name });
    for (const [thrown, shown] of [
      ['WrongDatabaseKeyError', 'RegistryKeyMissingError'],
      ['EncryptionUnavailableError', 'EncryptionUnavailableError'],
    ] as const) {
      const secureStore = memorySecureStore();
      const opener = { ...memoryOpener(), open: async () => Promise.reject(failure(thrown)) };
      await expect(createAuthService({ opener, crypto: testCrypto, secureStore, clock: fixedClock(), ids: nodeIds })).rejects.toMatchObject({ name: shown });
      expect(secureStore.items.size).toBe(0);
    }
  });

  it('rejects duplicates and weak input with field errors', async () => {
    const { auth } = await setup();
    await auth.signUp(alice);
    const dup = await auth.signUp({ ...alice, displayName: 'Other' });
    expect(!dup.ok && dup.error.code === 'validation' && dup.error.fieldErrors.phone).toBeTruthy();
    const weak = await auth.signUp({ ...alice, phone: '9123456789', password: '12345678' });
    expect(!weak.ok && weak.error.code === 'validation' && weak.error.fieldErrors.password).toBeTruthy();
  });

  it('signs in with the password; wrong password and unknown phone give the same error', async () => {
    const { auth } = await setup();
    await auth.signUp(alice);
    expect((await auth.signIn({ ...alice })).ok).toBe(true);
    const wrong = await auth.signIn({ ...alice, password: 'nope-nope-1' });
    const unknown = await auth.signIn({ ...alice, phone: '9000000000' });
    expect(!wrong.ok && wrong.error.message).toBe(!unknown.ok && unknown.error.message);
  });

  it('locks out after repeated failures and unlocks after the delay', async () => {
    const { auth, clock } = await setup();
    await auth.signUp(alice);
    for (let i = 0; i < 5; i++) await auth.signIn({ ...alice, password: `wrong-pass-${i}` });
    const locked = await auth.signIn(alice);
    expect(!locked.ok && locked.error).toMatchObject({ code: 'locked_out', message: 'Too many wrong tries. Try again in 30 seconds, or use your recovery code.' });
    clock.advance(31_000);
    expect((await auth.signIn(alice)).ok).toBe(true);
  });

  it('Remember Me resumes without a password; sign-out removes the Keystore copy', async () => {
    const { auth, secureStore } = await setup();
    const r = await auth.signUp({ ...alice, rememberMe: true });
    if (!r.ok) throw new Error();
    const resumed = await auth.resume();
    expect(resumed?.userId).toBe(r.value.vault.userId);
    await auth.signOut(r.value.vault.userId);
    expect(secureStore.items.has(`paisa.dek.${r.value.vault.userId}`)).toBe(false);
    expect(await auth.resume()).toBeNull();
  });

  it('without Remember Me there is nothing to resume', async () => {
    const { auth } = await setup();
    await auth.signUp(alice);
    expect(await auth.resume()).toBeNull();
  });

  it('recovers offline with the recovery code and sets a new password', async () => {
    const { auth } = await setup();
    const r = await auth.signUp(alice);
    if (!r.ok) throw new Error();
    const bad = await auth.recoverWithCode({ phone: alice.phone, recoveryCode: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-A', newPassword: 'blue-lemon-77', rememberMe: false });
    expect(bad.ok).toBe(false);
    const good = await auth.recoverWithCode({ phone: alice.phone, recoveryCode: r.value.recoveryCode.toLowerCase(), newPassword: 'blue-lemon-77', rememberMe: false });
    expect(good.ok).toBe(true);
    expect((await auth.signIn({ ...alice, password: 'blue-lemon-77' })).ok).toBe(true);
    expect((await auth.signIn(alice)).ok).toBe(false);
  });

  it('says how long to wait on the very attempt that locks', async () => {
    const { auth } = await setup();
    await auth.signUp(alice);
    const wrong = () => auth.signIn({ ...alice, password: 'wrong-pass-1' });
    for (let i = 0; i < 4; i++) await wrong();
    const fifth = await wrong();
    expect(!fifth.ok && fifth.error).toMatchObject({ code: 'locked_out', message: expect.stringContaining('30 seconds') });
  });

  it('lets the recovery code in while the password is locked, and unlocks it', async () => {
    const { auth } = await setup();
    const r = await auth.signUp(alice);
    if (!r.ok) throw new Error();
    for (let i = 0; i < 5; i++) await auth.signIn({ ...alice, password: 'wrong-pass-1' });
    expect((await auth.recoverWithCode({ phone: alice.phone, recoveryCode: r.value.recoveryCode, newPassword: 'blue-lemon-77', rememberMe: false })).ok).toBe(true);
    expect((await auth.signIn({ ...alice, password: 'blue-lemon-77' })).ok).toBe(true);
  });

  it('limits wrong recovery codes on their own, without locking the password', async () => {
    const { auth, clock } = await setup();
    const r = await auth.signUp(alice);
    if (!r.ok) throw new Error();
    const recover = (recoveryCode: string) => auth.recoverWithCode({ phone: alice.phone, recoveryCode, newPassword: 'blue-lemon-77', rememberMe: false });
    for (let i = 0; i < 5; i++) await recover('AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-A');
    const locked = await recover(r.value.recoveryCode);
    expect(!locked.ok && locked.error).toMatchObject({ code: 'locked_out', message: 'Too many wrong codes. Try again in 30 seconds.' });
    expect((await auth.signIn(alice)).ok).toBe(true);
    clock.advance(31_000);
    expect((await recover(r.value.recoveryCode)).ok).toBe(true);
  });

  it('explains a mistyped recovery code and does not count it', async () => {
    const { auth } = await setup();
    const r = await auth.signUp(alice);
    if (!r.ok) throw new Error();
    const slip = async (recoveryCode: string) => {
      const x = await auth.recoverWithCode({ phone: alice.phone, recoveryCode, newPassword: 'blue-lemon-77', rememberMe: false });
      return !x.ok && x.error.code === 'validation' ? x.error.fieldErrors.recoveryCode : null;
    };
    for (let i = 0; i < 6; i++) expect(await slip(r.value.recoveryCode.slice(0, -1))).toBe('The code has 26 characters. You entered 25.');
    expect(await slip(`U${r.value.recoveryCode.slice(1)}`)).toMatch(/never contains the letter U/);
    expect(await slip('')).toBe('Enter your recovery code.');
    expect((await auth.recoverWithCode({ phone: alice.phone, recoveryCode: r.value.recoveryCode, newPassword: 'blue-lemon-77', rememberMe: false })).ok).toBe(true);
  });

  it('does not count an empty password as a wrong try when changing it', async () => {
    const { auth } = await setup();
    const r = await auth.signUp(alice);
    if (!r.ok) throw new Error();
    for (let i = 0; i < 6; i++) expect((await auth.changePassword({ userId: r.value.vault.userId, current: '', newPassword: 'blue-lemon-77' })).ok).toBe(false);
    expect((await auth.signIn(alice)).ok).toBe(true);
  });

  it('changing the password needs the current password or recovery code', async () => {
    const { auth } = await setup();
    const r = await auth.signUp(alice);
    if (!r.ok) throw new Error();
    const id = r.value.vault.userId;
    expect((await auth.changePassword({ userId: id, current: 'wrong-pass-1', newPassword: 'blue-lemon-77' })).ok).toBe(false);
    expect((await auth.changePassword({ userId: id, current: alice.password, newPassword: 'blue-lemon-77' })).ok).toBe(true);
    expect((await auth.signIn({ ...alice, password: 'blue-lemon-77' })).ok).toBe(true);
  });

  it("isolates users: one user's key cannot open another's vault", async () => {
    const { auth, opener } = await setup();
    const a = await auth.signUp(alice);
    const b = await auth.signUp({ phone: '9123456780', displayName: 'Bob', password: 'red-apple-99', rememberMe: false });
    if (!a.ok || !b.ok) throw new Error();
    const aKey = opener.files.get(`vault_${a.value.vault.userId}.db`)!.key;
    await expect(opener.open(`vault_${b.value.vault.userId}.db`, aKey)).rejects.toThrow('file is not a database');
    const users = await auth.listUsers();
    expect(users.map((u) => u.displayName)).toEqual(['Alice', 'Bob']);
  });

  it('resets a forgotten user to a fresh encrypted vault with a new recovery code without touching other users', async () => {
    const { auth, opener, secureStore, clock } = await setup();
    const a = await auth.signUp({ ...alice, rememberMe: true });
    const b = await auth.signUp({ phone: '9123456780', displayName: 'Bob', password: 'red-apple-99', rememberMe: false });
    if (!a.ok || !b.ok) throw new Error();
    const oldVaultFile = `vault_${a.value.vault.userId}.db`;
    const svc = servicesForVault(a.value.vault.db, clock, nodeIds);
    await svc.accounts.create({ name: 'Old Bank', kind: 'savings', openingBalance: 50000, openingBalanceDate: '2026-11-01' });
    await a.value.vault.db.close();

    const unconfirmed = await auth.resetForgottenUser({ phone: alice.phone, newPassword: 'fresh-tiger-88', confirmPhrase: 'nope', rememberMe: false });
    expect(!unconfirmed.ok && unconfirmed.error.code === 'validation').toBe(true);
    expect(opener.files.has(oldVaultFile)).toBe(true);

    const reset = await auth.resetForgottenUser({ phone: alice.phone, newPassword: 'fresh-tiger-88', confirmPhrase: 'ERASE', rememberMe: false });
    if (!reset.ok) throw new Error(JSON.stringify(reset.error));
    expect(opener.files.has(oldVaultFile)).toBe(false);
    expect(secureStore.items.has(`paisa.dek.${a.value.vault.userId}`)).toBe(false);
    expect(reset.value.recoveryCode).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{1,5}){5}$/);
    expect(await reset.value.vault.db.all('SELECT * FROM accounts')).toEqual([]);

    // Old password no longer works; new password works; Bob's vault is untouched.
    expect((await auth.signIn(alice)).ok).toBe(false);
    expect((await auth.signIn({ ...alice, password: 'fresh-tiger-88' })).ok).toBe(true);
    expect((await auth.signIn({ phone: '9123456780', password: 'red-apple-99', rememberMe: false })).ok).toBe(true);
  });
});
