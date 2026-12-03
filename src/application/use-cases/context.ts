import type { EventBus } from '../../shared/events';
import type { Clock, Ids } from '../ports/platform';
import type { UnitOfWork, VaultRepositories } from '../ports/repositories';

/** Everything a vault-scoped use case may touch. Built per unlocked vault, so it cannot reach another user's data. */
export type VaultContext = {
  repos: VaultRepositories;
  uow: UnitOfWork;
  clock: Clock;
  ids: Ids;
  events: EventBus;
  /** Active unlocked vault owner ID, used to isolate OS notification spool ownership per local user. */
  userId?: string;
  /** Device-level multi-user predicate (`auth.listUsers().length > 1`) for OS notification privacy redaction. */
  isMultiUserDevice?: () => Promise<boolean> | boolean;
};
