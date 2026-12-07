import type { SQLiteDatabase } from 'expo-sqlite';

/**
 * Cola global de transacciones SQLite.
 *
 * LÓGICA: SQLite admite una sola transacción por conexión. Varias rutas de la
 * app (hidratación, escaneo, migración heredada, progreso de audiolibros,
 * edición de metadatos) pueden solaparse al arrancar y provocar
 * «cannot start a transaction within a transaction». Esta cola serializa las
 * transacciones: cada una espera a que la anterior haga commit o rollback
 * antes de abrir la suya.
 *
 * IMPORTANTE: no llames a `runInTransaction` dentro del callback de otra
 * `runInTransaction`; se quedaría esperando a la cola que ella misma bloquea.
 * Encadena las operaciones después (`await` externo), como ya hace el
 * repositorio de audiolibros con `reclassify` → `rebuild`.
 */
let tail: Promise<unknown> = Promise.resolve();

export function runInTransaction(
  db: SQLiteDatabase,
  task: () => Promise<void>
): Promise<void> {
  const run = tail.then(() => db.withTransactionAsync(task));
  // La cola nunca se rompe: un fallo de una transacción no bloquea las demás.
  tail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}
