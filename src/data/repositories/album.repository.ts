import { getDatabase } from '@/data/db/database';
import { isUsableArtworkUri } from '@/services/artwork.service';
import type { Album } from '@/types/song';
import { mapLimit } from '@/utils/async';

type AlbumRow = {
  id: number;
  title: string;
  artist: string;
  artwork_uri: string | null;
  /** Primera portada no vacía de una pista disponible del álbum. */
  fallback_artwork_uri: string | null;
  song_count: number;
  total_duration: number;
  created_at: number;
};

/**
 * La portada de respaldo sale de las pistas, que son la fuente real del arte.
 *
 * LÓGICA: `albums.artwork_uri` puede quedar con una URI no nula pero rota
 * (archivo borrado, ruta antigua del caché) mientras sus pistas conservan una
 * portada válida. Se prefiere la pista verificada más recientemente para
 * maximizar la probabilidad de que el archivo siga existiendo.
 */
const SELECT_ALBUMS = `
  SELECT al.id,
         al.title,
         ar.name AS artist,
         al.artwork_uri,
         (SELECT s2.artwork_uri
            FROM songs s2
           WHERE s2.album_id = al.id
             AND s2.is_available = 1
             AND s2.is_audiobook = 0
             AND s2.artwork_uri IS NOT NULL
             AND s2.artwork_uri <> ''
           ORDER BY (s2.artwork_checked_at IS NULL), s2.artwork_checked_at DESC, s2.id
           LIMIT 1) AS fallback_artwork_uri,
         COUNT(s.id) AS song_count,
         COALESCE(SUM(s.duration), 0) AS total_duration,
         al.created_at
  FROM albums al
  JOIN artists ar ON ar.id = al.artist_id
  LEFT JOIN songs s ON s.album_id = al.id AND s.is_available = 1 AND s.is_audiobook = 0
`;

/** Lecturas de archivo simultáneas al validar portadas de una lista. */
const ARTWORK_VALIDATION_CONCURRENCY = 4;

/**
 * Portada que debe pintarse para el álbum.
 *
 * LÓGICA: se conserva la portada propia si se puede pintar; si está vacía o su
 * archivo ya no sirve, se usa la de una pista del mismo álbum. Así el álbum
 * nunca queda gris cuando alguna de sus canciones sí tiene carátula. Si el
 * álbum y la pista comparten archivo no se valida dos veces.
 */
async function displayArtwork(row: AlbumRow): Promise<string | null> {
  const own = row.artwork_uri && row.artwork_uri !== '' ? row.artwork_uri : null;
  const fallback = row.fallback_artwork_uri ?? null;
  if (!own) {
    return fallback;
  }
  if (own === fallback) {
    return own;
  }
  try {
    return (await isUsableArtworkUri(own)) ? own : fallback;
  } catch {
    // Si la validación falla, la portada de la pista es la opción segura.
    return fallback;
  }
}

async function mapAlbum(row: AlbumRow): Promise<Album> {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    artwork: await displayArtwork(row),
    songCount: row.song_count,
    totalDuration: row.total_duration,
    createdAt: row.created_at,
  };
}

export const albumRepository = {
  async getAll(): Promise<Album[]> {
    const db = await getDatabase();
    const rows = await db.getAllAsync<AlbumRow>(`
      ${SELECT_ALBUMS}
      GROUP BY al.id
      HAVING song_count > 0
      ORDER BY al.title COLLATE NOCASE ASC
    `);
    return mapLimit(rows, ARTWORK_VALIDATION_CONCURRENCY, mapAlbum);
  },

  async getById(id: number): Promise<Album | null> {
    const db = await getDatabase();
    const row = await db.getFirstAsync<AlbumRow>(
      `${SELECT_ALBUMS}
       WHERE al.id = ?
       GROUP BY al.id
       HAVING song_count > 0`,
      id
    );
    return row ? mapAlbum(row) : null;
  },
};
