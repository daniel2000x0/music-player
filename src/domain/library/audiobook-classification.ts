import {
  cleanText,
  hasAudiobookKeyword,
  isGenericFolder,
  looksLikeChapter,
  UNKNOWN_ALBUM,
  UNKNOWN_ARTIST,
  UNKNOWN_AUTHOR,
} from '@/domain/metadata';
import {
  AUDIOBOOK_SOURCE_TYPES,
  AUDIOBOOK_TYPES,
  isAudiobookSourceType,
  isAudiobookType,
  type AudiobookSourceType,
  type AudiobookType,
} from '@/types/audiobook';

/** Tipos de audiolibro soportados; se reexportan aquí para el dominio. */
export { AUDIOBOOK_SOURCE_TYPES, AUDIOBOOK_TYPES, isAudiobookSourceType, isAudiobookType };
export type { AudiobookSourceType, AudiobookType };

/**
 * Clasificación híbrida de audiolibros (TYPE A / TYPE B).
 *
 * RESPONSABILIDAD ÚNICA: decidir, a partir de evidencia objetiva (carpeta,
 * etiquetas, numeración y nombre de archivo), si un conjunto de archivos es
 * - un libro completo en un solo archivo (`single_file`),
 * - un libro repartido en capítulos (`multi_chapter`), o
 * - un caso sin evidencia suficiente (`unknown`).
 *
 * Es una función pura y determinista: no lee SQLite, ni el sistema de archivos,
 * ni depende del orden de llegada de los archivos. La misma entrada produce
 * siempre la misma salida, lo que permite probarla y reutilizarla en el
 * escáner, en la importación manual y en la vista previa de la UI.
 *
 * REGLAS DE SEGURIDAD (deliberadamente conservadoras):
 * - Nunca se agrupa por autor, narrador o carátula por sí solos.
 * - Si la carpeta y los metadatos se contradicen, se devuelve `unknown` con
 *   `requiresUserConfirmation: true` en vez de fusionar archivos.
 * - Varios archivos largos que no parecen capítulos se consideran libros
 *   independientes, no capítulos de un mismo libro.
 * - Un archivo suelto sin evidencia (corto, sin palabras clave y sin `.m4b`)
 *   también queda en `unknown`.
 */

/** Datos mínimos y neutrales que la clasificación necesita de un archivo. */
export type AudiobookClassificationFile = {
  /** URI del archivo; también es la identidad de último recurso. */
  uri: string;
  /** Nombre del archivo con extensión. */
  fileName: string;
  /** Ruta completa de la carpeta contenedora; `null` si el proveedor no la da. */
  folderPath: string | null;
  /** Nombre de la carpeta inmediata; `null` si no se conoce. */
  folder: string | null;
  /** Título del capítulo o del libro, tal como lo exponen los metadatos. */
  title: string | null;
  /** Álbum / título del libro. */
  album: string | null;
  /** Autor o artista. */
  author: string | null;
  /** Narrador o intérprete (no se usa para agrupar). */
  narrator?: string | null;
  /** Número de pista del tag; `null` si no existe. */
  track: number | null;
  /** Duración en segundos; `0` si no se conoce. */
  duration: number;
  /** Clave opaca de la carátula incrustada (no se usa para agrupar). */
  artworkKey?: string | null;
  /** Formato normalizado (`mp3`, `m4b`, `flac`...). */
  format?: string | null;
  /** Tamaño del archivo en bytes; `null` si no se conoce. */
  fileSize?: number | null;
  /** Tipo MIME; `null` si no se conoce. */
  mimeType?: string | null;
};

/** Resultado de clasificar un conjunto que se supone un solo libro. */
export type AudiobookClassificationResult<T extends AudiobookClassificationFile> = {
  detectedType: AudiobookType;
  /** 0–1; se redondea a dos decimales para que sea estable y legible. */
  confidence: number;
  bookTitle: string;
  author: string;
  detectedFiles: T[];
  detectedChapterCount: number;
  /** Explicación legible de la decisión (para la UI y los diagnósticos). */
  reason: string;
  /** `true` cuando no se debe aplicar sin confirmación del usuario. */
  requiresUserConfirmation: boolean;
};

/** Grupo candidato producido por `groupAudiobookFiles`. */
export type AudiobookFileGroup<T extends AudiobookClassificationFile> = {
  key: string;
  files: T[];
};

export type AudiobookClassificationOptions = {
  /**
   * Duración (s) a partir de la cual un archivo suelto se considera un libro
   * completo. Por defecto 45 min.
   */
  standaloneDurationSeconds?: number;
  /** Umbral (min) mínimo para que un archivo suelto sea un libro. Por defecto 20. */
  thresholdMinutes?: number;
};

const DEFAULT_STANDALONE_SECONDS = 45 * 60;
const DEFAULT_THRESHOLD_MINUTES = 20;

/** Texto de relleno cuando un grupo no permite derivar un título. */
export const UNTITLED_AUDIOBOOK = 'Audiolibros sin título';

function normalize(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function usefulAlbum(album: string | null | undefined): string | null {
  const clean = cleanText(album);
  return clean && clean !== UNKNOWN_ALBUM ? clean : null;
}

function usefulAuthor(author: string | null | undefined): string | null {
  const clean = cleanText(author);
  return clean && clean !== UNKNOWN_ARTIST && clean !== UNKNOWN_AUTHOR ? clean : null;
}

function usefulFolderName(file: AudiobookClassificationFile): string | null {
  const name = cleanText(file.folder);
  if (!name || isGenericFolder(name)) {
    return null;
  }
  return name;
}

function extensionOf(file: AudiobookClassificationFile): string {
  const fromFormat = cleanText(file.format);
  if (fromFormat) {
    return fromFormat.toLowerCase();
  }
  const name = file.fileName.split('?')[0];
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function isM4b(file: AudiobookClassificationFile): boolean {
  return extensionOf(file) === 'm4b';
}

/**
 * Firma numérica del nombre de archivo.
 *
 * Acepta numeración al principio (`01 - Capítulo.mp3`, `[03] Parte.mp3`) y al
 * final (`El Hobbit - 07.mp3`, `Capitulo 12.mp3`). Devuelve `null` cuando no
 * hay una señal numérica clara.
 */
function filenameNumber(file: AudiobookClassificationFile): number | null {
  const name = file.fileName.replace(/\.[^.]+$/, '').trim();
  const bare = name.match(/^0*(\d{1,4})$/);
  if (bare) {
    const value = Number(bare[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const leading = name.match(/^[[(]?\s*0*(\d{1,4})\s*[\])]?\s*(?:[-._)]|\s)/);
  if (leading) {
    const value = Number(leading[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const trailing = name.match(/(?:[-._)]|\s)0*(\d{1,4})\s*$/);
  if (trailing) {
    const value = Number(trailing[1]);
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  return null;
}

function hasNumberedFilename(file: AudiobookClassificationFile): boolean {
  return filenameNumber(file) !== null;
}

function thresholdSeconds(options: AudiobookClassificationOptions): number {
  const minutes = options.thresholdMinutes;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    return DEFAULT_THRESHOLD_MINUTES * 60;
  }
  return minutes * 60;
}

function standaloneSeconds(options: AudiobookClassificationOptions): number {
  const value = options.standaloneDurationSeconds;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_STANDALONE_SECONDS;
  }
  return value;
}

/** `true` cuando el archivo, por sí solo, parece un libro completo. */
export function isStandaloneAudiobookFile(
  file: AudiobookClassificationFile,
  options: AudiobookClassificationOptions = {}
): boolean {
  const title = cleanText(file.title) ?? '';
  if (looksLikeChapter(title)) {
    return false;
  }
  return isM4b(file) || (file.duration > 0 && file.duration >= standaloneSeconds(options));
}

function groupKeyForStandalone(file: AudiobookClassificationFile): string {
  return `single:${file.uri}`;
}

/**
 * Agrupa archivos en candidatos a libro SIN clasificarlos todavía.
 *
 * PRIORIDAD:
 * 1. Cada archivo que ya es un libro completo (`.m4b` o duración de libro) es
 *    su propio grupo.
 * 2. El resto se agrupa por carpeta de libro (ruta completa), que es la señal
 *    más fuerte. Dentro de una misma carpeta, si hay dos o más álbumes
 *    distintos con varios archivos cada uno, se separan por álbum: una carpeta
 *    puede contener más de un libro.
 * 3. Sin carpeta útil, se agrupa por álbum + autor (nunca solo por autor).
 * 4. Sin carpeta ni álbum, solo se agrupa si hay autor útil Y los nombres de
 *    esa carpeta son una secuencia numerada de capítulos; si no, cada archivo
 *    queda solo.
 */
export function groupAudiobookFiles<T extends AudiobookClassificationFile>(
  files: readonly T[],
  options: AudiobookClassificationOptions = {}
): AudiobookFileGroup<T>[] {
  const groups: AudiobookFileGroup<T>[] = [];
  const buckets = new Map<string, T[]>();
  const genericFolders = new Map<string, T[]>();

  for (const file of files) {
    if (isStandaloneAudiobookFile(file, options)) {
      groups.push({ key: groupKeyForStandalone(file), files: [file] });
      continue;
    }

    const folderPath = cleanText(file.folderPath);
    const folderName = usefulFolderName(file);
    const album = usefulAlbum(file.album);
    const author = usefulAuthor(file.author);

    if (folderPath && folderName) {
      // La ruta completa evita mezclar dos carpetas homónimas en ramas distintas.
      const key = `folder:${normalize(folderPath)}`;
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.push(file);
      } else {
        buckets.set(key, [file]);
      }
      continue;
    }

    if (album) {
      const key = `album:${normalize(album)}|${normalize(author ?? '')}`;
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.push(file);
      } else {
        buckets.set(key, [file]);
      }
      continue;
    }

    // Carpeta genérica o inexistente: se decide después de conocer el conjunto.
    const genericKey = folderPath ? `generic:${normalize(folderPath)}` : 'generic:<none>';
    const bucket = genericFolders.get(genericKey);
    if (bucket) {
      bucket.push(file);
    } else {
      genericFolders.set(genericKey, [file]);
    }
  }

  for (const [bucketKey, bucket] of buckets) {
    if (!bucketKey.startsWith('folder:')) {
      groups.push({ key: bucketKey, files: bucket });
      continue;
    }

    // Dentro de una carpeta de libro puede haber más de un libro: se separa
    // por álbum cuando al menos dos álbumes aportan varios archivos.
    const byAlbum = new Map<string, T[]>();
    for (const file of bucket) {
      const album = usefulAlbum(file.album);
      const key = album ? normalize(album) : '';
      const list = byAlbum.get(key);
      if (list) {
        list.push(file);
      } else {
        byAlbum.set(key, [file]);
      }
    }
    const usableAlbums = [...byAlbum.entries()].filter(
      ([key, list]) => key !== '' && list.length >= 2
    );
    if (usableAlbums.length >= 2) {
      for (const [albumKey, list] of byAlbum) {
        groups.push({
          key: `${bucketKey}|album:${albumKey || 'misc'}`,
          files: list,
        });
      }
    } else {
      groups.push({ key: bucketKey, files: bucket });
    }
  }

  // Sin carpeta de libro ni álbum: solo se agrupan secuencias numeradas con un
  // autor en común. Cualquier otro archivo queda suelto para revisión manual.
  for (const [genericKey, bucket] of genericFolders) {
    const authors = new Map<string, T[]>();
    for (const file of bucket) {
      const author = usefulAuthor(file.author);
      const key = author ? normalize(author) : '';
      const list = authors.get(key);
      if (list) {
        list.push(file);
      } else {
        authors.set(key, [file]);
      }
    }

    for (const [authorKey, list] of authors) {
      const sequential =
        authorKey !== '' && list.length >= 2 && list.every(hasNumberedFilename);
      if (sequential) {
        groups.push({
          key: `${genericKey}|author:${authorKey}`,
          files: list,
        });
      } else {
        for (const file of list) {
          groups.push({ key: `file:${file.uri}`, files: [file] });
        }
      }
    }
  }

  return groups;
}

function dominantValue(values: readonly (string | null | undefined)[]): string | null {
  const counts = new Map<string, { value: string; count: number }>();
  for (const raw of values) {
    const value = cleanText(raw);
    if (!value) {
      continue;
    }
    const key = normalize(value);
    const entry = counts.get(key);
    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { value, count: 1 });
    }
  }
  let best: { value: string; count: number } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  }
  return best?.value ?? null;
}

function distinctUseful(values: readonly (string | null | undefined)[]): Set<string> {
  const set = new Set<string>();
  for (const raw of values) {
    const value = cleanText(raw);
    if (value) {
      set.add(normalize(value));
    }
  }
  return set;
}

function roundConfidence(value: number): number {
  return Math.max(0, Math.min(0.99, Math.round(value * 100) / 100));
}

function buildTitle<T extends AudiobookClassificationFile>(files: readonly T[]): string {
  const album = dominantValue(files.map((file) => usefulAlbum(file.album)));
  if (album) {
    return album;
  }
  const folder = dominantValue(files.map((file) => usefulFolderName(file)));
  if (folder) {
    return folder;
  }
  if (files.length === 1) {
    const title = cleanText(files[0].title);
    if (title) {
      return title;
    }
  }
  return UNTITLED_AUDIOBOOK;
}

function classifySingleFile<T extends AudiobookClassificationFile>(
  file: T,
  options: AudiobookClassificationOptions
): AudiobookClassificationResult<T> {
  const title = buildTitle([file]);
  const author = dominantValue([usefulAuthor(file.author)]) ?? UNKNOWN_AUTHOR;
  const keyword = hasAudiobookKeyword(
    file.album,
    file.title,
    file.folder,
    file.fileName,
    file.folderPath
  );
  const m4b = isM4b(file);
  const longEnough = file.duration > 0 && file.duration >= thresholdSeconds(options);
  const standalone = isStandaloneAudiobookFile(file, options);
  const chapterLike = looksLikeChapter(cleanText(file.title) ?? '');

  if (standalone && !chapterLike) {
    const confidence = m4b ? 0.95 : keyword ? 0.88 : longEnough ? 0.8 : 0.72;
    return {
      detectedType: 'single_file',
      confidence: roundConfidence(confidence),
      bookTitle: title,
      author,
      detectedFiles: [file],
      detectedChapterCount: 1,
      reason: m4b
        ? 'El archivo es .m4b, formato habitual de audiolibro completo.'
        : keyword
          ? 'El archivo contiene palabras clave de audiolibro y dura lo suficiente.'
          : 'El archivo dura como un libro completo y su título no parece un capítulo.',
      requiresUserConfirmation: false,
    };
  }

  return {
    detectedType: 'unknown',
    confidence: roundConfidence(keyword ? 0.45 : 0.3),
    bookTitle: title,
    author,
    detectedFiles: [file],
    detectedChapterCount: 1,
    reason: chapterLike
      ? 'El archivo parece un capítulo suelto y no hay evidencia de que sea un libro completo.'
      : 'No hay evidencia suficiente para afirmar que el archivo sea un audiolibro.',
    requiresUserConfirmation: true,
  };
}

function sequentialTracks(files: readonly AudiobookClassificationFile[]): boolean {
  if (files.length < 2) {
    return false;
  }
  const tracks = files.map((file) => file.track);
  if (tracks.some((track) => track === null)) {
    return false;
  }
  const numbers = tracks as number[];
  if (new Set(numbers).size !== numbers.length) {
    return false;
  }
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  return max - min + 1 <= numbers.length + 2;
}

function sequentialNames(files: readonly AudiobookClassificationFile[]): boolean {
  if (files.length < 2) {
    return false;
  }
  const numbers = files.map(filenameNumber);
  if (numbers.some((value) => value === null)) {
    return false;
  }
  const unique = new Set(numbers as number[]);
  if (unique.size !== numbers.length) {
    return false;
  }
  const min = Math.min(...(numbers as number[]));
  const max = Math.max(...(numbers as number[]));
  return max - min + 1 <= numbers.length + 2;
}

/**
 * Clasifica un conjunto de archivos que se supone un mismo libro.
 *
 * No agrupa: el llamador decide el conjunto con `groupAudiobookFiles` o con la
 * selección manual del usuario.
 */
export function classifyAudiobookFiles<T extends AudiobookClassificationFile>(
  files: readonly T[],
  options: AudiobookClassificationOptions = {}
): AudiobookClassificationResult<T> {
  const list = [...files];
  if (list.length === 0) {
    return {
      detectedType: 'unknown',
      confidence: 0,
      bookTitle: UNTITLED_AUDIOBOOK,
      author: UNKNOWN_AUTHOR,
      detectedFiles: [],
      detectedChapterCount: 0,
      reason: 'No hay archivos para clasificar.',
      requiresUserConfirmation: true,
    };
  }

  if (list.length === 1) {
    return classifySingleFile(list[0], options);
  }

  const bookTitle = buildTitle(list);
  const author = dominantValue(list.map((file) => usefulAuthor(file.author))) ?? UNKNOWN_AUTHOR;

  const folderPaths = distinctUseful(list.map((file) => cleanText(file.folderPath)));
  const folderNames = distinctUseful(list.map((file) => usefulFolderName(file)));
  const albums = distinctUseful(list.map((file) => usefulAlbum(file.album)));
  const authors = distinctUseful(list.map((file) => usefulAuthor(file.author)));

  const allSameFolder = folderPaths.size === 1 && folderNames.size === 1;
  const sameAlbum = albums.size === 1;
  const sameAuthor = authors.size === 1;
  const orderedTracks = sequentialTracks(list);
  const orderedNames = sequentialNames(list);
  const chapterTitles = list.every((file) => looksLikeChapter(cleanText(file.title) ?? ''));
  const sequential = orderedTracks || orderedNames;
  const albumConflict = albums.size > 1;
  const authorConflict = authors.size > 1;
  const allStandalone = list.every(
    (file) =>
      isStandaloneAudiobookFile(file, options) && !looksLikeChapter(cleanText(file.title) ?? '')
  );

  const detectedChapterCount = list.length;

  if (albumConflict || authorConflict) {
    return {
      detectedType: 'unknown',
      confidence: roundConfidence(0.35),
      bookTitle,
      author,
      detectedFiles: list,
      detectedChapterCount,
      reason:
        'Los metadatos de los archivos se contradicen (álbum o autor distintos). Se requiere revisión manual antes de unirlos.',
      requiresUserConfirmation: true,
    };
  }

  if (allStandalone) {
    return {
      detectedType: 'unknown',
      confidence: roundConfidence(0.4),
      bookTitle,
      author,
      detectedFiles: list,
      detectedChapterCount,
      reason:
        'Cada archivo dura como un libro completo y su título no parece un capítulo; probablemente son libros independientes.',
      requiresUserConfirmation: true,
    };
  }

  let score = 0;
  let signals = 0;
  if (allSameFolder) {
    score += 0.4;
    signals += 1;
  }
  if (sameAlbum) {
    score += 0.25;
    signals += 1;
  }
  if (sameAuthor) {
    score += 0.15;
    signals += 1;
  }
  if (sequential) {
    score += 0.15;
    signals += 1;
  }
  if (chapterTitles || sequential) {
    score += 0.1;
    signals += 1;
  }

  const multiChapterEvidence =
    (allSameFolder && list.length >= 2) || (signals >= 2 && score >= 0.55) || score >= 0.65;

  if (!multiChapterEvidence) {
    return {
      detectedType: 'unknown',
      confidence: roundConfidence(Math.min(0.45, score)),
      bookTitle,
      author,
      detectedFiles: list,
      detectedChapterCount,
      reason:
        'Hay varios archivos, pero no comparten carpeta, álbum ni una secuencia de capítulos suficiente para unirlos con seguridad.',
      requiresUserConfirmation: true,
    };
  }

  const confidence = roundConfidence(Math.max(0.55, Math.min(0.95, score)));
  return {
    detectedType: 'multi_chapter',
    confidence,
    bookTitle,
    author,
    detectedFiles: list,
    detectedChapterCount,
    reason: allSameFolder
      ? 'Los archivos comparten una carpeta de libro y una secuencia de capítulos.'
      : sameAlbum
        ? 'Los archivos comparten el mismo álbum/título de libro y una secuencia de capítulos.'
        : 'Los archivos comparten autor y una secuencia numerada de capítulos.',
    requiresUserConfirmation: confidence < 0.7,
  };
}

/**
 * Clasifica y agrupa en una sola llamada. Es la entrada que usa el escáner.
 */
export function classifyAudiobookLibrary<T extends AudiobookClassificationFile>(
  files: readonly T[],
  options: AudiobookClassificationOptions = {}
): (AudiobookClassificationResult<T> & { key: string })[] {
  return groupAudiobookFiles(files, options).map((group) => ({
    ...classifyAudiobookFiles(group.files, options),
    key: group.key,
  }));
}
