import { getDatabase } from '@/data/db/database';

/**
 * Historial del diálogo del permiso de notificaciones.
 *
 * Android no distingue en tiempo de consulta entre «nunca se pidió», «el
 * usuario denegó» y «el usuario bloqueó el permiso»: `checkSelfPermission`
 * solo devuelve concedido o denegado. `expo-audio` devuelve `canAskAgain`
 * únicamente después de mostrar el diálogo, así que el resultado se guarda
 * aquí para poder clasificar el estado en los siguientes arranques.
 *
 * IMPORTANTE: este registro NO es la fuente de verdad del permiso. Solo
 * desempata los estados denegados; `GRANTED` siempre se lee del sistema.
 *
 * `asked` → ya se mostró el diálogo del sistema al menos una vez.
 * `canAskAgain` → el último diálogo indicó que aún se puede volver a pedir
 * (en Android 13+, tras dos rechazos el sistema deja de mostrarlo).
 */
export type NotificationPermissionRecord = {
  asked: boolean;
  canAskAgain: boolean;
};

export const NOTIFICATION_PERMISSION_DEFAULT: NotificationPermissionRecord = {
  asked: false,
  canAskAgain: true,
};

const SETTINGS_KEY = 'notification_permission';

/** Normaliza el JSON guardado: una fila vacía o corrupta equivale a «no pedido». */
function parseRecord(raw: string | null | undefined): NotificationPermissionRecord {
  if (!raw) {
    return NOTIFICATION_PERMISSION_DEFAULT;
  }
  try {
    const value = JSON.parse(raw) as Partial<NotificationPermissionRecord> | null;
    if (!value || typeof value !== 'object') {
      return NOTIFICATION_PERMISSION_DEFAULT;
    }
    return {
      asked: value.asked === true,
      canAskAgain: value.canAskAgain !== false,
    };
  } catch {
    return NOTIFICATION_PERMISSION_DEFAULT;
  }
}

async function getNotificationPermissionRecord(): Promise<NotificationPermissionRecord> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
    SETTINGS_KEY
  );
  return parseRecord(row?.value);
}

async function setNotificationPermissionRecord(
  record: NotificationPermissionRecord
): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    SETTINGS_KEY,
    JSON.stringify(record)
  );
}

export const notificationPermissionRepository = {
  get: getNotificationPermissionRecord,
  set: setNotificationPermissionRecord,
};
