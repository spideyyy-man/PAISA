import { useCallback, useEffect, useRef, useState } from 'react';
import type { DataTopic } from '../shared/events';
import { useSession } from './state/session';

export type QueryState<T> = { status: 'loading'; data?: undefined } | { status: 'ready'; data: T } | { status: 'error'; message: string; data?: T };

/**
 * Loads data through a use case and refetches when a use case reports a change on `topics`.
 * The database stays the single source of truth (ARCHITECTURE §8): nothing is cached globally.
 */
export function useQuery<T>(load: () => Promise<T>, topics: DataTopic[], deps: unknown[] = []) {
  const events = useSession((s) => s.services?.events);
  const [state, setState] = useState<QueryState<T>>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const seq = useRef(0);

  const run = useCallback(async (isRefresh = false) => {
    const id = ++seq.current;
    if (isRefresh) setRefreshing(true);
    try {
      const data = await loadRef.current();
      if (id === seq.current) setState({ status: 'ready', data });
    } catch (e) {
      if (id === seq.current) setState((prev) => ({ status: 'error', message: e instanceof Error ? e.message : 'Could not load data.', data: prev.data }));
    } finally {
      if (isRefresh) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    setState({ status: 'loading' });
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    if (!events) return;
    return events.subscribe((changed) => {
      if (topics.some((t) => changed.has(t))) void run();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, run]);

  return { state, refetch: () => run(true), refreshing };
}

/** Unwraps a Result-returning use case for useQuery (throws the user-safe message). */
export async function unwrap<T>(p: Promise<{ ok: true; value: T } | { ok: false; error: { message: string } }>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
