import type { SQLiteDatabase } from 'expo-sqlite';

import { runInTransaction } from '@/data/db/transaction';

/**
 * SQLite rechaza una segunda transacción mientras la primera sigue abierta.
 * La cola de `runInTransaction` debe serializarlas para que nunca coincidan.
 */
function makeDb() {
  let active = false;
  const withTransactionAsync = jest.fn(async (task: () => Promise<void>) => {
    if (active) {
      throw new Error('cannot start a transaction within a transaction');
    }
    active = true;
    try {
      await task();
    } finally {
      active = false;
    }
  });
  return { withTransactionAsync } as unknown as SQLiteDatabase & {
    withTransactionAsync: jest.Mock;
  };
}

describe('runInTransaction', () => {
  it('serializa transacciones concurrentes en orden de llegada', async () => {
    const db = makeDb();
    const order: string[] = [];

    const first = runInTransaction(db, async () => {
      order.push('a-in');
      await Promise.resolve();
      order.push('a-out');
    });
    const second = runInTransaction(db, async () => {
      order.push('b-in');
      order.push('b-out');
    });

    await Promise.all([first, second]);

    expect(order).toEqual(['a-in', 'a-out', 'b-in', 'b-out']);
    expect(db.withTransactionAsync).toHaveBeenCalledTimes(2);
  });

  it('no bloquea las transacciones siguientes si una falla', async () => {
    const db = makeDb();

    await expect(
      runInTransaction(db, async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    await expect(runInTransaction(db, async () => undefined)).resolves.toBeUndefined();
  });
});
