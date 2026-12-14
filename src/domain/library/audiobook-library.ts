import { sortAudiobookChapters } from '@/domain/library/audiobooks';
import type {
  Audiobook,
  AudiobookFile,
  AudiobookProgress,
  AudiobookSourceType,
  AudiobookType,
} from '@/types/audiobook';
import type { Song } from '@/types/song';

/**
 * Construye la vista de libros con sus capítulos ya hidratados.
 *
 * LÓGICA: el repositorio devuelve metadatos + ids de capítulos; el store ya
 * tiene todas las canciones en memoria. Unir aquí evita consultas N+1 y
 * conserva la identidad real de cada pista (ids, favoritos, playlists).
 */

export type AudiobookRecord = {
  id: number;
  title: string;
  author: string;
  narrator: string | null;
  series: string | null;
  artwork: string | null;
  chapterIds: number[];
  /** Campos propios del libro; opcionales para registros mínimos de prueba. */
  description?: string | null;
  audiobookType?: AudiobookType;
  sourceType?: AudiobookSourceType;
  sourceUri?: string | null;
  detectionMethod?: string | null;
  detectionConfidence?: number;
  manuallyClassified?: boolean;
  files?: AudiobookFile[];
};

export function buildAudiobooks(
  records: readonly AudiobookRecord[],
  songs: readonly Song[],
  progress: readonly AudiobookProgress[] = []
): Audiobook[] {
  const songsById = new Map(songs.map((song) => [song.id, song]));
  const progressById = new Map(progress.map((entry) => [entry.audiobookId, entry]));

  return records
    .map((record) => {
      const chapters = sortAudiobookChapters(
        record.chapterIds
          .map((id) => songsById.get(id))
          .filter(
            (song): song is Song =>
              song !== undefined && song.isAvailable && song.isAudiobook
          )
      );
      return {
        id: record.id,
        title: record.title,
        author: record.author,
        narrator: record.narrator,
        series: record.series,
        description: record.description ?? null,
        artwork: record.artwork ?? chapters.find((chapter) => chapter.artwork)?.artwork ?? null,
        audiobookType: record.audiobookType ?? 'unknown',
        sourceType: record.sourceType ?? 'scan',
        sourceUri: record.sourceUri ?? null,
        detectionMethod: record.detectionMethod ?? null,
        detectionConfidence: record.detectionConfidence ?? 0,
        manuallyClassified: record.manuallyClassified ?? false,
        files: record.files ?? [],
        chapters,
        totalDuration: chapters.reduce((sum, chapter) => sum + chapter.duration, 0),
        progress: progressById.get(record.id) ?? null,
      };
    })
    .filter((book) => book.chapters.length > 0);
}

export type AudiobookPlaybackStatus = 'not-started' | 'in-progress' | 'completed';

export type AudiobookPlayback = {
  /** Segundos escuchados del libro completo (capítulos anteriores + posición). */
  playedSeconds: number;
  /** Progreso normalizado entre 0 y 1. */
  fraction: number;
  /** Porcentaje visible; se queda en 99 hasta que el libro se marca terminado. */
  percent: number;
  status: AudiobookPlaybackStatus;
  /** Capítulo donde se reanudaría la escucha, si sigue disponible. */
  resumeChapter: Song | null;
};

const EMPTY_PLAYBACK: AudiobookPlayback = {
  playedSeconds: 0,
  fraction: 0,
  percent: 0,
  status: 'not-started',
  resumeChapter: null,
};

/**
 * Traduce el progreso guardado (posición de un capítulo) al progreso del
 * libro completo. Un solo archivo `.m4b` es un capítulo, así que en ese caso
 * coincide con la posición dentro del archivo; una saga con capítulos suma
 * los anteriores para que la tarjeta muestre el avance real del libro.
 */
export function getAudiobookPlayback(book: Audiobook): AudiobookPlayback {
  const { progress } = book;
  if (!progress) {
    return { ...EMPTY_PLAYBACK };
  }

  const resumeChapter =
    progress.songId === null
      ? null
      : book.chapters.find((chapter) => chapter.id === progress.songId) ?? null;

  if (progress.completed) {
    return {
      playedSeconds: book.totalDuration,
      fraction: 1,
      percent: 100,
      status: 'completed',
      resumeChapter,
    };
  }

  if (!resumeChapter) {
    return { ...EMPTY_PLAYBACK, resumeChapter };
  }

  const index = book.chapters.indexOf(resumeChapter);
  const previousSeconds = book.chapters
    .slice(0, Math.max(0, index))
    .reduce((sum, chapter) => sum + chapter.duration, 0);
  const positionSeconds = Math.min(
    Math.max(progress.positionSeconds, 0),
    resumeChapter.duration
  );
  const playedSeconds = previousSeconds + positionSeconds;
  const fraction =
    book.totalDuration > 0 ? Math.min(1, playedSeconds / book.totalDuration) : 0;
  const status: AudiobookPlaybackStatus =
    playedSeconds > 2 ? 'in-progress' : 'not-started';

  return {
    playedSeconds,
    fraction,
    // El 100 % se reserva para `completed`: si aún no se ha terminado, la
    // tarjeta nunca muestra un libro al 100 % que siga en curso.
    percent: Math.min(99, Math.round(fraction * 100)),
    status,
    resumeChapter,
  };
}
