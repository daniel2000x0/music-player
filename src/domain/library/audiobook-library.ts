import { sortAudiobookChapters } from '@/domain/library/audiobooks';
import type { Audiobook, AudiobookProgress } from '@/types/audiobook';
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
        artwork: record.artwork ?? chapters.find((chapter) => chapter.artwork)?.artwork ?? null,
        chapters,
        totalDuration: chapters.reduce((sum, chapter) => sum + chapter.duration, 0),
        progress: progressById.get(record.id) ?? null,
      };
    })
    .filter((book) => book.chapters.length > 0);
}
