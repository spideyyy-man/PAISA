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
};
