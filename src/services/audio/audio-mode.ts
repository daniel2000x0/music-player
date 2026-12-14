import { setAudioModeAsync } from 'expo-audio';

import { tr } from '@/i18n';
import { getCurrentLanguage } from '@/i18n/current-language';
import { restoreLockScreenControls } from '@/services/audio/lock-screen';
import { AUDIO_CONFIG } from '@/services/audio/config';
import { getCapabilities, setPermissionSnapshot } from '@/services/capabilities';
import { logError } from '@/services/error-log.service';
import {
  getNotificationPermissionState,
  hasExplainedPermission,
  markPermissionExplained,
  openNotificationSettings,
  requestNotificationPermission as requestSystemNotificationPermission,
  type NotificationPermissionState,
} from '@/services/permissions/notification-permission.service';
import { useNoticeStore } from '@/stores/notice.store';

/**
 * Configuración del modo de audio y política del permiso de notificaciones.
 *
 * RESPONSABILIDAD ÚNICA: preparar la sesión de audio para reproducción en
 * segundo plano y decidir CUÁNDO se explica o se pide el permiso. La consulta,
 * la petición y la clasificación del permiso viven en
 * `permissions/notification-permission.service`.
 *
 * Los fallos de configuración se reintentan con espera acotada y quedan en
 * `error_logs`; no se propaga la excepción porque un build sin soporte no debe
 * impedir reproducir.
 */

/** El aviso se ofrece una sola vez por instalación: no se insiste al reproducir. */
let notificationPromptShown = false;

/**
 * Último estado conocido del permiso.
 *
 * Permite distinguir una revocación manual (concedido → denegado mientras la
 * app estaba en segundo plano) de un arranque en el que ya estaba denegado,
 * sin avisar de más en cada inicio.
 */
let lastKnownGranted: boolean | null = null;

let configuring: Promise<void> | null = null;

async function applyAudioMode(attempt: number): Promise<void> {
  try {
    // `doNotMix` es obligatorio para que Android asocie la sesión de medios a
    // la playlist (requisito documentado de `setActiveForLockScreen`).
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    });
  } catch (error) {
    logError('audio/mode', 'setAudioModeAsync', error);
    const delay = AUDIO_CONFIG.audioModeRetryDelaysMs[attempt];
    if (delay === undefined) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    await applyAudioMode(attempt + 1);
  }
}

/**
 * Configura la sesión de audio una sola vez.
 *
 * RENDIMIENTO: el puente de React puede montarse varias veces; se comparte la
 * misma promesa en vuelo y se evita repetir la llamada nativa.
 */
export function configureAudioSession(): Promise<void> {
  if (!configuring) {
    configuring = applyAudioMode(0).finally(() => {
      configuring = null;
    });
  }
  return configuring;
}

/**
 * Publica el estado real del permiso en `capabilities`.
 *
 * `UNAVAILABLE` conserva el último valor conocido: un fallo puntual al leer el
 * permiso no debe hacer que la UI lo muestre como denegado.
 */
function publishNotificationPermission(state: NotificationPermissionState): boolean {
  if (state === 'UNAVAILABLE') {
    return lastKnownGranted ?? getCapabilities()['playback.notifications'];
  }
  const granted = state === 'GRANTED';
  setPermissionSnapshot({ notifications: granted });
  lastKnownGranted = granted;
  return granted;
}

/** Aviso accionable cuando el permiso falta o fue revocado (deduplicado por código). */
function pushNotificationWarning(): void {
  const language = getCurrentLanguage();
  useNoticeStore.getState().push({
    code: AUDIO_CONFIG.notificationNoticeCode,
    severity: 'warning',
    title: tr(language, 'Notificaciones desactivadas'),
    message: tr(
      language,
      'Sin notificaciones, los controles del sistema no aparecerán. Actívalas en los ajustes del sistema.'
    ),
    action: {
      label: tr(language, 'Abrir ajustes'),
      onPress: openNotificationSettings,
    },
  });
}

/**
 * Relee el estado real del permiso sin abrir diálogos.
 *
 * Se llama al montar el puente y cada vez que la app vuelve a primer plano:
 * sin esto la app «olvidaba» el permiso en cada arranque, la UI lo mostraba
 * como denegado y volvía a ofrecerlo aunque ya estuviera concedido.
 */
export async function hydrateNotificationPermission(): Promise<void> {
  const wasGranted = lastKnownGranted ?? getCapabilities()['playback.notifications'];
  const state = await getNotificationPermissionState();
  if (state === 'UNAVAILABLE') {
    // Web o Expo Go: el permiso no controla la reproducción de esta app.
    return;
  }

  const granted = publishNotificationPermission(state);
  if (granted) {
    // Si el permiso ya estaba concedido, el aviso pendiente sobra.
    useNoticeStore.getState().dismiss(AUDIO_CONFIG.notificationNoticeCode);
    if (!wasGranted) {
      // Se concedió (posiblemente desde Ajustes): recupera la notificación de
      // una reproducción que ya estaba en curso.
      restoreLockScreenControls();
    }
    return;
  }

  if (wasGranted) {
    // El usuario revocó el permiso mientras la app estaba en segundo plano.
    pushNotificationWarning();
  }
}

/**
 * Pide permiso de notificaciones en Android (API 33+).
 *
 * El servicio comparte la petición en vuelo y no llama al sistema si el
 * permiso ya está concedido. Aquí solo se publica el resultado y, si se
 * concedió, se recupera la sesión de medios.
 */
export async function requestNotificationPermission(): Promise<void> {
  const state = await requestSystemNotificationPermission();
  if (state === 'UNAVAILABLE') {
    return;
  }

  const granted = publishNotificationPermission(state);
  if (granted) {
    useNoticeStore.getState().dismiss(AUDIO_CONFIG.notificationNoticeCode);
    restoreLockScreenControls();
    return;
  }
  if (__DEV__) {
    console.warn(
      '[audio/mode] Permiso de notificaciones denegado: los controles de reproducción podrían no mostrarse.'
    );
  }
}

/**
 * Ofrece el permiso de notificaciones en contexto, una vez por instalación.
 *
 * LÓGICA (`M-01`): pedirlo al montar la app no explica para qué sirve y el
 * usuario lo deniega sin información. Aquí se explica en la primera
 * reproducción y se ofrecen acciones:
 * - `NOT_DETERMINED`/`DENIED` → explicación + «Permitir» (el sistema aún puede
 *   mostrar el diálogo).
 * - `BLOCKED` → el diálogo ya no aparecerá: solo «Abrir ajustes».
 * - `GRANTED`/`UNAVAILABLE` → nada que ofrecer (Expo Go no controla esta app).
 * El estado «ya explicado» se persiste para no repetirlo en cada arranque.
 */
async function offerNotificationPermission(): Promise<void> {
  if (notificationPromptShown) {
    return;
  }
  if (getCapabilities()['playback.notifications']) {
    return;
  }
  notificationPromptShown = true;

  // Primero el estado real: si ya está concedido no hay nada que ofrecer.
  const state = await getNotificationPermissionState();
  if (state === 'GRANTED') {
    publishNotificationPermission(state);
    useNoticeStore.getState().dismiss(AUDIO_CONFIG.notificationNoticeCode);
    return;
  }
  if (state === 'UNAVAILABLE') {
    return;
  }

  // Denegado de forma permanente: el sistema ya no mostrará el diálogo, así
  // que insistir es inútil. Se ofrece la única salida real (Ajustes) una vez
  // por sesión, aunque la explicación inicial ya se haya mostrado.
  if (state === 'BLOCKED') {
    pushNotificationWarning();
    return;
  }

  // `asked` se marca antes de mostrar: si el usuario ignora el aviso, se respeta.
  if (await hasExplainedPermission()) {
    return;
  }
  await markPermissionExplained();

  const language = getCurrentLanguage();
  useNoticeStore.getState().push({
    code: AUDIO_CONFIG.notificationNoticeCode,
    severity: 'info',
    title: tr(language, 'Controles en la pantalla de bloqueo'),
    message: tr(
      language,
      'Permite las notificaciones para controlar la reproducción desde la pantalla de bloqueo y la barra de notificaciones.'
    ),
    action: {
      label: tr(language, 'Permitir'),
      onPress: () => void grantNotificationPermission(),
    },
  });
}

/** Aviso contextual desde el puente de React (no bloquea la reproducción). */
export function promptNotificationPermission(): void {
  void offerNotificationPermission();
}

/** Resuelve el diálogo del sistema y actualiza el aviso con el resultado. */
async function grantNotificationPermission(): Promise<void> {
  await requestNotificationPermission();
  if (getCapabilities()['playback.notifications']) {
    useNoticeStore.getState().dismiss(AUDIO_CONFIG.notificationNoticeCode);
    return;
  }
  pushNotificationWarning();
}
