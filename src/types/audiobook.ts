import type { Song } from '@/types/song';

/**
 * Modelos de la biblioteca de audiolibros.
 *
 * LÓGICA: un audiolibro es una entidad propia (no un álbum). Agrupa capítulos
 * que comparten libro y autor, y guarda sus propios metadatos editables
 * (autor, narrador, serie). Las pistas siguen viviendo en `songs` para
 * conservar ids, favoritos, playlists e historial.
 */
export type Audiobook = {
  /** Id interno del libro en SQLite. */
  id: number;
  title: string;
  author: string;
  narrator: string | null;
  series: string | null;
  /** Portada propia o la primera disponible de sus capítulos. */
  artwork: string | null;
  /** Capítulos disponibles, en orden narrativo. */
  chapters: Song[];
  totalDuration: number;
  /** Posición guardada para «Continuar escuchando»; `null` si no hay. */
  progress: AudiobookProgress | null;
};

/** Posición guardada de un audiolibro para «Continuar escuchando». */
export type AudiobookProgress = {
  audiobookId: number;
  /** Último capítulo escuchado; `null` si ya no existe. */
  songId: number | null;
  positionSeconds: number;
  /** Duración conocida del capítulo en el momento de guardar. */
  durationSeconds: number;
  completed: boolean;
  updatedAt: number;
};

/** Metadatos editables del libro. */
export type AudiobookPatch = {
  title?: string;
  author?: string;
  narrator?: string | null;
  series?: string | null;
};
