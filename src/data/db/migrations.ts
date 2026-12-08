import type { SQLiteDatabase } from 'expo-sqlite';

import { runInTransaction } from '@/data/db/transaction';

/**
 * Migraciones incrementales de SQLite.
 *
 * LÓGICA: cada paso se valida contra el esquema real de la BD (ver
 * `migrateDatabase`); `PRAGMA user_version` queda solo como referencia.
 * Nunca se borran datos del usuario en una migración.
 */

export const DATABASE_VERSION = 17;

const V1 = `
CREATE TABLE IF NOT EXISTS artists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS albums (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  artist_id INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
  artwork_uri TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(title, artist_id)
);

CREATE TABLE IF NOT EXISTS songs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id TEXT NOT NULL UNIQUE,
  uri TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  artist_id INTEGER NOT NULL REFERENCES artists(id),
  album_id INTEGER NOT NULL REFERENCES albums(id),
  duration REAL NOT NULL DEFAULT 0,
  artwork_uri TEXT,
  added_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  is_available INTEGER NOT NULL DEFAULT 1,
  play_count INTEGER NOT NULL DEFAULT 0,
  last_played_at INTEGER
);

CREATE TABLE IF NOT EXISTS favorites (
  song_id INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  is_auto INTEGER NOT NULL DEFAULT 0,
  auto_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_songs (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY(playlist_id, song_id)
);

CREATE TABLE IF NOT EXISTS playback_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  played_at INTEGER NOT NULL,
  listened_seconds REAL NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_songs_artist ON songs(artist_id);
CREATE INDEX IF NOT EXISTS idx_songs_album ON songs(album_id);
CREATE INDEX IF NOT EXISTS idx_songs_title ON songs(title COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_songs_duration ON songs(duration);
CREATE INDEX IF NOT EXISTS idx_songs_added ON songs(added_at);
CREATE INDEX IF NOT EXISTS idx_songs_play_count ON songs(play_count);
CREATE INDEX IF NOT EXISTS idx_songs_last_played ON songs(last_played_at);
CREATE INDEX IF NOT EXISTS idx_playlist_songs_order ON playlist_songs(playlist_id, position);
CREATE INDEX IF NOT EXISTS idx_history_song ON playback_history(song_id, played_at);
`;

/**
 * V2: registro local de errores y advertencias de la app. Guarda contexto
 * (pantalla/servicio, acción en curso) y deduplica por huella para evitar
 * que un fallo repetido llene la tabla (actualiza contador y fecha).
 */
const V2 = `
CREATE TABLE IF NOT EXISTS error_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL CHECK (level IN ('error', 'warning')),
  scope TEXT NOT NULL,
  action TEXT NOT NULL,
  message TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_error_logs_last_seen ON error_logs(last_seen_at);
CREATE INDEX IF NOT EXISTS idx_error_logs_level ON error_logs(level, last_seen_at);
`;

/**
 * V6: sesión de reproducción persistida (`A-01`). Una sola fila (`id = 1`):
 * la app reproduce una cosa a la vez. El payload es el JSON de
 * `PlaybackSession` (ids de canción, no canciones completas).
 */
const V6 = `
CREATE TABLE IF NOT EXISTS playback_sessions (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  payload    TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

/**
 * V8: gestión de la biblioteca (`FASE 5.2`).
 *
 * LÓGICA: `ignored_media` recuerda los `media_id` que el usuario quitó de la
 * biblioteca sin borrar el archivo, para que el escaneo no los vuelva a
 * añadir. La columna `songs.metadata_manual` marca las pistas con correcciones
 * de título/artista/álbum hechas por el usuario, de modo que un reescaneo no
 * las pise con las etiquetas del archivo.
 */
const V8 = `
CREATE TABLE IF NOT EXISTS ignored_media (
  media_id   TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
`;

/**
 * V15: biblioteca de audiolibros independiente de los álbumes.
 *
 * LÓGICA: un audiolibro es una entidad propia. `book_key` guarda la identidad
 * de agrupación estable (carpeta primero; si no, álbum + autor) para que crear
 * libros sea idempotente. `songs.audiobook_id` enlaza cada capítulo sin borrar
 * su álbum/artista originales: la exclusividad se resuelve con
 * `is_audiobook`, no eliminando metadatos. `audiobook_progress` guarda la
 * posición de «Continuar escuchando» y se elimina con el libro.
 */
const V15_AUDIOBOOKS = `
CREATE TABLE IF NOT EXISTS audiobooks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_key    TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  author      TEXT NOT NULL,
  narrator    TEXT,
  series      TEXT,
  artwork_uri TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
`;

const V15_PROGRESS = `
CREATE TABLE IF NOT EXISTS audiobook_progress (
  audiobook_id     INTEGER PRIMARY KEY REFERENCES audiobooks(id) ON DELETE CASCADE,
  song_id          INTEGER REFERENCES songs(id) ON DELETE SET NULL,
  position_seconds REAL NOT NULL DEFAULT 0,
  duration_seconds REAL NOT NULL DEFAULT 0,
  completed        INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL
);
`;

/**
 * V16: biblioteca híbrida (archivo único y multicapítulo).
 *
 * LÓGICA: la tabla `audiobooks` de V15 sigue siendo la entidad del libro. Se
 * añaden columnas aditivas para describir el tipo (`single_file` /
 * `multi_chapter` / `unknown`), el origen (`scan` / `manual` / `import`), la
 * evidencia de clasificación y el estado manual. `audiobook_files` guarda el
 * inventario de archivos que forman el libro, aunque los capítulos reproducibles
 * sigan siendo `songs` (con `song_id` opcional para enlazarlos sin duplicar
 * ids, favoritos ni playlists).
 *
 * Nada de esto borra ni reescribe datos existentes: las columnas nuevas tienen
 * valores por defecto y los libros de V15 se consideran multicapítulo.
 */
const V16_AUDIOBOOK_FILES = `
CREATE TABLE IF NOT EXISTS audiobook_files (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  audiobook_id      INTEGER NOT NULL REFERENCES audiobooks(id) ON DELETE CASCADE,
  song_id           INTEGER REFERENCES songs(id) ON DELETE SET NULL,
  file_uri          TEXT NOT NULL,
  file_name         TEXT NOT NULL,
  chapter_title     TEXT,
  chapter_number    INTEGER,
  track_index       INTEGER,
  duration          REAL NOT NULL DEFAULT 0,
  file_size         INTEGER,
  mime_type         TEXT,
  format            TEXT,
  playback_position REAL NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  UNIQUE(audiobook_id, file_uri)
);
`;

type AlbumMergeRow = {
  id: number;
  title: string;
  artist_id: number;
  artwork_uri: string | null;
  created_at: number;
};

type SongAlbumIdentityRow = {
  album_id: number;
  folder_name: string | null;
  track_number: number | null;
};

type AlbumIdentity = {
  id: number;
  folders: Set<string>;
  tracks: Set<number>;
  hasAnyFolder: boolean;
};

/** Clave de título que ignora mayúsculas, acentos, ancho Unicode y espacios. */
function albumTitleKey(title: string): string {
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function hasArtwork(row: AlbumMergeRow): boolean {
  return typeof row.artwork_uri === 'string' && row.artwork_uri.trim() !== '';
}

/**
 * Fusiona los álbumes que en realidad son el mismo disco.
 *
 * CAUSA: `albums` se identifica por `(title, artist_id)` y el artista sale de
 * cada pista. Un disco con colaboraciones (o etiquetas inconsistentes) crea
 * una fila de álbum por artista aunque el título sea el mismo.
 *
 * REGLA: dentro de un grupo de títulos equivalentes se fusiona cuando:
 * - comparten una carpeta no nula (misma ubicación del disco),
 * - ninguna expone carpeta (MediaStore): el título es la identidad,
 * - comparten la misma carátula persistida, o
 * - una expone carpeta y la otra no, y sus pistas no se repiten.
 *
 * Las carpetas distintas entre sí no se mezclan: ahí puede haber dos discos
 * homónimos reales. NUNCA se compara por similitud de texto: "Part 2" es otro
 * título. Las pistas conservan su id, favoritos, playlists, historial y
 * estadísticas; solo cambia `songs.album_id`. La portada válida se conserva en
 * el álbum resultante y ningún archivo se borra. Es idempotente: sin
 * duplicados no escribe nada.
 */
export async function mergeDuplicateAlbums(db: SQLiteDatabase): Promise<void> {
  const albums = await db.getAllAsync<AlbumMergeRow>(
    'SELECT id, title, artist_id, artwork_uri, created_at FROM albums'
  );
  if (albums.length < 2) {
    return;
  }

  const byTitle = new Map<string, AlbumMergeRow[]>();
  for (const album of albums) {
    const key = albumTitleKey(album.title);
    const bucket = byTitle.get(key);
    if (bucket) {
      bucket.push(album);
    } else {
      byTitle.set(key, [album]);
    }
  }

  for (const group of byTitle.values()) {
    if (group.length < 2) {
      continue;
    }

    const rows = await db.getAllAsync<SongAlbumIdentityRow>(
      `SELECT album_id, folder_name, track_number FROM songs
        WHERE album_id IN (${group.map(() => '?').join(',')})`,
      ...group.map((album) => album.id)
    );

    const identities = new Map<number, AlbumIdentity>();
    for (const album of group) {
      identities.set(album.id, {
        id: album.id,
        folders: new Set(),
        tracks: new Set(),
        hasAnyFolder: false,
      });
    }
    for (const row of rows) {
      const identity = identities.get(row.album_id);
      if (!identity) {
        continue;
      }
      if (row.folder_name) {
        identity.folders.add(row.folder_name);
        identity.hasAnyFolder = true;
      }
      if (row.track_number !== null) {
        identity.tracks.add(row.track_number);
      }
    }

    const parent = new Map<number, number>(group.map((album) => [album.id, album.id]));
    const find = (id: number): number => {
      let root = id;
      while (parent.get(root) !== root) {
        root = parent.get(root) as number;
      }
      while (parent.get(id) !== root) {
        const next = parent.get(id) as number;
        parent.set(id, root);
        id = next;
      }
      return root;
    };
    const union = (a: number, b: number) => {
      const rootA = find(a);
      const rootB = find(b);
      if (rootA !== rootB) {
        parent.set(rootB, rootA);
      }
    };
    const tracksDisjoint = (a: AlbumIdentity, b: AlbumIdentity): boolean => {
      if (a.tracks.size === 0 || b.tracks.size === 0) {
        return false;
      }
      for (const track of a.tracks) {
        if (b.tracks.has(track)) {
          return false;
        }
      }
      return true;
    };
    const compatible = (a: AlbumIdentity, b: AlbumIdentity): boolean => {
      // Sin carpeta (MediaStore), el título es la única evidencia disponible:
      // no se crea una fila por artista aunque cambien los tags de cada pista.
      if (!a.hasAnyFolder && !b.hasAnyFolder) {
        return true;
      }
      if (a.hasAnyFolder && b.hasAnyFolder) {
        for (const folder of a.folders) {
          if (b.folders.has(folder)) {
            return true;
          }
        }
        return false;
      }
      // Una con carpeta y otra sin ella: solo con pistas que no se repiten.
      return tracksDisjoint(a, b);
    };

    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = identities.get(group[i].id);
        const b = identities.get(group[j].id);
        if (!a || !b) {
          continue;
        }
        /**
         * Título equivalente + misma carátula persistida es evidencia directa
         * de que es el mismo disco, aunque las rutas no expongan carpeta.
         */
        const sameArtwork =
          hasArtwork(group[i]) &&
          hasArtwork(group[j]) &&
          group[i].artwork_uri === group[j].artwork_uri;
        if (sameArtwork || compatible(a, b)) {
          union(a.id, b.id);
        }
      }
    }

    const clusters = new Map<number, AlbumMergeRow[]>();
    for (const album of group) {
      const root = find(album.id);
      const bucket = clusters.get(root);
      if (bucket) {
        bucket.push(album);
      } else {
        clusters.set(root, [album]);
      }
    }

    const songCounts = new Map<number, number>();
    for (const row of rows) {
      songCounts.set(row.album_id, (songCounts.get(row.album_id) ?? 0) + 1);
    }

    for (const cluster of clusters.values()) {
      if (cluster.length < 2) {
        continue;
      }
      // Portada válida primero; luego más canciones; luego el más antiguo.
      const ranked = [...cluster].sort((a, b) => {
        if (hasArtwork(a) !== hasArtwork(b)) {
          return hasArtwork(a) ? -1 : 1;
        }
        const countA = songCounts.get(a.id) ?? 0;
        const countB = songCounts.get(b.id) ?? 0;
        if (countA !== countB) {
          return countB - countA;
        }
        if (a.created_at !== b.created_at) {
          return a.created_at - b.created_at;
        }
        return a.id - b.id;
      });
      const canonical = ranked[0];
      const duplicates = ranked.slice(1);
      const keptArtwork = ranked.find((album) => hasArtwork(album))?.artwork_uri ?? null;
      const duplicateIds = duplicates.map((album) => album.id);
      const placeholders = duplicateIds.map(() => '?').join(',');

      await runInTransaction(db, async () => {
        await db.runAsync(
          `UPDATE songs SET album_id = ? WHERE album_id IN (${placeholders})`,
          canonical.id,
          ...duplicateIds
        );
        if (keptArtwork && keptArtwork !== canonical.artwork_uri) {
          await db.runAsync(
            'UPDATE albums SET artwork_uri = ? WHERE id = ?',
            keptArtwork,
            canonical.id
          );
        }
        await db.runAsync(
          `DELETE FROM albums WHERE id IN (${placeholders})`,
          ...duplicateIds
        );
      });
    }
  }
}

export async function migrateDatabase(db: SQLiteDatabase): Promise<void> {
  /**
   * Cada paso se decide por el ESQUEMA real (tablas/columnas presentes), no
   * solo por `PRAGMA user_version`: un bundle intermedio puede subir la
   * versión sin haber ejecutado el DDL, y confiar solo en el número dejaría
   * la BD sin columnas para siempre. Así la migración es idempotente y
   * auto-repara ese estado.
   */
  const tableExists = async (name: string): Promise<boolean> => {
    const row = await db.getFirstAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      name
    );
    return row != null;
  };
  const columnExists = async (table: string, column: string): Promise<boolean> => {
    const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
    return columns.some((col) => col.name === column);
  };

  if (!(await tableExists('songs'))) {
    await db.execAsync(V1);
  }

  if (!(await tableExists('error_logs'))) {
    await db.execAsync(V2);
  }

  // V6: sesión de reproducción persistida (`A-01`).
  if (!(await tableExists('playback_sessions'))) {
    await db.execAsync(V6);
  }

  // V8: pistas quitadas de la biblioteca sin borrar el archivo (`FASE 5.2`).
  if (!(await tableExists('ignored_media'))) {
    await db.execAsync(V8);
  }

  // V15: libros de audiolibros y su progreso de escucha.
  if (!(await tableExists('audiobooks'))) {
    await db.execAsync(V15_AUDIOBOOKS);
  }
  if (!(await tableExists('audiobook_progress'))) {
    await db.execAsync(V15_PROGRESS);
  }
  if (!(await columnExists('songs', 'audiobook_id'))) {
    await db.runAsync(
      'ALTER TABLE songs ADD COLUMN audiobook_id INTEGER REFERENCES audiobooks(id) ON DELETE SET NULL'
    );
  }

  if (!(await columnExists('songs', 'is_audiobook'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN is_audiobook INTEGER NOT NULL DEFAULT 0');
  }

  // V16: clasificación híbrida (TYPE A / TYPE B) e inventario de archivos.
  if (!(await tableExists('audiobook_files'))) {
    await db.execAsync(V16_AUDIOBOOK_FILES);
  }
  const audiobookColumns: [string, string][] = [
    ['description', 'ALTER TABLE audiobooks ADD COLUMN description TEXT'],
    [
      'audiobook_type',
      "ALTER TABLE audiobooks ADD COLUMN audiobook_type TEXT NOT NULL DEFAULT 'multi_chapter'",
    ],
    ['total_duration', 'ALTER TABLE audiobooks ADD COLUMN total_duration REAL NOT NULL DEFAULT 0'],
    [
      'source_type',
      "ALTER TABLE audiobooks ADD COLUMN source_type TEXT NOT NULL DEFAULT 'scan'",
    ],
    ['source_uri', 'ALTER TABLE audiobooks ADD COLUMN source_uri TEXT'],
    ['detection_method', 'ALTER TABLE audiobooks ADD COLUMN detection_method TEXT'],
    [
      'detection_confidence',
      'ALTER TABLE audiobooks ADD COLUMN detection_confidence REAL NOT NULL DEFAULT 0',
    ],
    [
      'manually_classified',
      'ALTER TABLE audiobooks ADD COLUMN manually_classified INTEGER NOT NULL DEFAULT 0',
    ],
    ['last_played_at', 'ALTER TABLE audiobooks ADD COLUMN last_played_at INTEGER'],
  ];
  for (const [column, sql] of audiobookColumns) {
    if (!(await columnExists('audiobooks', column))) {
      await db.runAsync(sql);
    }
  }
  /**
   * V17: portada propia por audiolibro.
   *
   * LÓGICA: `artwork_manual` protege una portada elegida por el usuario de la
   * reconciliación automática. `artwork_checked_at` evita reextraer la portada
   * de un libro que ya se verificó y no cambió. Ambas columnas son aditivas:
   * los libros existentes quedan con `artwork_manual = 0` y
   * `artwork_checked_at = NULL`, de modo que la primera pasada revalida su
   * portada sin perder nada. NUNCA se borra ni reescribe una URI aquí.
   */
  const audiobookArtworkColumns: [string, string][] = [
    [
      'artwork_manual',
      'ALTER TABLE audiobooks ADD COLUMN artwork_manual INTEGER NOT NULL DEFAULT 0',
    ],
    ['artwork_checked_at', 'ALTER TABLE audiobooks ADD COLUMN artwork_checked_at INTEGER'],
  ];
  for (const [column, sql] of audiobookArtworkColumns) {
    if (!(await columnExists('audiobooks', column))) {
      await db.runAsync(sql);
    }
  }
  /**
   * Relleno idempotente para libros creados por V15. La duración total se
   * deriva de los capítulos reales y la última escucha del progreso; ambos
   * `WHERE` evitan sobrescribir valores ya calculados.
   */
  await db.runAsync(
    `UPDATE audiobooks
        SET total_duration = (
          SELECT COALESCE(SUM(s.duration), 0)
            FROM songs s
           WHERE s.audiobook_id = audiobooks.id
        )
      WHERE total_duration = 0`
  );
  await db.runAsync(
    `UPDATE audiobooks
        SET last_played_at = (
          SELECT p.updated_at
            FROM audiobook_progress p
           WHERE p.audiobook_id = audiobooks.id
        )
      WHERE last_played_at IS NULL`
  );
  if (!(await columnExists('songs', 'audiobook_manual'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN audiobook_manual INTEGER NOT NULL DEFAULT 0');
  }
  if (!(await columnExists('songs', 'track_number'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN track_number INTEGER');
  }
  if (!(await columnExists('songs', 'folder_name'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN folder_name TEXT');
  }
  /**
   * V5: fecha de modificación del asset para el escaneo incremental (`M-04`).
   * `NULL` en filas anteriores a la migración; el primer diff las relee una
   * vez y a partir de ahí solo cambian las pistas realmente modificadas.
   */
  if (!(await columnExists('songs', 'modification_time'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN modification_time INTEGER');
  }
  /**
   * V7: fecha del último intento de extraer la portada de una pista (`FASE 5.1`).
   *
   * LÓGICA: la búsqueda de carátulas ausentes (formatos FLAC y arte de carpeta)
   * debe correr una sola vez por pista. Las filas anteriores a esta migración
   * quedan con `NULL` y son las únicas candidatas del primer barrido; a partir
   * de ahí cada intento (con o sin portada) sella la fecha y no se repite.
   */
  if (!(await columnExists('songs', 'artwork_checked_at'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN artwork_checked_at INTEGER');
  }
  /**
   * V8: corrección manual de metadatos (`FASE 5.2`).
   *
   * LÓGICA: `1` cuando el usuario editó el título, el artista o el álbum de la
   * pista. El upsert del escaneo respeta esas columnas y no las reescribe con
   * las etiquetas del archivo.
   */
  if (!(await columnExists('songs', 'metadata_manual'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN metadata_manual INTEGER NOT NULL DEFAULT 0');
  }
  /**
   * V9: formato de archivo para la etiqueta de calidad.
   *
   * LÓGICA: se guarda la extensión normalizada (`flac`, `mp3`, `m4a`...). Es
   * información derivada de la URI/nombre de archivo, así que `NULL` en filas
   * antiguas se rellena en el siguiente escaneo o con un backfill barato.
   */
  if (!(await columnExists('songs', 'file_format'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN file_format TEXT');
  }
  /**
   * V10: metadatos técnicos de audio para la etiqueta de calidad.
   *
   * LÓGICA: `bit_depth`, `sample_rate` y `bitrate` permiten mostrar formatos
   * como "FLAC 16/44.1 kHz · 1411 kbps". Son opcionales; si no se conocen quedan
   * en NULL y la UI degrada con gracia.
   */
  if (!(await columnExists('songs', 'bit_depth'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN bit_depth INTEGER');
  }
  if (!(await columnExists('songs', 'sample_rate'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN sample_rate INTEGER');
  }
  if (!(await columnExists('songs', 'bitrate'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN bitrate INTEGER');
  }
  /**
   * V11: indicador de letras disponibles.
   *
   * LÓGICA: disponibilidad (0/1) derivada de metadatos (USLT/SYLT, ©lyr,
   * LYRICS/UNSYNCEDLYRICS/SYNCEDLYRICS). V13 añade el texto; mientras tanto
   * NULL/0 en filas antiguas se rellena al reescanear el archivo.
   */
  if (!(await columnExists('songs', 'has_lyrics'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN has_lyrics INTEGER NOT NULL DEFAULT 0');
  }
  /**
   * V12: huella de contenido para reconocer una pista después de moverla o
   * renombrarla (`mediaId` puede cambiar). `content_key_checked_at` evita
   * recalcular la huella de filas cuyo URI no es legible (p. ej. MediaStore).
   * `NULL` en filas antiguas: el primer escaneo las calcula y, mientras tanto,
   * el apareamiento usa nombre + carpeta + duración.
   */
  if (!(await columnExists('songs', 'content_key'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN content_key TEXT');
  }
  if (!(await columnExists('songs', 'content_key_checked_at'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN content_key_checked_at INTEGER');
  }
  /**
   * V13: texto de la letra incrustada en el archivo.
   *
   * LÓGICA: columna opcional (NULL en bibliotecas ya escaneadas). El parser
   * recorta cada letra a `MAX_LYRICS_CHARS` para no inflar SQLite; se vuelve
   * a leer cuando el archivo cambia o se fuerza un escaneo completo.
   */
  if (!(await columnExists('songs', 'lyrics'))) {
    await db.runAsync('ALTER TABLE songs ADD COLUMN lyrics TEXT');
  }
  /**
   * V14: normaliza portadas vacías.
   *
   * LÓGICA: una cadena vacía en `artwork_uri` no es una portada y hacía que las
   * reparaciones que solo miraban `IS NULL` la ignoraran. Se convierte en
   * `NULL` para que el álbum/pista vuelva a ser candidato. Es idempotente y no
   * toca ninguna URI con contenido.
   */
  await db.runAsync("UPDATE songs SET artwork_uri = NULL WHERE artwork_uri = ''");
  await db.runAsync("UPDATE albums SET artwork_uri = NULL WHERE artwork_uri = ''");

  await db.execAsync('CREATE INDEX IF NOT EXISTS idx_songs_audiobook ON songs(is_audiobook)');
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_songs_audiobook_id ON songs(audiobook_id)'
  );
  await db.execAsync('CREATE INDEX IF NOT EXISTS idx_songs_content_key ON songs(content_key)');
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_songs_modification ON songs(modification_time)'
  );
  await db.execAsync('CREATE INDEX IF NOT EXISTS idx_songs_available ON songs(is_available)');
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_audiobooks_type ON audiobooks(audiobook_type)'
  );
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_audiobooks_source ON audiobooks(source_type, source_uri)'
  );
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_audiobooks_artwork ON audiobooks(artwork_manual, artwork_checked_at)'
  );
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_audiobook_files_book ON audiobook_files(audiobook_id)'
  );
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_audiobook_files_uri ON audiobook_files(file_uri)'
  );
  await db.execAsync(
    'CREATE INDEX IF NOT EXISTS idx_audiobook_files_song ON audiobook_files(song_id)'
  );

  // Fusión idempotente de álbumes que en realidad son el mismo disco. No
  // depende de la versión: sin duplicados no escribe nada y repara bases ya
  // abiertas por versiones anteriores.
  await mergeDuplicateAlbums(db);

  await db.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}`);
}
