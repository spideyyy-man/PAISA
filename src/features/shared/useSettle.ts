import { useCallback, useLayoutEffect, useRef } from 'react';

/** How long after a list moves that a tap is ignored: it was aimed at the row that was there. */
const SETTLE_MS = 400;

/** `order` names what is drawn, in order; undefined while nothing is. Returns whether the list moved a moment ago. */
export function useSettle(order: string | undefined): () => boolean {
  const settledAt = useRef(0);
  const last = useRef(order);
  useLayoutEffect(() => {
    if (last.current !== undefined && order !== last.current) settledAt.current = Date.now();
    last.current = order;
  }, [order]);
  return useCallback(() => Date.now() - settledAt.current < SETTLE_MS, []);
}
