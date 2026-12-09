import { getDatabase } from '@/data/db/database';
import { runInTransaction } from '@/data/db/transaction';
import {
  DEFAULT_AUDIOBOOK_THRESHOLD_MINUTES,
  detectAudiobookSongIds,
  planAudiobookBooks,
  type AudiobookDraft,
} from '@/domain/library/audiobooks';
import type { SQLiteDatabase } from 'expo-sqlite';

import {
  isAudiobookSourceType,
  isAudiobookType,
  type AudiobookPatch,
  type AudiobookProgress,
  type AudiobookSourceType,
  type AudiobookType,
} from '@/types/audiobook';

/**
 * Repositorio de la biblioteca de audiolibros.
 *
 * LÓGICA: los libros viven en `audiobooks` y los capítulos siguen en `songs`
 * (con `songs.audiobook_id`). Crear un libro NUNCA borra ni reconstruye
 * canciones: solo enlaza filas existentes, así que ids, favoritos, playlists,
 * historial y cola se conservan. `book_key` hace idempotente la creación y
 * `is_audiobook` mantiene la exclusividad con Canciones.
 */

/** Fila de `audiobooks` sin capítulos. */
export type StoredAudiobook = {
  id: number;
  key: string;
  title: string;
  author: string;
  narrator: string | null;
  series: string | null;
  description: string | null;
  artwork: string | null;
  /** `true` si el usuario fijó la portada y el escaneo no debe pisarla. */
  artworkManual: boolean;
  /** Última verificación automática de portada; `null` si falta revalidar. */
  artworkCheckedAt: number | null;
  audiobookType: AudiobookType;
  sourceType: AudiobookSourceType;
  sourceUri: string | null;
  detectionMethod: string | null;
  detectionConfidence: number;
  manuallyClassified: boolean;
  totalDuration: number;
  lastPlayedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

/** Archivo físico del libro, con su vínculo opcional a una pista. */
export type StoredAudiobookFile = {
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

/** Datos de un archivo que el escáner escribe en `audiobook_files`. */
export type AudiobookFileInput = {
  uri: string;
  fileName: string;
  songId?: number | null;
  chapterTitle?: string | null;
  chapterNumber?: number | null;
  trackIndex?: number | null;
  duration?: number;
  fileSize?: number | null;
  mimeType?: string | null;
  format?: string | null;
};

/** Libro persistido con los ids de sus capítulos y sus archivos. */
export type StoredAudiobookWithChapters = StoredAudiobook & {
  chapterIds: number[];
  files: StoredAudiobookFile[];
};

/** Libro detectado que el escáner dedicado escribe de forma idempotente. */
export type DetectedAudiobookInput = {
  key: string;
  title: string;
  author: string;
  narrator?: string | null;
  description?: string | null;
  artwork?: string | null;
  audiobookType: AudiobookType;
  totalDuration: number;
  sourceType: AudiobookSourceType;
  sourceUri: string | null;
  detectionMethod: string;
  detectionConfidence: number;
  files: AudiobookFileInput[];
};

/** Capítulo mínimo para resolver la portada de un libro. */
export type AudiobookArtworkChapter = {
  songId: number;
  mediaId: string;
  uri: string;
  contentKey: string | null;
  folder: string | null;
};

/**
 * Libro con los capítulos necesarios para reconciliar su portada.
 *
 * LÓGICA: la portada de un audiolibro se decide solo con evidencia de sus
 * propios archivos. Por eso se traen `mediaId`, `uri`, huella de contenido y
 * carpeta de cada capítulo, en orden narrativo.
 */
export type AudiobookArtworkTarget = {
  id: number;
  artwork: string | null;
  artworkManual: boolean;
  artworkCheckedAt: number | null;
  chapters: AudiobookArtworkChapter[];
};

type AudiobookRow = {
  id: number;
  book_key: string;
  title: string;
  author: string;
  narrator: string | null;
  series: string | null;
  description: string | null;
  artwork_uri: string | null;
  artwork_manual: number;
  artwork_checked_at: number | null;
  audiobook_type: string;
  source_type: string;
  source_uri: string | null;
  detection_method: string | null;
  detection_confidence: number;
  manually_classified: number;
  total_duration: number;
  last_played_at: number | null;
  created_at: number;
  updated_at: number;
};

type AudiobookFileRow = {
  id: number;
  audiobook_id: number;
  song_id: number | null;
  file_uri: string;
  file_name: string;
  chapter_title: string | null;
  chapter_number: number | null;
  track_index: number | null;
  duration: number;
  file_size: number | null;
  mime_type: string | null;
  format: string | null;
  playback_position: number;
  created_at: number;
};

type GroupingRow = {
  id: number;
  album: string;
  artist: string;
  title: string;
  uri: string;
  folder: string | null;
  track: number | null;
  duration: number;
  artwork: string | null;
};

type ProgressRow = {
  audiobook_id: number;
  song_id: number | null;
  position_seconds: number;
  duration_seconds: number;
  completed: number;
  updated_at: number;
};

const SELECT_BOOKS = `
  SELECT id, book_key, title, author, narrator, series, description, artwork_uri,
         artwork_manual, artwork_checked_at, audiobook_type, source_type, source_uri,
         detection_method, detection_confidence, manually_classified, total_duration,
         last_played_at, created_at, updated_at
  FROM audiobooks
`;

const SELECT_FILES = `
  SELECT id, audiobook_id, song_id, file_uri, file_name, chapter_title,
         chapter_number, track_index, duration, file_size, mime_type, format,
         playback_position, created_at
  FROM audiobook_files
`;

const SELECT_GROUPING = `
  SELECT s.id, al.title AS album, ar.name AS artist, s.title, s.uri,
         s.folder_name AS folder, s.track_number AS track, s.duration,
         s.artwork_uri AS artwork
  FROM songs s
  JOIN albums al ON al.id = s.album_id
  JOIN artists ar ON ar.id = s.artist_id
`;

const ID_CHUNK_SIZE = 500;

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

function mapBook(row: AudiobookRow): StoredAudiobook {
  return {
    id: row.id,
    key: row.book_key,
    title: row.title,
    author: row.author,
    narrator: row.narrator,
    series: row.series,
    description: row.description,
    artwork: row.artwork_uri,
    artworkManual: row.artwork_manual === 1,
    artworkCheckedAt: row.artwork_checked_at ?? null,
    audiobookType: isAudiobookType(row.audiobook_type) ? row.audiobook_type : 'unknown',
    sourceType: isAudiobookSourceType(row.source_type) ? row.source_type : 'scan',
    sourceUri: row.source_uri,
    detectionMethod: row.detection_method,
    detectionConfidence: row.detection_confidence ?? 0,
    manuallyClassified: row.manually_classified === 1,
    totalDuration: row.total_duration ?? 0,
    lastPlayedAt: row.last_played_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFile(row: AudiobookFileRow): StoredAudiobookFile {
  return {
    id: row.id,
    audiobookId: row.audiobook_id,
    songId: row.song_id,
    uri: row.file_uri,
    fileName: row.file_name,
    chapterTitle: row.chapter_title,
    chapterNumber: row.chapter_number,
    trackIndex: row.track_index,
    duration: row.duration,
    fileSize: row.file_size,
    mimeType: row.mime_type,
    format: row.format,
    playbackPosition: row.playback_position,
    createdAt: row.created_at,
  };
}

async function loadFilesByBook(
  db: SQLiteDatabase,
  audiobookIds?: number[]
): Promise<Map<number, StoredAudiobookFile[]>> {
  const map = new Map<number, StoredAudiobookFile[]>();
  if (audiobookIds && audiobookIds.length === 0) {
    return map;
  }
  const rows = audiobookIds
    ? (
        await Promise.all(
          chunksOf(audiobookIds, ID_CHUNK_SIZE).map((chunk) =>
            db.getAllAsync<AudiobookFileRow>(
              `${SELECT_FILES} WHERE audiobook_id IN (${chunk.map(() => '?').join(',')})
               ORDER BY chapter_number IS NULL, chapter_number, track_index IS NULL, track_index, file_name COLLATE NOCASE`,
              ...chunk
            )
          )
        )
      ).flat()
    : await db.getAllAsync<AudiobookFileRow>(
        `${SELECT_FILES}
         ORDER BY audiobook_id, chapter_number IS NULL, chapter_number,
                  track_index IS NULL, track_index, file_name COLLATE NOCASE`
      );
  for (const row of rows) {
    const file = mapFile(row);
    const bucket = map.get(file.audiobookId);
    if (bucket) {
      bucket.push(file);
    } else {
      map.set(file.audiobookId, [file]);
    }
  }
  return map;
}

function mapProgress(row: ProgressRow): AudiobookProgress {
  return {
    audiobookId: row.audiobook_id,
    songId: row.song_id,
    positionSeconds: row.position_seconds,
    durationSeconds: row.duration_seconds,
    completed: row.completed === 1,
    updatedAt: row.updated_at,
  };
}

async function loadGroupingRows(
  db: SQLiteDatabase,
  where: { audiobooksOnly?: boolean; songIds?: number[] } = {}
): Promise<GroupingRow[]> {
  if (where.songIds) {
    if (where.songIds.length === 0) {
      return [];
    }
    const rows: GroupingRow[] = [];
    for (const chunk of chunksOf([...new Set(where.songIds)], ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      rows.push(
        ...(await db.getAllAsync<GroupingRow>(
          `${SELECT_GROUPING} WHERE s.id IN (${placeholders})`,
          ...chunk
        ))
      );
    }
    return rows;
  }
  if (where.audiobooksOnly) {
    return db.getAllAsync<GroupingRow>(`${SELECT_GROUPING} WHERE s.is_audiobook = 1`);
  }
  return db.getAllAsync<GroupingRow>(SELECT_GROUPING);
}

async function upsertBook(
  db: SQLiteDatabase,
  draft: AudiobookDraft<GroupingRow>,
  now: number,
  options: {
    manual?: boolean;
    audiobookType?: AudiobookType;
    sourceType?: AudiobookSourceType;
    detectionMethod?: string | null;
    detectionConfidence?: number;
  } = {}
): Promise<number> {
  const totalDuration =
    draft.totalDuration ||
    draft.chapters.reduce((sum, chapter) => sum + (chapter.duration || 0), 0);
  const existing = await db.getFirstAsync<{ id: number; manually_classified: number }>(
    'SELECT id, manually_classified FROM audiobooks WHERE book_key = ?',
    draft.key
  );
  if (existing) {
    // Una decisión manual del usuario nunca se pisa desde el escaneo.
    if (existing.manually_classified === 1 && !options.manual) {
      await db.runAsync(
        `UPDATE audiobooks
         SET artwork_uri = CASE WHEN artwork_manual = 1 THEN artwork_uri ELSE COALESCE(artwork_uri, ?) END,
             total_duration = ?,
             updated_at = ?
         WHERE id = ?`,
        draft.artwork,
        totalDuration,
        now,
        existing.id
      );
      return existing.id;
    }
    await db.runAsync(
      `UPDATE audiobooks
       SET artwork_uri = CASE WHEN artwork_manual = 1 THEN artwork_uri ELSE COALESCE(artwork_uri, ?) END,
           total_duration = ?,
           audiobook_type = COALESCE(?, audiobook_type),
           source_type = COALESCE(?, source_type),
           detection_method = COALESCE(?, detection_method),
           detection_confidence = COALESCE(?, detection_confidence),
           manually_classified = MAX(manually_classified, ?),
           updated_at = ?
       WHERE id = ?`,
      draft.artwork,
      totalDuration,
      options.audiobookType ?? null,
      options.sourceType ?? null,
      options.detectionMethod ?? null,
      options.detectionConfidence ?? null,
      options.manual ? 1 : 0,
      now,
      existing.id
    );
    return existing.id;
  }
  const result = await db.runAsync(
    `INSERT INTO audiobooks
       (book_key, title, author, narrator, series, artwork_uri, audiobook_type,
        source_type, detection_method, detection_confidence, manually_classified,
        total_duration, created_at, updated_at)
     VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    draft.key,
    draft.title,
    draft.author,
    draft.artwork,
    options.audiobookType ?? 'multi_chapter',
    options.sourceType ?? 'scan',
    options.detectionMethod ?? null,
    options.detectionConfidence ?? 0,
    options.manual ? 1 : 0,
    totalDuration,
    now,
    now
  );
  return result.lastInsertRowId;
}

async function assignChapters(
  db: SQLiteDatabase,
  audiobookId: number,
  chapterIds: number[]
): Promise<void> {
  for (const chunk of chunksOf(chapterIds, ID_CHUNK_SIZE)) {
    const placeholders = chunk.map(() => '?').join(',');
    await db.runAsync(
      `UPDATE songs SET audiobook_id = ?, is_audiobook = 1
       WHERE id IN (${placeholders})`,
      audiobookId,
      ...chunk
    );
  }
}

/** Elimina libros que ya no tienen ningún capítulo (p. ej. tras reclasificar). */
async function deleteEmptyBooks(db: SQLiteDatabase): Promise<void> {
  await db.runAsync(
    `DELETE FROM audiobooks
     WHERE id NOT IN (SELECT audiobook_id FROM songs WHERE audiobook_id IS NOT NULL)`
  );
}

async function rebuildBooks(db: SQLiteDatabase): Promise<void> {
  const rows = await loadGroupingRows(db, { audiobooksOnly: true });
  const drafts = planAudiobookBooks(rows);
  const now = Date.now();

  await runInTransaction(db, async () => {
    // Exclusividad: una pista que volvió a Canciones no conserva el enlace.
    await db.runAsync(
      'UPDATE songs SET audiobook_id = NULL WHERE is_audiobook = 0 AND audiobook_id IS NOT NULL'
    );
    for (const draft of drafts) {
      const bookId = await upsertBook(db, draft, now);
      await assignChapters(
        db,
        bookId,
        draft.chapters.map((chapter) => chapter.id)
      );
    }
    await deleteEmptyBooks(db);
  });
}

export const audiobookRepository = {
  async getAll(): Promise<StoredAudiobookWithChapters[]> {
    const db = await getDatabase();
    const books = await db.getAllAsync<AudiobookRow>(`${SELECT_BOOKS} ORDER BY title COLLATE NOCASE`);
    if (books.length === 0) {
      return [];
    }
    const chapterRows = await db.getAllAsync<{ id: number; audiobook_id: number }>(
      `SELECT id, audiobook_id FROM songs
       WHERE audiobook_id IS NOT NULL
       ORDER BY track_number IS NULL, track_number, title COLLATE NOCASE`
    );
    const chaptersByBook = new Map<number, number[]>();
    for (const row of chapterRows) {
      const bucket = chaptersByBook.get(row.audiobook_id);
      if (bucket) {
        bucket.push(row.id);
      } else {
        chaptersByBook.set(row.audiobook_id, [row.id]);
      }
    }
    const filesByBook = await loadFilesByBook(db, books.map((row) => row.id));
    return books.map((row) => ({
      ...mapBook(row),
      chapterIds: chaptersByBook.get(row.id) ?? [],
      files: filesByBook.get(row.id) ?? [],
    }));
  },

  async getById(id: number): Promise<StoredAudiobookWithChapters | null> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<AudiobookRow>(`${SELECT_BOOKS} WHERE id = ?`, id);
    if (!row) {
      return null;
    }
    const chapters = await db.getAllAsync<{ id: number }>(
      `SELECT id FROM songs WHERE audiobook_id = ?
       ORDER BY track_number IS NULL, track_number, title COLLATE NOCASE`,
      id
    );
    const filesByBook = await loadFilesByBook(db, [id]);
    return {
      ...mapBook(row),
      chapterIds: chapters.map((chapter) => chapter.id),
      files: filesByBook.get(id) ?? [],
    };
  },

  /**
   * Edita los metadatos propios del libro (título, autor, narrador, serie,
   * descripción, portada y tipo). Cuando el usuario fija el tipo se marca
   * `manually_classified` para que el escáner no lo sobrescriba.
   */
  async updateMetadata(id: number, patch: AudiobookPatch): Promise<void> {
    const db = await getDatabase();
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    if (patch.title !== undefined) {
      sets.push('title = ?');
      values.push(patch.title);
    }
    if (patch.author !== undefined) {
      sets.push('author = ?');
      values.push(patch.author);
    }
    if (patch.narrator !== undefined) {
      sets.push('narrator = ?');
      values.push(patch.narrator);
    }
    if (patch.series !== undefined) {
      sets.push('series = ?');
      values.push(patch.series);
    }
    if (patch.description !== undefined) {
      sets.push('description = ?');
      values.push(patch.description);
    }
    if (patch.artwork !== undefined) {
      sets.push('artwork_uri = ?');
      values.push(patch.artwork);
    }
    /**
     * `artworkManual` decide si el escaneo puede reemplazar la portada. Fijar
     * una URI concreta es una decisión manual salvo que el llamador indique lo
     * contrario; liberar la marca devuelve el libro a la reconciliación
     * automática. El sello `artwork_checked_at` se limpia al liberar para que
     * la próxima pasada vuelva a resolver la portada.
     */
    const artworkManual =
      patch.artworkManual ??
      (patch.artwork !== undefined ? true : undefined);
    if (artworkManual !== undefined) {
      sets.push('artwork_manual = ?');
      values.push(artworkManual ? 1 : 0);
      if (artworkManual) {
        sets.push('artwork_checked_at = ?');
        values.push(Date.now());
      } else {
        sets.push('artwork_checked_at = NULL');
      }
    }
    if (patch.audiobookType !== undefined) {
      sets.push('audiobook_type = ?', 'manually_classified = 1', "source_type = 'manual'");
      values.push(patch.audiobookType);
    }
    if (sets.length === 0) {
      return;
    }
    const now = Date.now();
    sets.push('updated_at = ?');
    values.push(now, id);
    await db.runAsync(`UPDATE audiobooks SET ${sets.join(', ')} WHERE id = ?`, ...values);
    if (patch.artwork !== undefined) {
      // El libro y sus capítulos comparten la portada elegida por el usuario.
      await db.runAsync(
        `UPDATE songs
            SET artwork_uri = ?, artwork_checked_at = ?
          WHERE audiobook_id = ? AND is_audiobook = 1`,
        patch.artwork,
        now,
        id
      );
    }
  },

  /**
   * Reconstruye el enlace `songs.audiobook_id` de los libros existentes.
   * Idempotente: sin cambios no duplica libros ni toca sus metadatos.
   */
  async rebuild(): Promise<void> {
    const db = await getDatabase();
    await rebuildBooks(db);
  },

  /**
   * Libros con los capítulos que bastan para resolver su portada.
   *
   * LÓGICA: la portada de cada audiolibro se decide solo con sus propios
   * archivos (huella, URI y carpeta). Los libros manuales también se incluyen
   * porque ocupan una carpeta y deben contar al detectar carpetas compartidas.
   */
  async listArtworkTargets(): Promise<AudiobookArtworkTarget[]> {
    const db = await getDatabase();
    const books = await db.getAllAsync<{
      id: number;
      artwork_uri: string | null;
      artwork_manual: number;
      artwork_checked_at: number | null;
    }>(
      `SELECT id, artwork_uri, artwork_manual, artwork_checked_at
       FROM audiobooks
       ORDER BY id`
    );
    if (books.length === 0) {
      return [];
    }
    const rows = await db.getAllAsync<{
      audiobook_id: number;
      id: number;
      media_id: string;
      uri: string;
      content_key: string | null;
      folder_name: string | null;
    }>(
      `SELECT audiobook_id, id, media_id, uri, content_key, folder_name
       FROM songs
       WHERE audiobook_id IS NOT NULL
       ORDER BY audiobook_id, track_number IS NULL, track_number, title COLLATE NOCASE`
    );
    const chaptersByBook = new Map<number, AudiobookArtworkChapter[]>();
    for (const row of rows) {
      const chapter: AudiobookArtworkChapter = {
        songId: row.id,
        mediaId: row.media_id,
        uri: row.uri,
        contentKey: row.content_key,
        folder: row.folder_name,
      };
      const bucket = chaptersByBook.get(row.audiobook_id);
      if (bucket) {
        bucket.push(chapter);
      } else {
        chaptersByBook.set(row.audiobook_id, [chapter]);
      }
    }
    return books.map((book) => ({
      id: book.id,
      artwork: book.artwork_uri,
      artworkManual: book.artwork_manual === 1,
      artworkCheckedAt: book.artwork_checked_at ?? null,
      chapters: chaptersByBook.get(book.id) ?? [],
    }));
  },

  /** Marca para revalidar los libros que contienen alguna de esas pistas. */
  async markArtworkDirtyByMediaIds(mediaIds: readonly string[]): Promise<void> {
    const unique = [...new Set(mediaIds)].filter((id) => id.length > 0);
    if (unique.length === 0) {
      return;
    }
    const db = await getDatabase();
    for (const chunk of chunksOf(unique, ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      await db.runAsync(
        `UPDATE audiobooks
            SET artwork_checked_at = NULL
          WHERE artwork_manual = 0
            AND id IN (
              SELECT audiobook_id FROM songs
               WHERE audiobook_id IS NOT NULL AND media_id IN (${placeholders})
            )`,
        ...chunk
      );
    }
  },

  /** Igual que `markArtworkDirtyByMediaIds`, pero por id interno de pista. */
  async markArtworkDirtyBySongIds(songIds: readonly number[]): Promise<void> {
    const unique = [...new Set(songIds)];
    if (unique.length === 0) {
      return;
    }
    const db = await getDatabase();
    for (const chunk of chunksOf(unique, ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      await db.runAsync(
        `UPDATE audiobooks
            SET artwork_checked_at = NULL
          WHERE artwork_manual = 0
            AND id IN (
              SELECT audiobook_id FROM songs
               WHERE audiobook_id IS NOT NULL AND id IN (${placeholders})
            )`,
        ...chunk
      );
    }
  },

  /**
   * Persiste la portada resuelta de un libro y la comparte con sus capítulos.
   *
   * LÓGICA: la reconciliación automática nunca toca un libro con portada
   * manual. `artwork_checked_at` sella también los capítulos para que el
   * barrido de carátulas no vuelva a inyectar arte de álbum en ellos.
   */
  async applyArtwork(
    audiobookId: number,
    artworkUri: string | null,
    checkedAt: number
  ): Promise<void> {
    const db = await getDatabase();
    await runInTransaction(db, async () => {
      await db.runAsync(
        `UPDATE audiobooks
            SET artwork_uri = ?, artwork_checked_at = ?, updated_at = ?
          WHERE id = ? AND artwork_manual = 0`,
        artworkUri,
        checkedAt,
        checkedAt,
        audiobookId
      );
      await db.runAsync(
        `UPDATE songs
            SET artwork_uri = ?, artwork_checked_at = ?
          WHERE audiobook_id = ? AND is_audiobook = 1
            AND audiobook_id IN (SELECT id FROM audiobooks WHERE artwork_manual = 0)`,
        artworkUri,
        checkedAt,
        audiobookId
      );
    });
  },

  /**
   * Detección automática tras un escaneo. Solo toca canciones sin decisión
   * manual (`audiobook_manual = 0`), de modo que «agregar/remover como
   * audiolibro» sobrevive a los escaneos siguientes.
   *
   * `force` permite «Reevaluar audiolibros» aunque la detección automática
   * esté desactivada.
   */
  async reclassify(
    options: { autoDetect?: boolean; thresholdMinutes?: number; force?: boolean } = {}
  ): Promise<void> {
    if (options.autoDetect === false && !options.force) {
      return;
    }
    const thresholdMinutes = options.thresholdMinutes ?? DEFAULT_AUDIOBOOK_THRESHOLD_MINUTES;
    const db = await getDatabase();
    const rows = await db.getAllAsync<{
      id: number;
      album: string;
      artist: string;
      title: string;
      uri: string;
      folder: string | null;
      duration: number;
    }>(
      `SELECT s.id, al.title AS album, ar.name AS artist,
              s.title, s.uri, s.folder_name AS folder, s.duration
       FROM songs s
       JOIN albums al ON al.id = s.album_id
       JOIN artists ar ON ar.id = s.artist_id
       WHERE s.is_available = 1`
    );
    const detected = detectAudiobookSongIds(rows, { thresholdMinutes });

    await runInTransaction(db, async () => {
      await db.runAsync(
        `UPDATE songs
         SET is_audiobook = 0,
             audiobook_id = CASE WHEN audiobook_manual = 1 THEN audiobook_id ELSE NULL END
         WHERE audiobook_manual = 0 AND is_available = 1`
      );
      for (const chunk of chunksOf([...detected], ID_CHUNK_SIZE)) {
        const placeholders = chunk.map(() => '?').join(',');
        await db.runAsync(
          `UPDATE songs SET is_audiobook = 1
           WHERE audiobook_manual = 0 AND id IN (${placeholders})`,
          ...chunk
        );
      }
    });
    await rebuildBooks(db);
  },

  /**
   * Marca/desmarca canciones como audiolibro y mantiene su libro.
   *
   * Al marcar, agrupa la selección como libros (cada archivo completo es un
   * libro y los capítulos del mismo libro se unen) y crea un libro por grupo;
   * una canción suelta genera un libro de un capítulo. Al desmarcar, limpia
   * `audiobook_id` y elimina los libros que quedan vacíos. Todo ocurre en una
   * sola transacción.
   *
   * Devuelve los ids de los libros afectados.
   */
  async setSongsAudiobook(songIds: number[], isAudiobook: boolean): Promise<number[]> {
    if (songIds.length === 0) {
      return [];
    }
    const db = await getDatabase();
    const uniqueIds = [...new Set(songIds)];

    if (!isAudiobook) {
      await runInTransaction(db, async () => {
        for (const chunk of chunksOf(uniqueIds, ID_CHUNK_SIZE)) {
          const placeholders = chunk.map(() => '?').join(',');
          await db.runAsync(
            `UPDATE songs
             SET is_audiobook = 0, audiobook_manual = 1, audiobook_id = NULL
             WHERE id IN (${placeholders})`,
            ...chunk
          );
        }
        await deleteEmptyBooks(db);
      });
      return [];
    }

    const rows = await loadGroupingRows(db, { songIds: uniqueIds });
    const drafts = planAudiobookBooks(rows);
    const now = Date.now();
    const bookIds: number[] = [];

    await runInTransaction(db, async () => {
      for (const chunk of chunksOf(uniqueIds, ID_CHUNK_SIZE)) {
        const placeholders = chunk.map(() => '?').join(',');
        await db.runAsync(
          `UPDATE songs SET is_audiobook = 1, audiobook_manual = 1
           WHERE id IN (${placeholders})`,
          ...chunk
        );
      }
      for (const draft of drafts) {
        const bookId = await upsertBook(db, draft, now, {
          manual: true,
          audiobookType: draft.chapters.length > 1 ? 'multi_chapter' : 'single_file',
          sourceType: 'manual',
          detectionMethod: 'manual-selection',
          detectionConfidence: 1,
        });
        bookIds.push(bookId);
        await assignChapters(
          db,
          bookId,
          draft.chapters.map((chapter) => chapter.id)
        );
      }
      // Los libros anteriores de las pistas movidas pueden quedar vacíos.
      await deleteEmptyBooks(db);
    });

    return bookIds;
  },

  /**
   * Crea o actualiza un libro detectado por el escáner dedicado.
   *
   * LÓGICA: `book_key` garantiza idempotencia. El inventario de archivos se
   * reemplaza en la misma transacción, de modo que un reescaneo refleja
   * altas/bajas sin duplicar filas. Si el usuario fijó el tipo a mano, el
   * escaneo solo refresca duración y portada ausente: nunca cambia el tipo ni
   * los metadatos que el usuario corrigió.
   */
  async upsertDetected(input: DetectedAudiobookInput): Promise<number> {
    const db = await getDatabase();
    const now = Date.now();
    let bookId = 0;

    await runInTransaction(db, async () => {
      const existing = await db.getFirstAsync<{ id: number; manually_classified: number }>(
        'SELECT id, manually_classified FROM audiobooks WHERE book_key = ?',
        input.key
      );

      if (existing) {
        bookId = existing.id;
        if (existing.manually_classified === 1) {
          await db.runAsync(
            `UPDATE audiobooks
             SET artwork_uri = CASE WHEN artwork_manual = 1 THEN artwork_uri ELSE COALESCE(artwork_uri, ?) END,
                 total_duration = ?,
                 updated_at = ?
             WHERE id = ?`,
            input.artwork ?? null,
            Math.max(0, input.totalDuration),
            now,
            bookId
          );
        } else {
          await db.runAsync(
            `UPDATE audiobooks
             SET title = ?,
                 author = ?,
                 narrator = COALESCE(?, narrator),
                 description = COALESCE(?, description),
                 artwork_uri = CASE WHEN artwork_manual = 1 THEN artwork_uri ELSE COALESCE(artwork_uri, ?) END,
                 audiobook_type = ?,
                 source_type = ?,
                 source_uri = COALESCE(?, source_uri),
                 detection_method = ?,
                 detection_confidence = ?,
                 total_duration = ?,
                 updated_at = ?
             WHERE id = ?`,
            input.title,
            input.author,
            input.narrator ?? null,
            input.description ?? null,
            input.artwork ?? null,
            input.audiobookType,
            input.sourceType,
            input.sourceUri,
            input.detectionMethod,
            Math.max(0, Math.min(1, input.detectionConfidence)),
            Math.max(0, input.totalDuration),
            now,
            bookId
          );
        }
      } else {
        const result = await db.runAsync(
          `INSERT INTO audiobooks
             (book_key, title, author, narrator, description, artwork_uri,
              audiobook_type, source_type, source_uri, detection_method,
              detection_confidence, manually_classified, total_duration,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          input.key,
          input.title,
          input.author,
          input.narrator ?? null,
          input.description ?? null,
          input.artwork ?? null,
          input.audiobookType,
          input.sourceType,
          input.sourceUri,
          input.detectionMethod,
          Math.max(0, Math.min(1, input.detectionConfidence)),
          Math.max(0, input.totalDuration),
          now,
          now
        );
        bookId = result.lastInsertRowId;
      }

      await db.runAsync('DELETE FROM audiobook_files WHERE audiobook_id = ?', bookId);
      for (const file of input.files) {
        await db.runAsync(
          `INSERT INTO audiobook_files
             (audiobook_id, song_id, file_uri, file_name, chapter_title,
              chapter_number, track_index, duration, file_size, mime_type,
              format, playback_position, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          bookId,
          file.songId ?? null,
          file.uri,
          file.fileName,
          file.chapterTitle ?? null,
          file.chapterNumber ?? null,
          file.trackIndex ?? null,
          Math.max(0, file.duration ?? 0),
          file.fileSize ?? null,
          file.mimeType ?? null,
          file.format ?? null,
          now
        );
      }
    });

    return bookId;
  },

  /** Reemplaza el inventario de archivos de un libro (uso manual). */
  async replaceFiles(audiobookId: number, files: AudiobookFileInput[]): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();
    await runInTransaction(db, async () => {
      await db.runAsync('DELETE FROM audiobook_files WHERE audiobook_id = ?', audiobookId);
      for (const file of files) {
        await db.runAsync(
          `INSERT INTO audiobook_files
             (audiobook_id, song_id, file_uri, file_name, chapter_title,
              chapter_number, track_index, duration, file_size, mime_type,
              format, playback_position, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
          audiobookId,
          file.songId ?? null,
          file.uri,
          file.fileName,
          file.chapterTitle ?? null,
          file.chapterNumber ?? null,
          file.trackIndex ?? null,
          Math.max(0, file.duration ?? 0),
          file.fileSize ?? null,
          file.mimeType ?? null,
          file.format ?? null,
          now
        );
      }
    });
  },

  /** Vincula un archivo del inventario con la pista que realmente suena. */
  async assignFileSong(
    audiobookId: number,
    fileUri: string,
    songId: number,
    chapterNumber?: number | null
  ): Promise<void> {
    const db = await getDatabase();
    await db.runAsync(
      `UPDATE audiobook_files
       SET song_id = ?, chapter_number = COALESCE(?, chapter_number)
       WHERE audiobook_id = ? AND file_uri = ?`,
      songId,
      chapterNumber ?? null,
      audiobookId,
      fileUri
    );
  },

  /** Guarda la posición interna de un archivo (para migrar progreso). */
  async saveFilePosition(audiobookId: number, fileUri: string, position: number): Promise<void> {
    const db = await getDatabase();
    await db.runAsync(
      'UPDATE audiobook_files SET playback_position = ? WHERE audiobook_id = ? AND file_uri = ?',
      Math.max(0, position),
      audiobookId,
      fileUri
    );
  },

  /** Elimina un libro y su inventario; las pistas quedan como canciones. */
  async deleteBook(id: number): Promise<void> {
    const db = await getDatabase();
    await runInTransaction(db, async () => {
      await db.runAsync('UPDATE songs SET audiobook_id = NULL, is_audiobook = 0 WHERE audiobook_id = ?', id);
      await db.runAsync('DELETE FROM audiobooks WHERE id = ?', id);
    });
  },

  async getProgressAll(): Promise<AudiobookProgress[]> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<ProgressRow>(
      `SELECT audiobook_id, song_id, position_seconds, duration_seconds, completed, updated_at
       FROM audiobook_progress`
    );
    return rows.map(mapProgress);
  },

  async getProgress(audiobookId: number): Promise<AudiobookProgress | null> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<ProgressRow>(
      `SELECT audiobook_id, song_id, position_seconds, duration_seconds, completed, updated_at
       FROM audiobook_progress WHERE audiobook_id = ?`,
      audiobookId
    );
    return row ? mapProgress(row) : null;
  },

  /**
   * Guarda la posición de un libro para «Continuar escuchando».
   *
   * LÓGICA: el libro se resuelve desde `songs.audiobook_id`, no desde el id que
   * trae el llamador. Una reclasificación o un escaneo puede mover el capítulo
   * a otro libro (o devolverlo a Canciones) mientras suena; escribir con el id
   * viejo violaba la clave foránea de `audiobook_progress`
   * (`FOREIGN KEY constraint failed`, código 19).
   */
  async saveProgress(
    progress: Omit<AudiobookProgress, 'updatedAt'> & { updatedAt?: number }
  ): Promise<void> {
    const db = await getDatabase();
    const current = await db.getFirstAsync<{ audiobook_id: number | null }>(
      'SELECT audiobook_id FROM songs WHERE id = ?',
      progress.songId
    );
    const audiobookId = current?.audiobook_id ?? null;
    if (audiobookId === null) {
      // La pista ya no es capítulo de ningún libro: no hay dónde guardar.
      return;
    }
    const updatedAt = progress.updatedAt ?? Date.now();
    await db.runAsync(
      `INSERT INTO audiobook_progress
         (audiobook_id, song_id, position_seconds, duration_seconds, completed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(audiobook_id) DO UPDATE SET
         song_id = excluded.song_id,
         position_seconds = excluded.position_seconds,
         duration_seconds = excluded.duration_seconds,
         completed = excluded.completed,
         updated_at = excluded.updated_at`,
      audiobookId,
      progress.songId,
      Math.max(0, progress.positionSeconds),
      Math.max(0, progress.durationSeconds),
      progress.completed ? 1 : 0,
      updatedAt
    );
  },

  async clearProgress(audiobookId: number): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('DELETE FROM audiobook_progress WHERE audiobook_id = ?', audiobookId);
  },
};
