import type { Song } from '@/types/song';

/**
 * Modelos de la biblioteca de audiolibros.
 *
 * LÓGICA: un audiolibro es una entidad propia (no un álbum). Agrupa capítulos
 * que comparten libro y autor, y guarda sus propios metadatos editables
 * (autor, narrador, serie). Las pistas siguen viviendo en `songs` para
 * conservar ids, favoritos, playlists e historial.
 *
 * Un libro puede ser de dos tipos que coexisten en la biblioteca:
 * - `single_file`: un único archivo con el libro completo (p. ej. un `.m4b`).
 * - `multi_chapter`: varios archivos que son capítulos del mismo libro.
 * `unknown` es un estado transitorio que exige confirmación manual: nunca se
 * fusiona ni se parte automáticamente sin evidencia.
 */
export const AUDIOBOOK_TYPES = ['single_file', 'multi_chapter', 'unknown'] as const;
export type AudiobookType = (typeof AUDIOBOOK_TYPES)[number];

/** Origen de un libro: detectado por escaneo, importado o marcado a mano. */
export const AUDIOBOOK_SOURCE_TYPES = ['scan', 'manual', 'import'] as const;
export type AudiobookSourceType = (typeof AUDIOBOOK_SOURCE_TYPES)[number];

export function isAudiobookType(value: unknown): value is AudiobookType {
  return value === 'single_file' || value === 'multi_chapter' || value === 'unknown';
}

export function isAudiobookSourceType(value: unknown): value is AudiobookSourceType {
  return value === 'scan' || value === 'manual' || value === 'import';
}

export type Audiobook = {
  /** Id interno del libro en SQLite. */
  id: number;
  title: string;
  author: string;
  narrator: string | null;
  series: string | null;
  description: string | null;
  /** Portada propia o la primera disponible de sus capítulos. */
  artwork: string | null;
  /** Tipo de libro; determina cómo se muestra y se reproduce. */
  audiobookType: AudiobookType;
  /** Origen del libro y URI de la fuente/carpeta que lo produjo. */
  sourceType: AudiobookSourceType;
  sourceUri: string | null;
  /** Método y confianza de la clasificación que creó o actualizó el libro. */
  detectionMethod: string | null;
  detectionConfidence: number;
  /** `true` si el tipo lo fijó el usuario y no debe sobrescribirse solo. */
  manuallyClassified: boolean;
  /** Inventario de archivos que forman el libro. */
  files: AudiobookFile[];
  /** Capítulos disponibles, en orden narrativo. */
  chapters: Song[];
  totalDuration: number;
  /** Posición guardada para «Continuar escuchando»; `null` si no hay. */
  progress: AudiobookProgress | null;
};

/**
 * Archivo físico que forma parte de un libro.
 *
 * LÓGICA: separa el inventario (archivos descubiertos, incluso sin capítulo
 * reproducible) de la pista de `songs` que suena. `songId` es `null` mientras
 * el archivo no se haya vinculado a una pista.
 */
export type AudiobookFile = {
  id: number;
  audiobookId: number;
  songId: number | null;
  uri: string;
  fileName: string;
  chapterTitle: string | null;
  chapterNumber: number | null;
  trackIndex: number | null;
  duration: number;
  fileSize: number | null;
  mimeType: string | null;
  format: string | null;
  playbackPosition: number;
  createdAt: number;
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
  description?: string | null;
  /** Solo el usuario puede cambiar el tipo manualmente. */
  audiobookType?: AudiobookType;
  artwork?: string | null;
  /** Asigna una portada concreta y evita que el escaneo la pise. */
  artworkManual?: boolean;
};

/** Carpeta configurada como fuente de audiolibros. */
export type AudiobookSource = {
  /** Identidad estable de la carpeta (URI del árbol/documento). */
  uri: string;
  /** Nombre visible; cae a la última parte de la URI. */
  name: string;
  addedAt: number;
  /** Última vez que se escaneó; `null` si nunca. */
  lastScanAt: number | null;
};
