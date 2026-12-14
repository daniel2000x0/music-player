import { getDatabase } from '@/data/db/database';

/**
 * Estado del aviso contextual del permiso de notificaciones.
 *
 * `pending` → todavía no se ofreció; `asked` → ya se ofreció una vez.
 * Se guarda en `app_settings` (fuera del JSON de ajustes) para que el aviso no
 * reaparezca en cada arranque: el flag en memoria del módulo de audio se
 * reinicia con el proceso.
 */
export type NotificationPromptState = 'pending' | 'asked';

const SETTINGS_KEY = 'notification_prompt';

async function getNotificationPromptState(): Promise<NotificationPromptState> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
    SETTINGS_KEY
  );
  return row?.value === 'asked' ? 'asked' : 'pending';
}

async function setNotificationPromptState(state: NotificationPromptState): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    SETTINGS_KEY,
    state
  );
}

export const notificationPromptRepository = {
  get: getNotificationPromptState,
  set: setNotificationPromptState,
};
