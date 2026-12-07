import {
  hasAudiobookKeyword,
  isGenericFolder,
  looksLikeChapter,
  UNKNOWN_ALBUM,
  UNKNOWN_ARTIST,
  UNKNOWN_AUTHOR,
} from '@/domain/metadata';
import type { Album, Song } from '@/types/song';

/**
 * Clasificación de audiolibros.
 *
 * LÓGICA: el estado efectivo vive en `songs.is_audiobook` (SQLite):
 * `true` → oculto de Canciones y agrupado en la pestaña Audiolibros.
 *
 * - `detectAudiobookSongIds`: heurística del escaneo (contenido largo,
 *   palabras clave, `.m4b` o capítulos numerados) — solo se aplica a
 *   canciones sin decisión manual del usuario (`audiobook_manual = 0`).
 * - `collectAudiobooks`: agrupa las canciones ya marcadas para la
 *   pestaña Audiolibros, con sus capítulos ordenados por número de pista.
 */

/**
 * Umbral por defecto (min) para que una pista suelta cuente como audiolibro.
 *
 * LÓGICA: el usuario puede cambiarlo en Ajustes (5–240 min). Las demás reglas
 * de la heurística se derivan de este valor para que el comportamiento sea
 * coherente con cualquier umbral elegido.
 */
export const DEFAULT_AUDIOBOOK_THRESHOLD_MINUTES = 20;

/** Duración (s) de una pista suelta que ya cuenta como audiolibro. */
export const AUDIOBOOK_SINGLE_DURATION = DEFAULT_AUDIOBOOK_THRESHOLD_MINUTES * 60;

/** Duración media (s) por capítulo que indica una serie larga. */
export const AUDIOBOOK_AVG_DURATION = AUDIOBOOK_SINGLE_DURATION / 2;

/** Duración total (s) de una serie de capítulos cortos. */
export const AUDIOBOOK_SERIES_TOTAL = AUDIOBOOK_SINGLE_DURATION * 1.5;

/** Duración media (s) mínima para una serie de capítulos cortos. */
export const AUDIOBOOK_SHORT_AVG = AUDIOBOOK_SINGLE_DURATION / 4;

/** Título que se muestra cuando no hay álbum ni carpeta útil. */
export const UNTITLED_AUDIOBOOK = 'Audiolibros sin álbum';

/**
 * Duración (s) a partir de la cual un archivo sin pistas de capítulo se
 * considera un libro completo.
 *
 * LÓGICA: una saga puede tener varios M4B/MP3 en la misma carpeta. Si cada
 * archivo dura como un libro entero, se trata como libro independiente y no
 * se fusiona con los demás por compartir carpeta o álbum. Los capítulos de un
 * mismo libro suelen ser más cortos o llevar número de pista, y siguen
 * agrupados por la identidad del libro.
 */
export const AUDIOBOOK_STANDALONE_DURATION = 45 * 60;

const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

/** Normaliza un texto para usarlo dentro de una clave estable. */
function normalizationKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Identidad de un libro a partir de sus metadatos.
 *
 * PRIORIDAD: el álbum (título del libro en M4B/MP3) manda sobre la carpeta,
 * porque una saga suele compartir carpeta y cada libro lleva su propio álbum.
 * Si no hay álbum útil se usa la carpeta. El autor forma parte de la clave
 * para no fusionar libros homónimos de autores distintos.
 */
function audiobookIdentityKey(album: string, artist: string, folder: string | null): string {
  const usefulAlbum = album && album !== UNKNOWN_ALBUM ? album : null;
  const usefulFolder = folder && !isGenericFolder(folder) ? folder : null;
  const book = usefulAlbum ?? usefulFolder ?? UNKNOWN_ALBUM;
  return `book\u0000${normalizationKey(book)}\u0000${normalizationKey(artist)}`;
}

/**
 * Clave propia de un archivo que ya es un libro completo.
 *
 * Incluye el `uri` para que dos archivos con el mismo título (o sin título
 * útil) nunca se fusionen en un solo libro por accidente.
 */
function standaloneBookKey(song: AudiobookGroupingSong): string {
  return [
    'single',
    normalizationKey(song.title),
    normalizationKey(song.artist),
    normalizationKey(song.uri ?? ''),
  ].join('\u0000');
}

function isM4bUri(uri: string | null | undefined): boolean {
  if (!uri) {
    return false;
  }
  const clean = uri.split('?')[0].toLowerCase();
  return clean.endsWith('.m4b');
}

/**
 * `true` cuando el archivo es un libro por sí mismo, no un capítulo.
 *
 * LÓGICA: un `.m4b` es normalmente un libro completo; un archivo largo cuyo
 * título no parece capítulo (ni es solo un número) también. Así una saga de 7
 * M4B en la misma carpeta muestra 7 elementos, mientras los capítulos (aunque
 * sean `.m4b`) siguen agrupados por su libro.
 */
function isStandaloneBook(song: AudiobookGroupingSong): boolean {
  if (looksLikeChapter(song.title)) {
    return false;
  }
  return isM4bUri(song.uri) || song.duration >= AUDIOBOOK_STANDALONE_DURATION;
}

/** Un audiolibro agrupado: sus capítulos y agregados calculados. */
export type Audiobook = {
  /** Clave estable del libro (título de archivo completo o álbum + autor). */
  key: string;
  /** Id del álbum en SQLite para navegar al detalle (null si no existe). */
  albumId: number | null;
  title: string;
  author: string;
  chapters: Song[];
  totalDuration: number;
};

/** Datos mínimos que la heurística necesita de cada canción escaneada. */
export type AudiobookCandidate = {
  id: number;
  album: string;
  artist: string;
  title: string;
  uri: string;
  folder: string | null;
  duration: number;
};

/**
 * Clave de agrupación usada por la heurística de escaneo.
 *
 * PRIORIDAD: la carpeta primero; si no hay carpeta útil (genérica o nula), el
 * álbum del tag. El autor forma parte de la clave para no fusionar dos libros
 * con el mismo título. Para crear libros se usa una identidad distinta
 * (`audiobookIdentityKey`, álbum primero) que separa los libros de una saga.
 */
export function audiobookBookKey(
  album: string,
  artist: string,
  folder: string | null
): string {
  const usefulFolder = folder && !isGenericFolder(folder) ? folder : null;
  const book = usefulFolder ?? (album !== UNKNOWN_ALBUM ? album : UNKNOWN_ALBUM);
  return `${book}\u0000${artist}`;
}

function isM4b(uri: string): boolean {
  const clean = uri.split('?')[0].toLowerCase();
  return clean.endsWith('.m4b');
}

export type AudiobookDetectionOptions = {
  /**
   * Umbral de duración en minutos para una pista suelta. El resto de reglas
   * (media de serie, total de capítulos cortos) se derivan de él. Si se omite
   * se usa `DEFAULT_AUDIOBOOK_THRESHOLD_MINUTES`.
   */
  thresholdMinutes?: number;
};

function singleDurationSeconds(options: AudiobookDetectionOptions): number {
  const minutes = options.thresholdMinutes;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    return AUDIOBOOK_SINGLE_DURATION;
  }
  return minutes * 60;
}

/**
 * Heurística de detección: ids de canciones que forman un audiolibro.
 *
 * Califica un grupo si:
 * - el nombre/álbum/carpeta delata un audiolibro o es un `.m4b`;
 * - es una serie de 2+ pistas con duración media larga;
 * - es una pista suelta de larga duración (umbral configurable);
 * - es una serie de capítulos cortos reconocibles por su título.
 *
 * Es conservadora: un MP3/M4A de música normal no alcanza estos umbrales y
 * queda en Canciones salvo que el usuario lo reclasifique a mano.
 */
export function detectAudiobookSongIds(
  songs: readonly AudiobookCandidate[],
  options: AudiobookDetectionOptions = {}
): Set<number> {
  const single = singleDurationSeconds(options);
  const averageThreshold = single / 2;
  const seriesTotalThreshold = single * 1.5;
  const shortAverageThreshold = single / 4;

  const groups = new Map<
    string,
    {
      artist: string;
      album: string;
      folder: string | null;
      ids: number[];
      titles: string[];
      uris: string[];
      total: number;
    }
  >();

  for (const song of songs) {
    const key = audiobookBookKey(song.album, song.artist, song.folder);
    const bucket = groups.get(key);
    if (bucket) {
      bucket.ids.push(song.id);
      bucket.titles.push(song.title);
      bucket.uris.push(song.uri);
      bucket.total += song.duration;
    } else {
      groups.set(key, {
        artist: song.artist,
        album: song.album,
        folder: song.folder,
        ids: [song.id],
        titles: [song.title],
        uris: [song.uri],
        total: song.duration,
      });
    }
  }

  const detected = new Set<number>();
  for (const group of groups.values()) {
    const count = group.ids.length;
    const average = group.total / count;
    const keyword = hasAudiobookKeyword(group.album, group.artist, group.folder, ...group.titles);
    const m4b = group.uris.some(isM4b);
    const chapterSeries =
      count >= 2 &&
      group.total >= seriesTotalThreshold &&
      average >= shortAverageThreshold &&
      group.titles.every(looksLikeChapter);

    const isBook =
      keyword ||
      m4b ||
      (count >= 2 && average >= averageThreshold) ||
      (count === 1 && group.total >= single) ||
      chapterSeries;

    if (isBook) {
      for (const id of group.ids) {
        detected.add(id);
      }
    }
  }
  return detected;
}

/** Campos mínimos para agrupar canciones en libros. */
export type AudiobookGroupingSong = {
  id: number;
  album: string;
  artist: string;
  title: string;
  /** URI del archivo; permite reconocer `.m4b` como libro completo. */
  uri?: string;
  folder: string | null;
  track: number | null;
  duration: number;
  artwork?: string | null;
};

/** Libro propuesto a partir de canciones seleccionadas (vista previa). */
export type AudiobookDraft<T extends AudiobookGroupingSong = Song> = {
  /** Clave de agrupación estable (no depende del título visible). */
  key: string;
  title: string;
  author: string;
  /** Portada propia o la primera disponible de sus capítulos. */
  artwork: string | null;
  chapters: T[];
  totalDuration: number;
};

/**
 * Agrupa canciones en libros sin tocar la base de datos.
 *
 * LÓGICA: los libros son entidades propias. Un archivo largo que no parece
 * capítulo se convierte en un libro individual (saga = varios elementos);
 * los capítulos cortos del mismo álbum/libro se agrupan entre sí. La
 * identidad usa el álbum (título del libro) antes que la carpeta.
 */
export function planAudiobookBooks<T extends AudiobookGroupingSong>(
  songs: readonly T[]
): AudiobookDraft<T>[] {
  const groups = new Map<
    string,
    { key: string; title: string; chapters: T[] }
  >();
  for (const song of songs) {
    const standalone = isStandaloneBook(song);
    const key = standalone
      ? standaloneBookKey(song)
      : audiobookIdentityKey(song.album, song.artist, song.folder);
    const bucket = groups.get(key);
    if (bucket) {
      bucket.chapters.push(song);
    } else {
      groups.set(key, {
        key,
        // Un libro de un solo archivo se titula con su propio título; los
        // capítulos de un mismo libro usan el título del álbum/libro.
        title: standalone ? song.title : displayTitle(song.album, song.folder),
        chapters: [song],
      });
    }
  }

  const drafts: AudiobookDraft<T>[] = [];
  for (const group of groups.values()) {
    const chapters = group.chapters;
    const first = chapters[0];
    drafts.push({
      key: group.key,
      title: group.title,
      author: first.artist === UNKNOWN_ARTIST ? UNKNOWN_AUTHOR : first.artist,
      artwork: chapters.find((song) => song.artwork)?.artwork ?? null,
      chapters: sortChapters(chapters),
      totalDuration: chapters.reduce((sum, song) => sum + song.duration, 0),
    });
  }
  return drafts.sort((a, b) => collator.compare(a.title, b.title));
}

/** Título visible del libro: álbum (título del libro) o carpeta. */
function displayTitle(album: string, folder: string | null): string {
  if (album && album !== UNKNOWN_ALBUM) {
    return album;
  }
  if (folder && !isGenericFolder(folder)) {
    return folder;
  }
  return UNTITLED_AUDIOBOOK;
}

/** Capítulos en orden narrativo: número de pista y, si falta, título. */
function sortChapters<T extends AudiobookGroupingSong>(chapters: T[]): T[] {
  return [...chapters].sort((a, b) => {
    if (a.track !== null && b.track !== null) {
      if (a.track !== b.track) {
        return a.track - b.track;
      }
    } else if (a.track !== null) {
      return -1;
    } else if (b.track !== null) {
      return 1;
    }
    return collator.compare(a.title, b.title);
  });
}

/** Orden narrativo de capítulos, reutilizable por la UI y el store. */
export function sortAudiobookChapters<T extends AudiobookGroupingSong>(
  chapters: readonly T[]
): T[] {
  return sortChapters([...chapters]);
}

/**
 * Agrupa las canciones marcadas como audiolibro (`isAudiobook`) por libro y
 * autor, con capítulos ordenados por número de pista.
 */
export function collectAudiobooks(songs: Song[], albums: Album[]): Audiobook[] {
  const marked = songs.filter((song) => song.isAvailable && song.isAudiobook);
  return planAudiobookBooks(marked).map((draft) => {
    const first = draft.chapters[0];
    const album = albums.find(
      (item) => item.title === first.album && item.artist === first.artist
    );
    return {
      key: draft.key,
      albumId: album ? album.id : null,
      title: draft.title,
      author: draft.author,
      chapters: draft.chapters,
      totalDuration: draft.totalDuration,
    };
  });
}
