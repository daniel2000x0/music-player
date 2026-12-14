import Constants from 'expo-constants';
import type {
  AudioLockScreenOptions,
  AudioMetadata,
  AudioPlaylist,
} from 'expo-audio';
import { AppState } from 'react-native';

import { AUDIO_CONFIG } from '@/services/audio/config';
import { getCurrentSong, getPlaylist } from '@/services/audio/native-playlist';
import { logError } from '@/services/error-log.service';
import type { Song } from '@/types/song';

/**
 * Sesión de medios: notificación, pantalla bloqueada y reintentos.
 *
 * RESPONSABILIDAD ÚNICA: registrar la playlist en la sesión de medios,
 * actualizar sus metadatos y publicar la salud de la integración.
 */

/**
 * Expo Go no aplica los config plugins ni enlaza `AudioControlsService`.
 *
 * LÓGICA: `appOwnership` está obsoleto y vale `null` desde SDK 52, así que
 * solo no basta. Se replica la comprobación de `capabilities`: Expo Go y los
 * development builds con `expo-dev-client` comparten `storeClient` y ninguno
 * enlaza el servicio de medios del APK final.
 */
const IS_EXPO_GO =
  Constants.executionEnvironment === 'storeClient' || Constants.appOwnership === 'expo';

/** Botones visibles: la playlist nativa ofrece anterior/siguiente. */
const LOCK_SCREEN_OPTIONS: AudioLockScreenOptions = {
  showPreviousTrack: true,
  showNextTrack: true,
};

export type LockScreenStatus = 'unknown' | 'active' | 'degraded' | 'unsupported';

export type LockScreenHealth = {
  status: LockScreenStatus;
  /** Reintentos consumidos en el ciclo actual. */
  attempts: number;
  lastError: string | null;
};
let status: LockScreenStatus = IS_EXPO_GO ? 'unsupported' : 'unknown';
let attempts = 0;
let lastError: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let registered = false;
/**
 * ¿La reproducción pidió la sesión de medios? `clearLockScreenControls` lo
 * apaga (stop explícito) para que volver al frente no recree la notificación de
 * una cola detenida.
 */
let wanted = false;
let appStateSubscription: { remove: () => void } | null = null;
const healthListeners = new Set<(health: LockScreenHealth) => void>();

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
}

/** Metadatos que alimentan la sesión de medios. */
function lockScreenMetadata(song: Song): AudioMetadata {
  return {
    title: song.title,
    artist: song.artist,
    albumTitle: song.album || undefined,
    // URI local del arte extraído a la caché (`artwork.service`).
    artworkUrl: song.artwork ?? undefined,
  };
}

function health(): LockScreenHealth {
  return { status, attempts, lastError };
}

/** Notifica a la UI cada cambio de salud (activación, reintento, degradación). */
function emitHealth(): void {
  const snapshot = health();
  for (const listener of healthListeners) {
    try {
      listener(snapshot);
    } catch (error) {
      logError('audio/lock-screen', 'lockScreenHealthListener', error);
    }
  }
}

/** Estado actual de los controles del sistema. */
export function getLockScreenHealth(): LockScreenHealth {
  return health();
}

/** Suscribe un oyente a la salud del lock screen y emite el estado actual. */
export function subscribeLockScreenHealth(
  listener: (health: LockScreenHealth) => void
): () => void {
  healthListeners.add(listener);
  listener(health());
  return () => {
    healthListeners.delete(listener);
  };
}

/** Cancela el reintento pendiente, si lo hay. */
export function cancelLockScreenRetry(): void {
  if (retryTimer !== null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

/** Actualiza la notificación con los metadatos de una pista. */
export function updateLockScreenMetadata(instance: AudioPlaylist, song: Song): void {
  if (IS_EXPO_GO) {
    return;
  }
  try {
    instance.updateLockScreenMetadata(lockScreenMetadata(song));
  } catch (error) {
    logError('audio/lock-screen', 'updateLockScreenMetadata', error);
  }
}

/**
 * Android 12+ prohíbe iniciar servicios desde segundo plano y expo-audio hace
 * `startService` dentro de `setActiveForLockScreen`, así que el nativo lanza
 * `BackgroundServiceStartNotAllowedException`. Mientras la app está en
 * background el intento se difiere hasta volver al frente.
 */
function isBackgrounded(): boolean {
  return AppState.currentState === 'background';
}

/** Al volver al frente hay una oportunidad nueva: reintenta y sale de `degraded`. */
function resumeLockScreen(): void {
  if (IS_EXPO_GO || !wanted || registered) {
    return;
  }
  const instance = getPlaylist();
  const song = getCurrentSong();
  if (instance && song) {
    activateLockScreen(instance, song);
  }
}

/** Suscribe una sola vez el cambio de estado de la app. */
function watchAppState(): void {
  appStateSubscription ??= AppState.addEventListener('change', (next) => {
    if (next === 'active') {
      resumeLockScreen();
    }
  });
}

type RegisterOutcome = 'ok' | 'deferred' | 'failed';

function tryRegister(instance: AudioPlaylist, song: Song): RegisterOutcome {
  if (IS_EXPO_GO) {
    return 'failed';
  }
  if (isBackgrounded()) {
    return 'deferred';
  }
  try {
    instance.setActiveForLockScreen(true, lockScreenMetadata(song), LOCK_SCREEN_OPTIONS);
    return 'ok';
  } catch (error) {
    lastError = messageOf(error);
    logError('audio/lock-screen', 'setActiveForLockScreen', error);
    return 'failed';
  }
}

/** Programa el siguiente reintento o declara la sesión degradada. */
function scheduleRetry(instance: AudioPlaylist, song: Song): void {
  const delay = AUDIO_CONFIG.lockScreenRetryDelaysMs[attempts];
  if (delay === undefined) {
    status = 'degraded';
    emitHealth();
    if (__DEV__) {
      console.warn(
        '[audio/lock-screen] Controles de pantalla de bloqueo degradados tras agotar reintentos:',
        lastError
      );
    }
    return;
  }

  attempts += 1;
  emitHealth();

  retryTimer = setTimeout(() => {
    retryTimer = null;
    // La playlist cambió o se liberó: el reintento ya no tiene sentido.
    if (getPlaylist() !== instance) {
      return;
    }
    const current = getCurrentSong() ?? song;
    attempt(instance, current, false);
  }, delay);
}

/** Un intento de activación; con `resetAttempts` inicia un ciclo nuevo. */
function attempt(instance: AudioPlaylist, song: Song, resetAttempts: boolean): void {
  if (resetAttempts) {
    cancelLockScreenRetry();
    attempts = 0;
    lastError = null;
  }

  if (IS_EXPO_GO) {
    status = 'unsupported';
    emitHealth();
    return;
  }

  const outcome = tryRegister(instance, song);
  if (outcome === 'deferred') {
    // No hubo intento real: no se registra error ni se consume backoff, y la
    // sesión no queda degradada. `resumeLockScreen` abre un ciclo nuevo al
    // volver al frente.
    registered = false;
    return;
  }
  if (outcome === 'ok') {
    registered = true;
    attempts = 0;
    lastError = null;
    status = 'active';
    emitHealth();
    return;
  }

  registered = false;
  scheduleRetry(instance, song);
}

/** Punto de entrada al crear o reconstruir la cola: ciclo de reintentos nuevo. */
export function activateLockScreen(instance: AudioPlaylist, song: Song): void {
  wanted = true;
  watchAppState();
  attempt(instance, song, true);
}

/**
 * Vuelve a registrar la sesión de medios tras conceder el permiso.
 *
 * Android 13+ crea el servicio aunque falte `POST_NOTIFICATIONS`, pero la
 * notificación queda oculta: por eso no basta con esperar al siguiente cambio
 * de pista, hay que volver a publicarla. Se respeta el stop explícito del
 * usuario (`wanted` en `false`) para no resucitar una cola detenida.
 */
export function restoreLockScreenControls(): void {
  if (!wanted) {
    return;
  }
  const instance = getPlaylist();
  const song = getCurrentSong();
  if (!instance || !song) {
    return;
  }
  activateLockScreen(instance, song);
}

/**
 * Reactiva la notificación si se había retirado. Un `degraded` se reintenta
 * con la siguiente reproducción (o al volver al frente), no queda clavado.
 */
export function ensureLockScreenActive(): void {
  const instance = getPlaylist();
  if (!instance || registered) {
    return;
  }
  wanted = true;
  watchAppState();
  const song = getCurrentSong();
  if (song) {
    activateLockScreen(instance, song);
  }
}

/** Retira la notificación de medios y los controles del lock screen. */
export function clearLockScreenControls(): void {
  cancelLockScreenRetry();
  wanted = false;
  registered = false;
  if (status === 'active') {
    // La sesión ya no está registrada: `active` dejaría de ser cierto.
    status = 'unknown';
    emitHealth();
  }
  const instance = getPlaylist();
  if (!instance || IS_EXPO_GO) {
    return;
  }
  try {
    instance.clearLockScreenControls();
  } catch (error) {
    logError('audio/lock-screen', 'clearLockScreenControls', error);
  }
}
