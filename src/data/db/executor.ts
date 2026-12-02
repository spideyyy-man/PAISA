export type SqlValue = string | number | null | Uint8Array;

/** The only way any code talks to SQLite. Implemented over expo-sqlite (device) and better-sqlite3 (tests). */
export interface SqlExecutor {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>;
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  get<T>(sql: string, params?: readonly SqlValue[]): Promise<T | null>;
  /** BEGIN IMMEDIATE … COMMIT; any throw rolls back. Nested calls join the outer transaction. */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** What a driver must provide; transactions and serialisation are added by `createExecutor`. */
export interface RawDriver {
  exec(sql: string): Promise<void>;
  run(sql: string, params: readonly SqlValue[]): Promise<{ changes: number }>;
  all<T>(sql: string, params: readonly SqlValue[]): Promise<T[]>;
  close(): Promise<void>;
}

/**
 * One connection, one queue. A transaction holds the queue, so no statement from elsewhere can
 * interleave with it. (expo-sqlite's exclusive transactions open a second connection, which would
 * not carry the SQLCipher key; this keeps everything on the keyed connection.)
 */
export function createExecutor(driver: RawDriver): SqlExecutor {
  let tail: Promise<unknown> = Promise.resolve();
  let closed = false;
  let savepointSeq = 0;

  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(new Error('Database is closed'));
    const next = tail.then(job, job);
    tail = next.catch(() => undefined);
    return next;
  };

  const direct = (inTx: boolean): SqlExecutor => {
    const self: SqlExecutor = {
      exec: (sql) => driver.exec(sql),
      run: (sql, params = []) => driver.run(sql, params),
      all: (sql, params = []) => driver.all(sql, params),
      get: async <T,>(sql: string, params: readonly SqlValue[] = []) => (await driver.all<T>(sql, params))[0] ?? null,
      transaction: async (fn) => {
        if (!inTx) throw new Error('unreachable');
        const sp = `sp_${++savepointSeq}`;
        await driver.exec(`SAVEPOINT ${sp}`);
        try {
          const result = await fn(self);
          await driver.exec(`RELEASE SAVEPOINT ${sp}`);
          return result;
        } catch (e) {
          await driver.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`).catch(() => undefined);
          throw e;
        }
      },
      close: () => Promise.reject(new Error('Cannot close inside a transaction')),
    };
    return self;
  };
  const txExecutor = direct(true);
  const plain = direct(false);

  return {
    exec: (sql) => enqueue(() => plain.exec(sql)),
    run: (sql, params) => enqueue(() => plain.run(sql, params)),
    all: (sql, params) => enqueue(() => plain.all(sql, params)),
    get: (sql, params) => enqueue(() => plain.get(sql, params)),
    transaction: (fn) =>
      enqueue(async () => {
        await driver.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(txExecutor);
          await driver.exec('COMMIT');
          return result;
        } catch (e) {
          await driver.exec('ROLLBACK').catch(() => undefined);
          throw e;
        }
      }),
    close: () =>
      enqueue(async () => {
        closed = true;
        await driver.close();
      }),
  };
}
