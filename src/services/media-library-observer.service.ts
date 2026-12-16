import {
  addListener,
  type EventSubscription,
  type MediaLibraryAssetsChangeEvent,
} from 'expo-media-library';
import { AppState } from 'react-native';

import { logError } from '@/services/error-log.service';

/**
 * Observa cambios de la mediateca y avisa una sola vez por ráfaga.
 *
 * LÓGICA: mover un archivo dentro de MediaStore dispara varios eventos
 * (`mediaLibraryDidChange`) en poco tiempo. Android no entrega información
 * incremental útil (`hasIncrementalChanges === false`), pero sí permite pedir
 * lo creado desde una marca de agua; iOS entrega ids insertados. El observador
 * agrupa esa pista y la entrega al store, que decide entre la vía rápida y el
 * escaneo completo.
 *
 * Si la app está en segundo plano no dispara trabajo: acumula la pista en
 * `pending`. `AudioBridge` la consume al volver al primer plano, de modo que
 * MediaStore termina de indexar y el evento no se pierde.
 */

/** Milisegundos de calma antes de propagar el evento. */
export const MEDIA_OBSERVER_DEBOUNCE_MS = 300;

/** Pista mínima para que el store elija la vía rápida o la completa. */
export type MediaChangeHints = {
  /** Ids del evento (iOS). En Android viene vacío y se usa la marca de agua. */
  insertedIds: string[];
  /** Borrados/actualizaciones o evento global: requiere reconciliación completa. */
  needsReconcile: boolean;
};

export type MediaChangeWatcher = {
  unsubscribe: () => void;
  /** Devuelve (y limpia) lo acumulado en segundo plano; `null` si no hay nada. */
  consumePending: () => MediaChangeHints | null;
};

function hintsFromEvent(event: MediaLibraryAssetsChangeEvent): MediaChangeHints {
  return {
    insertedIds: [...new Set(event.insertedAssets ?? [])],
    needsReconcile:
      !event.hasIncrementalChanges ||
      (event.deletedAssets?.length ?? 0) > 0 ||
      (event.updatedAssets?.length ?? 0) > 0,
  };
}

function mergeHints(
  current: MediaChangeHints | null,
  incoming: MediaChangeHints
): MediaChangeHints {
  if (!current) {
    return incoming;
  }
  return {
    insertedIds: [...new Set([...current.insertedIds, ...incoming.insertedIds])],
    needsReconcile: current.needsReconcile || incoming.needsReconcile,
  };
}

export function watchMediaLibraryChanges(
  onChange: (hints: MediaChangeHints) => void
): MediaChangeWatcher {
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Ráfaga en curso, ya con el temporizador armado. */
  let buffered: MediaChangeHints | null = null;
  /** Eventos recibidos sin primer plano; los recoge `AudioBridge`. */
  let pending: MediaChangeHints | null = null;

  const flush = () => {
    timer = null;
    const hints = buffered;
    buffered = null;
    if (!hints) {
      return;
    }
    if (AppState.currentState !== 'active') {
      pending = mergeHints(pending, hints);
      return;
    }
    try {
      onChange(hints);
    } catch (error) {
      logError('media-observer', 'onChange', error);
    }
  };

  const schedule = (event: MediaLibraryAssetsChangeEvent) => {
    const incoming = hintsFromEvent(event);
    if (AppState.currentState !== 'active') {
      pending = mergeHints(pending, incoming);
      return;
    }
    buffered = mergeHints(buffered, incoming);
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(flush, MEDIA_OBSERVER_DEBOUNCE_MS);
  };

  let subscription: EventSubscription;
  try {
    subscription = addListener(schedule);
  } catch (error) {
    // Expo Go o un motor sin soporte de eventos: el escaneo de arranque y el
    // manual siguen funcionando, simplemente no hay aviso automático.
    logError('media-observer', 'addListener', error);
    return {
      unsubscribe: () => undefined,
      consumePending: () => null,
    };
  }

  return {
    unsubscribe: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      buffered = null;
      subscription.remove();
    },
    consumePending: () => {
      const current = pending;
      if (!current) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        buffered = null;
        return null;
      }
      const hints = buffered ? mergeHints(current, buffered) : current;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending = null;
      buffered = null;
      return hints;
    },
  };
}
