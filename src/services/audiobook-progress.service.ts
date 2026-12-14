import { audiobookRepository } from '@/data/repositories/audiobook.repository';
import { logError } from '@/services/error-log.service';
import { useLibraryStore } from '@/stores/library.store';
import { usePlayerStore } from '@/stores/player.store';
import {
  getPlaybackDuration,
  getPlaybackPosition,
  subscribePlaybackProgress,
} from '@/stores/playback-progress';

/**
 * Puente entre el reproductor y `audiobook_progress`.
 *
 * LÓGICA: no hay un segundo motor de audio. Se observa la canción actual del
 * reproductor; si pertenece a un libro (`song.audiobookId`), se guarda la
 * posición para «Continuar escuchando». Las escrituras se espacian para no
 * competir con el resto de SQLite en cada tick de 500 ms.
 */
const SAVE_INTERVAL_MS = 5_000;
const COMPLETION_MARGIN_SECONDS = 3;

let started = false;
let currentNodeId: number | null = null;
let lastSavedAt = 0;
let lastSavedPosition = 0;

function resolveBookId(songId: number | null): number | null {
  if (songId === null) {
    return null;
  }
  const song = useLibraryStore.getState().songs.find((item) => item.id === songId);
  return song?.audiobookId ?? null;
}

function save(force: boolean): void {
  if (currentNodeId === null) {
    return;
  }
  const now = Date.now();
  const position = getPlaybackPosition();
  if (!force && now - lastSavedAt < SAVE_INTERVAL_MS) {
    return;
  }
  if (!force && Math.abs(position - lastSavedPosition) < 1) {
    return;
  }
  // El libro se resuelve contra la biblioteca actual en cada escritura: un
  // escaneo o una reclasificación puede haber borrado el libro (o movido el
  // capítulo) mientras suena, y el id cacheado dejaba de existir en
  // `audiobooks` (violación de clave foránea).
  const bookId = resolveBookId(currentNodeId);
  if (bookId === null) {
    lastSavedAt = now;
    return;
  }
  const duration = getPlaybackDuration();
  const completed = duration > 0 && position >= duration - COMPLETION_MARGIN_SECONDS;
  const progress = {
    audiobookId: bookId,
    songId: currentNodeId,
    positionSeconds: position,
    durationSeconds: duration,
    completed,
    updatedAt: now,
  };
  lastSavedAt = now;
  lastSavedPosition = position;
  useLibraryStore.getState().recordAudiobookProgress(progress);
  void audiobookRepository
    .saveProgress(progress)
    .catch((error: unknown) =>
      logError('audiobook-progress', 'saveProgress', error)
    );
}

/** Empieza a observar el reproductor; llamadas repetidas no duplican nada. */
export function startAudiobookProgressTracking(): () => void {
  if (started) {
    return () => undefined;
  }
  started = true;

  const flush = () => save(true);

  const unsubscribePlayer = usePlayerStore.subscribe((state) => {
    const songId = state.currentSong?.id ?? null;
    if (songId === currentNodeId) {
      if (!state.isPlaying) {
        flush();
      }
      return;
    }
    // Cambio de pista: cierra la anterior antes de mover el puntero.
    flush();
    currentNodeId = songId;
    lastSavedAt = 0;
    lastSavedPosition = 0;
  });

  const unsubscribeProgress = subscribePlaybackProgress(() => {
    if (usePlayerStore.getState().isPlaying) {
      save(false);
    }
  });

  // Estado inicial por si la música ya estaba sonando al montar la app.
  const initial = usePlayerStore.getState();
  currentNodeId = initial.currentSong?.id ?? null;

  return () => {
    unsubscribePlayer();
    unsubscribeProgress();
    started = false;
  };
}
