import Constants from 'expo-constants';
import { requestNotificationPermissionsAsync } from 'expo-audio';
import { Linking, PermissionsAndroid, Platform } from 'react-native';

import {
  NOTIFICATION_PERMISSION_DEFAULT,
  notificationPermissionRepository,
  type NotificationPermissionRecord,
} from '@/data/repositories/notification-permission.repository';
import { notificationPromptRepository } from '@/data/repositories/notification-prompt.repository';
import { logError } from '@/services/error-log.service';

/**
 * Permiso de notificaciones de reproducción (Android 13+).
 *
 * RESPONSABILIDAD ÚNICA: consultar, pedir y clasificar `POST_NOTIFICATIONS`.
 * El sistema operativo es la fuente de verdad; la persistencia local solo
 * desempata los estados que Android no puede distinguir al consultar
 * («nunca pedido» / «denegado» / «bloqueado»).
 *
 * Reglas:
 * - Consultar nunca abre un diálogo.
 * - Pedir solo se hace cuando la app lo justifica (primera reproducción).
 * - Si el permiso ya está concedido, pedir es un no-op: nunca se vuelve a
 *   mostrar el diálogo de un permiso ya aprobado.
 * - En Expo Go el permiso pertenece a Expo Go, no a Mi Música: el estado es
 *   `UNAVAILABLE` y no se pide nada.
 */

/** Android 13 (API 33) es la primera versión que exige `POST_NOTIFICATIONS`. */
const ANDROID_NOTIFICATION_PERMISSION_API = 33;

/**
 * Expo Go aplica sus propios permisos y no enlaza `AudioControlsService`, así
 * que el permiso de notificaciones no controla la reproducción de esta app.
 */
const IS_EXPO_GO =
  Constants.executionEnvironment === 'storeClient' || Constants.appOwnership === 'expo';

/**
 * Estados expuestos a la app.
 *
 * - `GRANTED`: el sistema confirma el permiso (o no hace falta: iOS, API < 33).
 * - `NOT_DETERMINED`: el diálogo del sistema nunca se mostró.
 * - `DENIED`: se denegó, pero Android todavía permite volver a preguntar.
 * - `BLOCKED`: denegado de forma permanente; solo se puede activar en Ajustes.
 * - `UNAVAILABLE`: el entorno no permite resolver el permiso (web, Expo Go) o
 *   la consulta nativa falló.
 */
export type NotificationPermissionState =
  | 'GRANTED'
  | 'NOT_DETERMINED'
  | 'DENIED'
  | 'BLOCKED'
  | 'UNAVAILABLE';

/** Registro en memoria: evita releer SQLite en cada reanudación de la app. */
let record: NotificationPermissionRecord | null = null;
/** Petición en vuelo: dos toques seguidos comparten un solo diálogo. */
let requesting: Promise<NotificationPermissionState> | null = null;

/** ¿Este dispositivo/versión exige `POST_NOTIFICATIONS` para notificar? */
export function isNotificationPermissionRequired(): boolean {
  return (
    Platform.OS === 'android' &&
    typeof Platform.Version === 'number' &&
    Platform.Version >= ANDROID_NOTIFICATION_PERMISSION_API
  );
}

async function readRecord(): Promise<NotificationPermissionRecord> {
  if (record) {
    return record;
  }
  try {
    record = await notificationPermissionRepository.get();
  } catch (error) {
    // Sin persistencia el peor caso es clasificar como «no pedido»: la
    // consulta real al sistema sigue siendo válida.
    logError('permissions/notifications', 'notificationPermissionRepository.get', error);
    return NOTIFICATION_PERMISSION_DEFAULT;
  }
  return record;
}

async function persistRecord(next: NotificationPermissionRecord): Promise<void> {
  if (
    record &&
    record.asked === next.asked &&
    record.canAskAgain === next.canAskAgain
  ) {
    return;
  }
  record = next;
  try {
    await notificationPermissionRepository.set(next);
  } catch (error) {
    logError('permissions/notifications', 'notificationPermissionRepository.set', error);
  }
}

/**
 * Consulta el permiso nativo sin abrir diálogos.
 *
 * Devuelve `null` cuando el sistema no pudo responder: el llamador conserva
 * el último estado conocido en lugar de degradar por un fallo puntual.
 */
async function checkNativePermission(): Promise<boolean | null> {
  try {
    return await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
    );
  } catch (error) {
    logError('permissions/notifications', 'PermissionsAndroid.check', error);
    return null;
  }
}

/**
 * Estado real del permiso.
 *
 * Nunca abre un diálogo. Consulta el sistema y, si está denegado, usa el
 * historial persistido solo para distinguir `NOT_DETERMINED`/`DENIED`/`BLOCKED`.
 */
export async function getNotificationPermissionState(): Promise<NotificationPermissionState> {
  if (Platform.OS === 'web') {
    return 'UNAVAILABLE';
  }
  if (!isNotificationPermissionRequired()) {
    // iOS y Android < 13 muestran los controles sin este permiso.
    return 'GRANTED';
  }
  if (IS_EXPO_GO) {
    return 'UNAVAILABLE';
  }

  const granted = await checkNativePermission();
  if (granted === null) {
    return 'UNAVAILABLE';
  }
  if (granted) {
    // Concedido: el historial deja de importar y se corrige solo si el usuario
    // bloqueó antes y luego activó el permiso desde Ajustes.
    await persistRecord({ asked: true, canAskAgain: true });
    return 'GRANTED';
  }

  const current = await readRecord();
  if (!current.asked) {
    return 'NOT_DETERMINED';
  }
  return current.canAskAgain ? 'DENIED' : 'BLOCKED';
}

async function runRequest(): Promise<NotificationPermissionState> {
  if (Platform.OS === 'web') {
    return 'UNAVAILABLE';
  }
  if (!isNotificationPermissionRequired()) {
    return 'GRANTED';
  }
  if (IS_EXPO_GO) {
    return 'UNAVAILABLE';
  }

  // Nunca se abre el diálogo de un permiso ya concedido.
  const granted = await checkNativePermission();
  if (granted === null) {
    return 'UNAVAILABLE';
  }
  if (granted) {
    await persistRecord({ asked: true, canAskAgain: true });
    return 'GRANTED';
  }

  try {
    const response = await requestNotificationPermissionsAsync();
    const accepted = response.granted === true;
    const canAskAgain = response.canAskAgain !== false;
    await persistRecord({ asked: true, canAskAgain: accepted ? true : canAskAgain });
    if (accepted) {
      return 'GRANTED';
    }
    return canAskAgain ? 'DENIED' : 'BLOCKED';
  } catch (error) {
    logError('permissions/notifications', 'requestNotificationPermissionsAsync', error);
    return 'UNAVAILABLE';
  }
}

/**
 * Pide el permiso al sistema (Android 13+).
 *
 * Comparte la promesa en vuelo: dos acciones seguidas —o un doble toque— no
 * abren dos diálogos. Si el permiso ya está concedido no llama al nativo.
 */
export function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (!requesting) {
    requesting = runRequest().finally(() => {
      requesting = null;
    });
  }
  return requesting;
}

/** ¿La app ya explicó el permiso antes de pedirlo? */
export async function hasExplainedPermission(): Promise<boolean> {
  try {
    return (await notificationPromptRepository.get()) === 'asked';
  } catch (error) {
    logError('permissions/notifications', 'notificationPromptRepository.get', error);
    return false;
  }
}

/** Marca la explicación antes de mostrarla: ignorar el aviso también se respeta. */
export async function markPermissionExplained(): Promise<void> {
  try {
    await notificationPromptRepository.set('asked');
  } catch (error) {
    logError('permissions/notifications', 'notificationPromptRepository.set', error);
  }
}

/** Abre los ajustes del sistema: única salida cuando el permiso está bloqueado. */
export function openNotificationSettings(): void {
  void Linking.openSettings();
}
