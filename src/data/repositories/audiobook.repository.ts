import { getDatabase } from '@/data/db/database';
import { runInTransaction } from '@/data/db/transaction';
import {
  DEFAULT_AUDIOBOOK_THRESHOLD_MINUTES,
  detectAudiobookSongIds,
  planAudiobookBooks,
  type AudiobookDraft,
} from '@/domain/library/audiobooks';
import type { SQLiteDatabase } from 'expo-sqlite';

import type { AudiobookPatch, AudiobookProgress } from '@/types/audiobook';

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
  artwork: string | null;
  createdAt: number;
  updatedAt: number;
};

/** Libro persistido con los ids de sus capítulos. */
export type StoredAudiobookWithChapters = StoredAudiobook & {
  chapterIds: number[];
};

type AudiobookRow = {
  id: number;
  book_key: string;
  title: string;
  author: string;
  narrator: string | null;
  series: string | null;
  artwork_uri: string | null;
  created_at: number;
  updated_at: number;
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
  SELECT id, book_key, title, author, narrator, series, artwork_uri, created_at, updated_at
  FROM audiobooks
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
    artwork: row.artwork_uri,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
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
  now: number
): Promise<number> {
  const existing = await db.getFirstAsync<{ id: number }>(
    'SELECT id FROM audiobooks WHERE book_key = ?',
    draft.key
  );
  if (existing) {
    // La portada nunca se pisa si el libro ya tiene una; título y autor se
    // respetan para no perder ediciones manuales.
    await db.runAsync(
      `UPDATE audiobooks
       SET artwork_uri = COALESCE(artwork_uri, ?), updated_at = ?
       WHERE id = ?`,
      draft.artwork,
      now,
      existing.id
    );
    return existing.id;
  }
  const result = await db.runAsync(
    `INSERT INTO audiobooks
       (book_key, title, author, narrator, series, artwork_uri, created_at, updated_at)
     VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)`,
    draft.key,
    draft.title,
    draft.author,
    draft.artwork,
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
    return books.map((row) => ({
      ...mapBook(row),
      chapterIds: chaptersByBook.get(row.id) ?? [],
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
    return { ...mapBook(row), chapterIds: chapters.map((chapter) => chapter.id) };
  },

  /** Edita los metadatos propios del libro (autor, narrador, serie, título). */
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
    if (sets.length === 0) {
      return;
    }
    sets.push('updated_at = ?');
    values.push(Date.now(), id);
    await db.runAsync(`UPDATE audiobooks SET ${sets.join(', ')} WHERE id = ?`, ...values);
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
        const bookId = await upsertBook(db, draft, now);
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

  /** Guarda la posición de un libro para «Continuar escuchando». */
  async saveProgress(
    progress: Omit<AudiobookProgress, 'updatedAt'> & { updatedAt?: number }
  ): Promise<void> {
    const db = await getDatabase();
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
      progress.audiobookId,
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
