export type DataTopic = 'accounts' | 'transactions' | 'categories' | 'paymentSources' | 'settings' | 'collection' | 'profile';

type Listener = (topics: ReadonlySet<DataTopic>) => void;

/** Use cases emit after a successful commit; view-model hooks refetch. */
export function createEventBus() {
  const listeners = new Set<Listener>();
  return {
    emit(...topics: DataTopic[]) {
      const set = new Set(topics);
      for (const l of [...listeners]) l(set);
    },
    subscribe(l: Listener) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    clear() {
      listeners.clear();
    },
  };
}

export type EventBus = ReturnType<typeof createEventBus>;
