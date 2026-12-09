import type { EventBus } from '../../shared/events';
import type { Clock, Ids, TrackerPort } from '../ports/platform';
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
  /** Optional tracker port: when set, successful transaction persistence fires the local notification. */
  tracker?: TrackerPort;
  /** Optional account-name resolver so the tracker can label "HDFC Savings" alongside the tx. */
  resolveAccountLabel?: (accountId: string | null) => Promise<string | null>;
};

/** Builds a shallow context that carries the platform port over the use-case factory. */
export function attachPlatformPorts(
  base: VaultContext,
  ports: { tracker?: TrackerPort; resolveAccountLabel?: (accountId: string | null) => Promise<string | null> },
): VaultContext {
  return { ...base, ...ports };
}
