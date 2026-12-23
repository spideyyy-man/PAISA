import { migrate } from '../src/data/db/migrate';
import { vaultMigrations } from '../src/data/db/migrations/vault';
import { seedVault } from '../src/data/db/seedVault';
import { vaultRepositories, vaultUnitOfWork } from '../src/data/repositories/vaultRepositories';
import { createVaultServices } from '../src/app/composition';
import { createEventBus, fixedClock, nodeIds } from './platformNode';
import { nodeExecutor } from './sqliteNode';

/** A migrated, seeded vault on in-memory SQLite plus all vault use cases. */
export async function makeVault(opts?: { userId?: string; isMultiUserDevice?: () => Promise<boolean> | boolean; autoFile?: boolean }) {
  const userId = opts?.userId ?? '00000000-0000-4000-8000-000000000001';
  const db = nodeExecutor();
  const clock = fixedClock();
  await migrate(db, vaultMigrations, clock.now);
  await seedVault(db, userId, nodeIds.uuid, clock.now());
  const events = createEventBus();
  const ctx = {
    repos: vaultRepositories(db),
    uow: vaultUnitOfWork(db),
    clock,
    ids: nodeIds,
    events,
    userId,
    isMultiUserDevice: opts?.isMultiUserDevice,
  };
  // Off unless asked for, so tests of the manual classify path see captured payments as they arrive.
  if (!opts?.autoFile) await ctx.repos.settings.set('auto_file_captured', false, clock.now());
  const services = createVaultServices(ctx);
  const category = async (name: string) => (await ctx.repos.categories.list()).find((c) => c.name === name)!.id;
  return { db, clock, ctx, ...services, category };
}

export const when = (iso: string) => ({ occurredAt: Date.parse(iso), tzOffsetMin: 330 });
