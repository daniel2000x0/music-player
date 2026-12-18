import type { SQLiteDatabase } from 'expo-sqlite';

import { getDatabase } from '@/data/db/database';
import { runInTransaction } from '@/data/db/transaction';
import { audiobookRepository } from '@/data/repositories/audiobook.repository';
import { filenameFromUri } from '@/domain/library/content-key';
import type { StoredTrack } from '@/domain/library/scan-diff';
import type { Song, ScannedSong } from '@/types/song';

type SongRow = {
  id: number;
  media_id: string;
  uri: string;
  title: string;
  album_id: number;
  audiobook_id: number | null;
  artist: string;
  album: string;
  track_number: number | null;
  folder_name: string | null;
  duration: number;
  file_format: string | null;
  bit_depth: number | null;
  sample_rate: number | null;
  bitrate: number | null;
  has_lyrics: number | null;
  lyrics: string | null;
  artwork_uri: string | null;
  added_at: number;
  is_available: number;
  is_audiobook: number;
  play_count: number;
  last_played_at: number | null;
};

const SELECT_SONGS = `
  SELECT s.id, s.media_id, s.uri, s.title, s.album_id, s.audiobook_id,
         ar.name AS artist, al.title AS album,
         s.track_number, s.folder_name,
         s.duration, s.file_format, s.bit_depth, s.sample_rate, s.bitrate, s.has_lyrics, s.lyrics, s.artwork_uri, s.added_at,
         s.is_available, s.is_audiobook, s.play_count, s.last_played_at
  FROM songs s
  JOIN artists ar ON ar.id = s.artist_id
  JOIN albums al ON al.id = s.album_id
`;

/** Pista candidata del barrido de carátulas ausentes (`FASE 5.1`). */
export type ArtworkCandidate = {
  id: number;
  mediaId: string;
  uri: string;
  /** Álbum al que pertenece; agrupa la extracción por disco. */
  albumId: number;
  /** Huella usada como nombre de la portada persistente. */
  contentKey?: string | null;
};

/** Pista con una URI de portada ya persistida (para reparar archivos perdidos). */
export type StoredArtworkUri = {
  id: number;
  mediaId: string;
  uri: string;
  albumId: number;
  artworkUri: string;
  contentKey?: string | null;
};

/** Álbum con su URI de portada persistida (puede ser nula o estar rota). */
export type StoredAlbumArtwork = {
  id: number;
  artworkUri: string | null;
};

function mapSong(row: SongRow): Song {
  return {
    id: row.id,
    albumId: row.album_id,
    audiobookId: row.audiobook_id ?? null,
    mediaId: row.media_id,
    uri: row.uri,
    title: row.title,
    artist: row.artist,
    album: row.album,
    track: row.track_number,
    folder: row.folder_name,
    duration: row.duration,
    fileFormat: row.file_format,
    bitDepth: row.bit_depth,
    sampleRate: row.sample_rate,
    bitrate: row.bitrate,
    hasLyrics: row.has_lyrics === 1,
    lyrics: row.lyrics,
    artwork: row.artwork_uri,
    addedAt: row.added_at,
    isAvailable: row.is_available === 1,
    isAudiobook: row.is_audiobook === 1,
    playCount: row.play_count,
    lastPlayedAt: row.last_played_at,
  };
}

/**
 * Límite de parámetros por sentencia preparada.
 *
 * SQLite acepta 999 variables en compilaciones antiguas; con ids de mediática
 * (una variable por fila) se usa 500 para dejar margen a otros parámetros.
 */
const ID_CHUNK_SIZE = 500;

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/**
 * Devuelve el ID del artista (creándolo si no existe), memorizando por escaneo.
 *
 * RENDIMIENTO: una biblioteca tiene decenas de artistas, no uno por canción;
 * el caché evita repetir el SELECT (un round-trip al bridge nativo) por cada
 * canción del mismo artista.
 */
async function getOrCreateArtistId(
  name: string,
  now: number,
  cache: Map<string, number>
): Promise<number> {
  const cachedId = cache.get(name);
  if (cachedId !== undefined) {
    return cachedId;
  }
  const db = await getDatabase();
  const existing = await db.getFirstAsync<{ id: number }>(
    'SELECT id FROM artists WHERE name = ?',
    name
  );
  if (existing) {
    cache.set(name, existing.id);
    return existing.id;
  }
  const result = await db.runAsync(
    'INSERT INTO artists (name, created_at) VALUES (?, ?)',
    name,
    now
  );
  cache.set(name, result.lastInsertRowId);
  return result.lastInsertRowId;
}

/** Entrada del caché de álbumes por escaneo. */
type AlbumCacheEntry = {
  id: number;
  /** Si el álbum ya tiene portada en BD (o la recibió en este escaneo). */
  hasArtwork: boolean;
};

/**
 * Clave de comparación de títulos. No se persiste: sirve para reconocer el
 * mismo álbum aunque cambien mayúsculas, acentos o espacios.
 */
function albumTitleKey(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function albumCacheKey(title: string, folder: string | null): string {
  return `${albumTitleKey(title)}\u0000${folder ?? ''}`;
}

async function rememberAlbum(
  row: { id: number; artwork_uri: string | null },
  artwork: string | null,
  cacheKey: string,
  cache: Map<string, AlbumCacheEntry>
): Promise<number> {
  // Un re-escaneo que encuentra arte completa álbumes creados sin portada.
  if (artwork && !row.artwork_uri) {
    const db = await getDatabase();
    await db.runAsync('UPDATE albums SET artwork_uri = ? WHERE id = ?', artwork, row.id);
  }
  cache.set(cacheKey, {
    id: row.id,
    hasArtwork: Boolean(row.artwork_uri) || Boolean(artwork),
  });
  return row.id;
}

/**
 * Devuelve el ID del álbum (creándolo si no existe), memorizando por escaneo.
 *
 * RENDIMIENTO: mismo patrón que `getOrCreateArtistId`. El caché además
 * recuerda si el álbum ya tiene portada, de modo que el backfill de arte
 * (completar álbumes preexistentes sin portada) corre a lo sumo una vez por
 * álbum en todo el escaneo.
 *
 * IDENTIDAD: un disco con colaboraciones tiene un artista distinto en cada
 * pista, pero sigue siendo el mismo álbum. El artista de la pista no separa
 * el álbum: se reutiliza otra fila del mismo título cuando comparten carpeta,
 * carátula, números de pista que no se repiten, o cuando ninguna expone
 * carpeta (MediaStore). Con carpetas distintas y sin más evidencia se crea
 * una fila nueva, para no mezclar álbumes homónimos (p. ej. "Part 2").
 */
async function getOrCreateAlbumId(
  title: string,
  artistId: number,
  artwork: string | null,
  now: number,
  cache: Map<string, AlbumCacheEntry>,
  folder: string | null = null,
  track: number | null = null
): Promise<number> {
  const key = albumCacheKey(title, folder);
  const cached = cache.get(key);
  if (cached) {
    if (artwork && !cached.hasArtwork) {
      const db = await getDatabase();
      await db.runAsync('UPDATE albums SET artwork_uri = ? WHERE id = ?', artwork, cached.id);
      cached.hasArtwork = true;
    }
    return cached.id;
  }
  const db = await getDatabase();
  const existing = await db.getFirstAsync<{ id: number; artwork_uri: string | null }>(
    'SELECT id, artwork_uri FROM albums WHERE title = ? COLLATE NOCASE AND artist_id = ?',
    title,
    artistId
  );
  if (existing) {
    return rememberAlbum(existing, artwork, key, cache);
  }

  /**
   * Misma carpeta: es la señal más fuerte de que se trata del mismo disco.
   * Los URI de MediaStore no exponen carpeta, por eso existe el respaldo por
   * número de pista.
   */
  let shared: { id: number; artwork_uri: string | null } | null = null;
  if (folder) {
    shared = await db.getFirstAsync<{ id: number; artwork_uri: string | null }>(
      `SELECT al.id, al.artwork_uri
         FROM albums al
         JOIN songs s ON s.album_id = al.id
        WHERE al.title = ? COLLATE NOCASE
          AND s.folder_name = ?
        ORDER BY al.id ASC
        LIMIT 1`,
      title,
      folder
    );
  }
  /**
   * Pistas que no se repiten: un disco partido en varias filas de álbum tiene
   * números 1..N repartidos. Dos álbumes homónimos distintos suelen tener
   * ambos la pista 1, así que no se fusionan.
   */
  if (!shared && track !== null) {
    shared = await db.getFirstAsync<{ id: number; artwork_uri: string | null }>(
      `SELECT al.id, al.artwork_uri
         FROM albums al
        WHERE al.title = ? COLLATE NOCASE
          AND EXISTS (
            SELECT 1 FROM songs s
             WHERE s.album_id = al.id AND s.track_number IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM songs s
             WHERE s.album_id = al.id AND s.track_number = ?
          )
        ORDER BY al.id ASC
        LIMIT 1`,
      title,
      track
    );
  }
  /**
   * Sin carpeta (MediaStore) y sin número de pista: el título es la única
   * evidencia. Se reutiliza un álbum del mismo título cuyas pistas tampoco
   * exponen carpeta, para no crear uno por cada artista del disco.
   */
  if (!shared && !folder && track === null) {
    shared = await db.getFirstAsync<{ id: number; artwork_uri: string | null }>(
      `SELECT al.id, al.artwork_uri
         FROM albums al
        WHERE al.title = ? COLLATE NOCASE
          AND NOT EXISTS (
            SELECT 1 FROM songs s
             WHERE s.album_id = al.id AND s.folder_name IS NOT NULL
          )
        ORDER BY al.id ASC
        LIMIT 1`,
      title
    );
  }
  /**
   * Misma carátula resuelta: el escaneo agrupa el arte por álbum lógico, así
   * que dos pistas con el mismo título y la misma portada son el mismo disco
   * aunque el tag de artista difiera. Es la señal que pidió el usuario:
   * título igual + carátula igual → un solo álbum.
   */
  if (!shared && artwork) {
    shared = await db.getFirstAsync<{ id: number; artwork_uri: string | null }>(
      `SELECT id, artwork_uri FROM albums
        WHERE title = ? COLLATE NOCASE AND artwork_uri = ?
        ORDER BY id ASC
        LIMIT 1`,
      title,
      artwork
    );
  }
  if (shared) {
    return rememberAlbum(shared, artwork, key, cache);
  }

  const result = await db.runAsync(
    'INSERT INTO albums (title, artist_id, artwork_uri, created_at) VALUES (?, ?, ?, ?)',
    title,
    artistId,
    artwork,
    now
  );
  cache.set(key, { id: result.lastInsertRowId, hasArtwork: Boolean(artwork) });
  return result.lastInsertRowId;
}

/**
 * Libera una URI ocupada por OTRA fila para que un upsert/reubicación no choque
 * con `songs.uri` UNIQUE (error 19). La fila dueña ya no representa este archivo,
 * así que se le asigna una URI tumba estable y se marca no disponible, sin borrar
 * la fila (conserva favoritos/historial/playlists).
 */
async function releaseUriConflict(
  db: SQLiteDatabase,
  uri: string,
  keepMediaId: string
): Promise<void> {
  const conflict = await db.getFirstAsync<{ id: number; media_id: string; is_available: number }>(
    'SELECT id, media_id, is_available FROM songs WHERE uri = ? AND media_id != ?',
    uri,
    keepMediaId
  );
  if (!conflict) {
    return;
  }
  await db.runAsync(
    `UPDATE songs
     SET uri = CASE WHEN uri LIKE 'orphan://song/%' THEN uri ELSE 'orphan://song/' || id END,
         is_available = 0
     WHERE id = ?`,
    conflict.id
  );
}

export const songRepository = {
  /**
   * Estado guardado que necesita el diff del escaneo (`M-04`).
   *
   * Incluye las filas no disponibles para distinguir «reapareció» de «nueva»
   * y para no re-marcar ausentes ya podadas.
   */
  async getScanState(): Promise<StoredTrack[]> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<{
      media_id: string;
      modification_time: number | null;
      is_available: number;
      uri: string;
      duration: number;
      folder_name: string | null;
      artwork_uri: string | null;
      content_key: string | null;
    }>(
      `SELECT media_id, modification_time, is_available, uri, duration, folder_name,
              artwork_uri, content_key
       FROM songs`
    );
    return rows.map((row) => ({
      mediaId: row.media_id,
      modificationTime: row.modification_time,
      isAvailable: row.is_available === 1,
      uri: row.uri,
      filename: filenameFromUri(row.uri),
      folder: row.folder_name,
      durationMs: Math.round(row.duration * 1000),
      artworkUri: row.artwork_uri,
      contentKey: row.content_key,
    }));
  },

  /**
   * Upsert transaccional de un lote de pistas escaneadas.
   *
   * LÓGICA: el llamador entrega lotes acotados (ver `PERSIST_BATCH`). Dentro
   * de una sola transacción se resuelven artistas/álbumes con caché y se
   * escriben sentencias de 45 filas: en bibliotecas grandes esto reduce miles
   * de viajes al bridge nativo a decenas.
   *
   * NO resetea `is_available` de toda la tabla: la poda es explícita con
   * `markMissing` y solo con los ids que el diff demostró ausentes.
   *
   * METADATOS MANUALES (`FASE 5.2`): si el usuario editó el título, el artista
   * o el álbum (`metadata_manual = 1`), el upsert conserva esos valores y no
   * los pisa con las etiquetas del archivo.
   */
  async upsertBatch(scanned: ScannedSong[]): Promise<void> {
    if (scanned.length === 0) {
      return;
    }
    const db = await getDatabase();
    const now = Date.now();

    await runInTransaction(db, async () => {
      // Cachés por lote: los artistas/álbumes se repiten entre canciones, así
      // que se resuelven una sola vez (ver helpers arriba).
      const artistCache = new Map<string, number>();
      const albumCache = new Map<string, AlbumCacheEntry>();
      const rows: { item: ScannedSong; artistId: number; albumId: number }[] = [];

      for (const item of scanned) {
        const artistId = await getOrCreateArtistId(item.artist, now, artistCache);
        const albumId = await getOrCreateAlbumId(
          item.album,
          artistId,
          item.artwork,
          now,
          albumCache,
          item.folder,
          item.track
        );
        rows.push({ item, artistId, albumId });
      }

      // 45 filas × 20 parámetros = 900, por debajo del límite de 999 de SQLite.
      const CHUNK_SIZE = 45;
      for (const chunk of chunksOf(rows, CHUNK_SIZE)) {
        // Un URI puede quedar "secuestrado" por otra fila con distinto media_id
        // (p. ej. MediaStore reasignó el id). Liberarlo antes evita UNIQUE(uri)=19.
        for (const { item } of chunk) {
          await releaseUriConflict(db, item.uri, item.mediaId);
        }

        const placeholders = chunk
          .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
          .join(',');
        const params = chunk.flatMap(({ item, artistId, albumId }) => [
          item.mediaId,
          item.uri,
          item.title,
          artistId,
          albumId,
          item.track,
          item.folder,
          item.duration,
          item.fileFormat,
          item.bitDepth,
          item.sampleRate,
          item.bitrate,
          item.hasLyrics ? 1 : 0,
          item.lyrics,
          item.artwork,
          now,
          now,
          item.modificationTime,
          item.contentKey ?? null,
          now,
        ]);
        await db.runAsync(
          `INSERT INTO songs
            (media_id, uri, title, artist_id, album_id, track_number, folder_name,
             duration, file_format, bit_depth, sample_rate, bitrate, has_lyrics, lyrics, artwork_uri, added_at, last_seen_at, modification_time,
             content_key, artwork_checked_at, is_available)
           VALUES ${placeholders}
           ON CONFLICT(media_id) DO UPDATE SET
             uri = excluded.uri,
             title = CASE WHEN metadata_manual = 1 THEN title ELSE excluded.title END,
             artist_id = CASE WHEN metadata_manual = 1 THEN artist_id ELSE excluded.artist_id END,
             album_id = CASE WHEN metadata_manual = 1 THEN album_id ELSE excluded.album_id END,
             track_number = excluded.track_number,
             folder_name = excluded.folder_name,
             duration = excluded.duration,
             file_format = COALESCE(excluded.file_format, file_format),
             bit_depth = COALESCE(excluded.bit_depth, bit_depth),
             sample_rate = COALESCE(excluded.sample_rate, sample_rate),
             bitrate = COALESCE(excluded.bitrate, bitrate),
             has_lyrics = CASE WHEN excluded.has_lyrics = 1 OR has_lyrics = 1 THEN 1 ELSE 0 END,
              lyrics = COALESCE(excluded.lyrics, lyrics),
             artwork_uri = COALESCE(excluded.artwork_uri, artwork_uri),
             last_seen_at = excluded.last_seen_at,
             modification_time = excluded.modification_time,
             content_key = COALESCE(excluded.content_key, content_key),
              artwork_checked_at = excluded.artwork_checked_at,
             is_available = 1`,
          ...params
        );
      }
    });
  },

  /**
   * Reubica una pista ya guardada cuando cambia su `mediaId` o su URI.
   *
   * LÓGICA: se actualiza la MISMA fila (no se inserta otra), así que sobreviven
   * el id interno, favoritos, historial, playlists y las correcciones manuales.
   * Si el nuevo `media_id`/`uri` ya lo ocupa otra fila, se libera ese conflicto
   * (se tumba su URI y se marca no disponible) para evitar `UNIQUE` code 19.
   */
  async relocateSong(params: {
    oldMediaId: string;
    next: ScannedSong;
    contentKey: string | null;
    artworkUri: string | null;
  }): Promise<boolean> {
    const { oldMediaId, next, contentKey, artworkUri } = params;
    const db = await getDatabase();
    const now = Date.now();

    let relocated = false;
    await runInTransaction(db, async () => {
      const row = await db.getFirstAsync<{ id: number }>(
        'SELECT id FROM songs WHERE media_id = ?',
        oldMediaId
      );
      if (!row) {
        return;
      }
      const mediaConflict = await db.getFirstAsync<{ id: number }>(
        'SELECT id FROM songs WHERE id != ? AND media_id = ?',
        row.id,
        next.mediaId
      );
      if (mediaConflict) {
        return;
      }
      await releaseUriConflict(db, next.uri, oldMediaId);

      await db.runAsync(
        `UPDATE songs
         SET media_id = ?, uri = ?, folder_name = ?, duration = ?,
             file_format = COALESCE(?, file_format),
             bit_depth = COALESCE(?, bit_depth),
             sample_rate = COALESCE(?, sample_rate),
             bitrate = COALESCE(?, bitrate),
             has_lyrics = CASE WHEN ? = 1 OR has_lyrics = 1 THEN 1 ELSE 0 END,
              lyrics = COALESCE(?, lyrics),
             artwork_uri = ?, content_key = COALESCE(?, content_key),
             modification_time = ?,
             artwork_checked_at = CASE WHEN ? IS NULL THEN artwork_checked_at ELSE ? END,
             last_seen_at = ?, is_available = 1
         WHERE id = ?`,
        next.mediaId,
        next.uri,
        next.folder,
        next.duration,
        next.fileFormat,
        next.bitDepth,
        next.sampleRate,
        next.bitrate,
        next.hasLyrics ? 1 : 0,
        next.lyrics,
        artworkUri,
        contentKey,
        next.modificationTime,
        artworkUri,
        artworkUri,
        now,
        row.id
      );
      relocated = true;
    });
    return relocated;
  },

  /**
   * Poda lógica: marca como no disponibles las pistas que el diff declaró
   * ausentes. No borra filas para conservar favoritos, historial y playlists.
   */
  async markMissing(mediaIds: string[]): Promise<void> {
    if (mediaIds.length === 0) {
      return;
    }
    const db = await getDatabase();
    for (const chunk of chunksOf(mediaIds, ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      await db.runAsync(
        `UPDATE songs SET is_available = 0 WHERE media_id IN (${placeholders})`,
        ...chunk
      );
    }
  },

  /**
   * Canciones disponibles sin portada, candidatas al barrido de carátulas
   * (`FASE 5.1`).
   *
   * LÓGICA: con `force` se revisan todas las que no tienen portada (acción
   * manual, útil tras añadir un `cover.jpg` a una carpeta); sin él solo las que
   * nunca se verificaron (`artwork_checked_at IS NULL`), que son las filas
   * anteriores a la migración V7. Así el barrido automático corre una sola vez
   * por pista y no penaliza los arranques siguientes.
   */
  /**
   * Rellena `file_format` en pistas antiguas a partir de su URI.
   *
   * LÓGICA: el formato es derivado y barato de calcular; solo toca filas que
   * aún no lo tienen. Se usa tras el escaneo para que una migración v9 muestre
   * la etiqueta sin esperar a que el archivo cambie.
   */
  async backfillFileFormats(
    resolve: (uri: string) => string | null
  ): Promise<number> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<{ id: number; uri: string }>(
      'SELECT id, uri FROM songs WHERE file_format IS NULL'
    );
    if (rows.length === 0) {
      return 0;
    }

    let updated = 0;
    await runInTransaction(db, async () => {
      for (const chunk of chunksOf(rows, ID_CHUNK_SIZE)) {
        for (const row of chunk) {
          const format = resolve(row.uri);
          if (!format) {
            continue;
          }
          await db.runAsync('UPDATE songs SET file_format = ? WHERE id = ?', format, row.id);
          updated += 1;
        }
      }
    });
    return updated;
  },

  /**
   * Filas a las que aún no se les calculó la huella de contenido (V12).
   *
   * El sello `content_key_checked_at` distingue «no se ha intentado» de
   * «no se pudo calcular» (URI MediaStore/iOS): así un archivo ilegible no
   * obliga a reintentar la lectura en cada arranque.
   */
  async getContentKeyBackfillRows(): Promise<
    { id: number; uri: string; duration: number }[]
  > {
    const db = await getDatabase();
    return await db.getAllAsync<{ id: number; uri: string; duration: number }>(
      `SELECT id, uri, duration FROM songs
       WHERE content_key IS NULL AND content_key_checked_at IS NULL`
    );
  },

  /** Persiste el resultado del backfill de huellas, incluso cuando es `null`. */
  async setContentKeyChecks(
    updates: { id: number; contentKey: string | null }[],
    checkedAt: number
  ): Promise<void> {
    if (updates.length === 0) {
      return;
    }
    const db = await getDatabase();
    // 200 filas × 3 parámetros (id + huella) + 201 del `IN` = 601, por debajo
    // del límite de 999 variables de las compilaciones antiguas de SQLite.
    const CHUNK_SIZE = 200;
    await runInTransaction(db, async () => {
      for (const chunk of chunksOf(updates, CHUNK_SIZE)) {
        const cases = chunk.map(() => 'WHEN ? THEN ?').join(' ');
        const placeholders = chunk.map(() => '?').join(',');
        await db.runAsync(
          `UPDATE songs
           SET content_key = CASE id ${cases} END,
               content_key_checked_at = ?
           WHERE id IN (${placeholders})`,
          ...chunk.flatMap((item) => [item.id, item.contentKey]),
          checkedAt,
          ...chunk.map((item) => item.id)
        );
      }
    });
  },

  async getArtworkCandidates(force = false): Promise<ArtworkCandidate[]> {
    const db = await getDatabase();
    const pending = force
      ? 's.artwork_uri IS NULL'
      : 's.artwork_uri IS NULL AND s.artwork_checked_at IS NULL';
    const rows = await db.getAllAsync<{
      id: number;
      media_id: string;
      uri: string;
      album_id: number;
      content_key: string | null;
    }>(
      `SELECT s.id, s.media_id, s.uri, s.album_id, s.content_key
       FROM songs s
       WHERE s.is_available = 1 AND ${pending}`
    );
    return rows.map((row) => ({
      id: row.id,
      mediaId: row.media_id,
      uri: row.uri,
      albumId: row.album_id,
      contentKey: row.content_key,
    }));
  },

  /**
   * Pistas sin portada que ya fueron verificadas en un barrido anterior.
   *
   * El backfill automático no las vuelve a mirar, pero puede existir una imagen
   * persistida huérfana: el parser la escribió y la transacción de SQLite no
   * llegó a guardar la URI (o cambió la clave de caché). Estas filas se revisan
   * solo contra el archivo ya almacenado, sin leer audio.
   */
  async getArtworkRecoveryCandidates(): Promise<ArtworkCandidate[]> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<{
      id: number;
      media_id: string;
      uri: string;
      album_id: number;
      content_key: string | null;
    }>(
      `SELECT s.id, s.media_id, s.uri, s.album_id, s.content_key
       FROM songs s
       WHERE s.is_available = 1
         AND s.artwork_uri IS NULL
         AND s.artwork_checked_at IS NOT NULL`
    );
    return rows.map((row) => ({
      id: row.id,
      mediaId: row.media_id,
      uri: row.uri,
      albumId: row.album_id,
      contentKey: row.content_key,
    }));
  },

  /**
   * Persiste el resultado del barrido de un álbum: asigna la portada hallada
   * (si la hay) y sella `artwork_checked_at` en sus pistas candidatas.
   *
   * LÓGICA: la portada del álbum solo se completa si aún no tenía o si guardó
   * una cadena vacía; nunca pisa una portada existente. Las URIs no nulas pero
   * rotas las repara `runArtworkBackfill` con validación de archivo. El sellado
   * es por pista, de modo que un barrido interrumpido se reanuda donde quedó.
   */
  async applyArtworkBackfill(params: {
    songIds: number[];
    albumId: number;
    artwork: string | null;
    checkedAt: number;
  }): Promise<void> {
    const { songIds, albumId, artwork, checkedAt } = params;
    if (songIds.length === 0) {
      return;
    }
    const db = await getDatabase();
    await runInTransaction(db, async () => {
      for (const chunk of chunksOf(songIds, ID_CHUNK_SIZE)) {
        const placeholders = chunk.map(() => '?').join(',');
        if (artwork) {
          await db.runAsync(
            `UPDATE songs SET artwork_uri = ?, artwork_checked_at = ?
             WHERE id IN (${placeholders})`,
            artwork,
            checkedAt,
            ...chunk
          );
        } else {
          await db.runAsync(
            `UPDATE songs SET artwork_checked_at = ? WHERE id IN (${placeholders})`,
            checkedAt,
            ...chunk
          );
        }
      }
      if (artwork) {
        await db.runAsync(
          `UPDATE albums SET artwork_uri = ?
           WHERE id = ? AND (artwork_uri IS NULL OR artwork_uri = '')`,
          artwork,
          albumId
        );
      }
    });
  },

  /**
   * Álbumes con al menos una pista disponible y su URI de portada actual.
   *
   * LÓGICA: la UI solo pinta álbumes con pistas disponibles, así que esos son
   * los únicos que conviene validar. La URI puede ser `NULL`, una cadena vacía
   * o una ruta que ya no existe: la validación real (existencia y firma de
   * imagen) la hace el servicio, que es quien conoce `expo-file-system`.
   */
  async getStoredAlbumArtwork(): Promise<StoredAlbumArtwork[]> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<{ id: number; artwork_uri: string | null }>(
      `SELECT al.id, al.artwork_uri
       FROM albums al
       WHERE EXISTS (
         SELECT 1
         FROM songs s
         WHERE s.album_id = al.id AND s.is_available = 1
       )
       ORDER BY al.id`
    );
    return rows.map((row) => ({ id: row.id, artworkUri: row.artwork_uri }));
  },

  /**
   * Portadas de las pistas disponibles agrupadas por álbum, en orden estable.
   *
   * LÓGICA: al reparar un álbum solo se consultan los álbumes que necesitan
   * portada (no toda la biblioteca). Se devuelven todas las candidatas del
   * álbum para que el servicio elija la primera con firma de imagen válida; una
   * pista concreta puede tener una URI rota aunque otra del mismo disco no.
   */
  async getAlbumArtworkFallbacks(albumIds: number[]): Promise<Map<number, string[]>> {
    const result = new Map<number, string[]>();
    if (albumIds.length === 0) {
      return result;
    }
    const db = await getDatabase();
    for (const chunk of chunksOf([...new Set(albumIds)], ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      const rows = await db.getAllAsync<{ album_id: number; artwork_uri: string }>(
        `SELECT s.album_id, s.artwork_uri
         FROM songs s
         WHERE s.album_id IN (${placeholders})
           AND s.is_available = 1
           AND s.artwork_uri IS NOT NULL
           AND s.artwork_uri <> ''
         ORDER BY s.album_id ASC, s.id ASC`,
        ...chunk
      );
      for (const row of rows) {
        const bucket = result.get(row.album_id);
        if (bucket) {
          bucket.push(row.artwork_uri);
        } else {
          result.set(row.album_id, [row.artwork_uri]);
        }
      }
    }
    return result;
  },

  /**
   * Sustituye la portada de un álbum solo si sigue teniendo el valor leído.
   *
   * LÓGICA: `artwork_uri IS ?` compara de forma segura con `NULL` y con cadenas
   * (incluida `''`). Si otro proceso reparó el álbum entre la lectura y la
   * escritura, no se pisa el valor nuevo. Devuelve cuántas filas cambiaron.
   */
  async replaceAlbumArtwork(
    albumId: number,
    expected: string | null,
    next: string | null
  ): Promise<number> {
    const db = await getDatabase();
    const result = await db.runAsync(
      'UPDATE albums SET artwork_uri = ? WHERE id = ? AND artwork_uri IS ?',
      next,
      albumId,
      expected
    );
    return result.changes;
  },

  /**
   * URIs de portada ya guardadas. Alimenta la reparación de archivos borrados
   * por una limpieza de caché: la BD conserva la URI pero el archivo ya no está.
   */
  async getStoredArtworkUris(): Promise<StoredArtworkUri[]> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<{
      id: number;
      media_id: string;
      uri: string;
      album_id: number;
      artwork_uri: string;
      content_key: string | null;
    }>(
      `SELECT s.id, s.media_id, s.uri, s.album_id, s.artwork_uri, s.content_key
       FROM songs s
       WHERE s.is_available = 1 AND s.artwork_uri IS NOT NULL`
    );
    return rows.map((row) => ({
      id: row.id,
      mediaId: row.media_id,
      uri: row.uri,
      albumId: row.album_id,
      artworkUri: row.artwork_uri,
      contentKey: row.content_key,
    }));
  },

  /** Sustituye una URI de portada rota por la nueva en songs y albums. */
  async replaceArtworkUri(oldUri: string, newUri: string): Promise<void> {
    const db = await getDatabase();
    await runInTransaction(db, async () => {
      await db.runAsync(
        'UPDATE songs SET artwork_uri = ? WHERE artwork_uri = ?',
        newUri,
        oldUri
      );
      await db.runAsync(
        'UPDATE albums SET artwork_uri = ? WHERE artwork_uri = ?',
        newUri,
        oldUri
      );
    });
  },

  /** Libera una URI irreparable para que un barrido posterior pueda intentarlo. */
  async clearArtworkUri(uri: string): Promise<void> {
    const db = await getDatabase();
    await runInTransaction(db, async () => {
      await db.runAsync(
        `UPDATE songs SET artwork_uri = NULL, artwork_checked_at = NULL
         WHERE artwork_uri = ?`,
        uri
      );
      await db.runAsync('UPDATE albums SET artwork_uri = NULL WHERE artwork_uri = ?', uri);
    });
  },

  /** Ids de mediateca de las canciones disponibles (para detectar cambios). */
  async getAvailableMediaIds(): Promise<Set<string>> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<{ media_id: string }>(
      'SELECT media_id FROM songs WHERE is_available = 1'
    );
    return new Set(rows.map((row) => row.media_id));
  },

  async getAll(includeUnavailable = false): Promise<Song[]> {
    const db = await getDatabase();
    const where = includeUnavailable ? '' : 'WHERE s.is_available = 1';
    const rows = await db.getAllAsync<SongRow>(
      `${SELECT_SONGS} ${where} ORDER BY s.title COLLATE NOCASE ASC`
    );
    return rows.map(mapSong);
  },

  async getById(id: number): Promise<Song | null> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<SongRow>(`${SELECT_SONGS} WHERE s.id = ?`, id);
    return row ? mapSong(row) : null;
  },

  async getByIds(ids: number[]): Promise<Song[]> {
    if (ids.length === 0) {
      return [];
    }
    const db = await getDatabase();
    const map = new Map<number, Song>();
    // Bibliotecas grandes pueden pedir más de 999 ids; se consulta por bloques.
    for (const chunk of chunksOf([...new Set(ids)], ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      const rows = await db.getAllAsync<SongRow>(
        `${SELECT_SONGS} WHERE s.id IN (${placeholders})`,
        ...chunk
      );
      for (const row of rows) {
        map.set(row.id, mapSong(row));
      }
    }
    return ids.map((id) => map.get(id)).filter((song): song is Song => song !== undefined);
  },

  /**
   * Mapa `uri → id` para enlazar el inventario de archivos de un audiolibro con
   * sus pistas reproducibles. Consulta solo las columnas necesarias y respeta
   * el límite de parámetros de SQLite por bloques.
   */
  async getIdsByUris(uris: string[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (uris.length === 0) {
      return map;
    }
    const db = await getDatabase();
    for (const chunk of chunksOf([...new Set(uris)], ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      const rows = await db.getAllAsync<{ id: number; uri: string }>(
        `SELECT id, uri FROM songs WHERE uri IN (${placeholders})`,
        ...chunk
      );
      for (const row of rows) {
        map.set(row.uri, row.id);
      }
    }
    return map;
  },

  async incrementPlayCount(songId: number, playedAt: number): Promise<void> {
    const db = await getDatabase();
    await db.runAsync(
      `UPDATE songs
       SET play_count = play_count + 1, last_played_at = ?
       WHERE id = ?`,
      playedAt,
      songId
    );
  },

  async resetPlayStats(): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('UPDATE songs SET play_count = 0, last_played_at = NULL');
  },

  /**
   * Reclasifica audiolibros tras un escaneo: la heurística solo toca
   * canciones sin decisión manual del usuario (`audiobook_manual = 0`),
   * de modo que "agregar/remover como audiolibro" persiste entre escaneos.
   * Después reconstruye los libros para enlazar `songs.audiobook_id`.
   */
  async reclassifyAudiobooks(
    options: { autoDetect?: boolean; thresholdMinutes?: number; force?: boolean } = {}
  ): Promise<void> {
    await audiobookRepository.reclassify(options);
  },

  /**
   * Marca canciones como audiolibro (o las devuelve a Canciones).
   * Delega la creación/limpieza de libros al repositorio de audiolibros.
   */
  async setAudiobook(songIds: number[], isAudiobook: boolean): Promise<number[]> {
    return audiobookRepository.setSongsAudiobook(songIds, isAudiobook);
  },

  /**
   * Corrección local de los metadatos de una pista (`FASE 5.2`).
   *
   * LÓGICA: el título, el artista y el álbum se resuelven contra las tablas
   * reales (creando artista/álbum si hace falta) y se marca `metadata_manual`
   * para que el próximo escaneo no los pise con las etiquetas del archivo.
   * Solo se actualizan los campos presentes en `patch`.
   */
  async updateSongMetadata(
    songId: number,
    patch: { title?: string; artist?: string; album?: string }
  ): Promise<void> {
    const db = await getDatabase();
    const now = Date.now();
    const artistCache = new Map<string, number>();
    const albumCache = new Map<string, AlbumCacheEntry>();
    const sets: string[] = [];
    const params: (string | number)[] = [];

    const title = patch.title?.trim();
    if (title) {
      sets.push('title = ?');
      params.push(title);
    }

    let artistId: number | undefined;
    const artist = patch.artist?.trim();
    if (artist) {
      artistId = await getOrCreateArtistId(artist, now, artistCache);
      sets.push('artist_id = ?');
      params.push(artistId);
    }

    const album = patch.album?.trim();
    if (album) {
      // El álbum se identifica por (título, artista), pero una edición manual
      // puede reutilizar un álbum del mismo título con la misma carpeta/pista
      // (mismo disco) en vez de crear otro por el artista de la pista.
      const current = await db.getFirstAsync<{
        artist_id: number;
        folder_name: string | null;
        track_number: number | null;
      }>('SELECT artist_id, folder_name, track_number FROM songs WHERE id = ?', songId);
      const resolvedArtistId = artistId ?? current?.artist_id;
      if (resolvedArtistId === undefined) {
        return;
      }
      const albumId = await getOrCreateAlbumId(
        album,
        resolvedArtistId,
        null,
        now,
        albumCache,
        current?.folder_name ?? null,
        current?.track_number ?? null
      );
      sets.push('album_id = ?');
      params.push(albumId);
    }

    if (sets.length === 0) {
      return;
    }
    sets.push('metadata_manual = 1');
    await db.runAsync(
      `UPDATE songs SET ${sets.join(', ')} WHERE id = ?`,
      ...params,
      songId
    );
  },

  /**
   * Renombra un álbum (`FASE 5.2`).
   *
   * LÓGICA: si ya existe un álbum con el nuevo título para el mismo artista,
   * las pistas se fusionan en él (`UNIQUE(title, artist_id)` lo impide de otro
   * modo) y el álbum viejo se elimina. En ambos casos las pistas quedan con
   * `metadata_manual = 1` para que el escaneo no deshaga el cambio.
   */
  async renameAlbum(albumId: number, title: string): Promise<void> {
    const nextTitle = title.trim();
    if (!nextTitle) {
      return;
    }
    const db = await getDatabase();
    const album = await db.getFirstAsync<{
      id: number;
      title: string;
      artist_id: number;
      artwork_uri: string | null;
    }>('SELECT id, title, artist_id, artwork_uri FROM albums WHERE id = ?', albumId);
    if (!album || album.title === nextTitle) {
      return;
    }
    const existing = await db.getFirstAsync<{ id: number }>(
      'SELECT id FROM albums WHERE title = ? AND artist_id = ? AND id != ?',
      nextTitle,
      album.artist_id,
      albumId
    );

    await runInTransaction(db, async () => {
      if (existing) {
        await db.runAsync(
          'UPDATE songs SET album_id = ?, metadata_manual = 1 WHERE album_id = ?',
          existing.id,
          albumId
        );
        if (album.artwork_uri) {
          await db.runAsync(
            'UPDATE albums SET artwork_uri = COALESCE(artwork_uri, ?) WHERE id = ?',
            album.artwork_uri,
            existing.id
          );
        }
        await db.runAsync('DELETE FROM albums WHERE id = ?', albumId);
        return;
      }
      await db.runAsync('UPDATE albums SET title = ? WHERE id = ?', nextTitle, albumId);
      await db.runAsync('UPDATE songs SET metadata_manual = 1 WHERE album_id = ?', albumId);
    });
  },

  /**
   * Quita pistas de la biblioteca sin borrar el archivo (`FASE 5.2`).
   *
   * LÓGICA: se marca `is_available = 0` (desaparecen de la app) y se recuerda
   * el `media_id` en `ignored_media`, de modo que el escaneo no las vuelva a
   * añadir mientras el archivo siga en el dispositivo. Favoritos, historial y
   * playlists se conservan.
   */
  async removeFromLibrary(songIds: number[]): Promise<void> {
    if (songIds.length === 0) {
      return;
    }
    const db = await getDatabase();
    const now = Date.now();
    await runInTransaction(db, async () => {
      for (const chunk of chunksOf(songIds, ID_CHUNK_SIZE)) {
        const placeholders = chunk.map(() => '?').join(',');
        await db.runAsync(
          `INSERT OR IGNORE INTO ignored_media (media_id, created_at)
           SELECT media_id, ? FROM songs WHERE id IN (${placeholders})`,
          now,
          ...chunk
        );
        await db.runAsync(
          `UPDATE songs SET is_available = 0 WHERE id IN (${placeholders})`,
          ...chunk
        );
      }
    });
  },

  /** Marca pistas como no disponibles por id interno (tras borrar el archivo). */
  async markUnavailable(songIds: number[]): Promise<void> {
    if (songIds.length === 0) {
      return;
    }
    const db = await getDatabase();
    for (const chunk of chunksOf(songIds, ID_CHUNK_SIZE)) {
      const placeholders = chunk.map(() => '?').join(',');
      await db.runAsync(
        `UPDATE songs SET is_available = 0 WHERE id IN (${placeholders})`,
        ...chunk
      );
    }
  },

  /** Ids de mediateca que el usuario quitó de la biblioteca (filtro del escaneo). */
  async getIgnoredMediaIds(): Promise<Set<string>> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<{ media_id: string }>(
      'SELECT media_id FROM ignored_media'
    );
    return new Set(rows.map((row) => row.media_id));
  },

  /** Cuántas pistas hay quitadas de la biblioteca (sin borrar el archivo). */
  async countIgnored(): Promise<number> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM ignored_media'
    );
    return row?.count ?? 0;
  },

  /** Olvida las pistas quitadas para que el siguiente escaneo las recupere. */
  async restoreIgnored(): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('DELETE FROM ignored_media');
  },
};
