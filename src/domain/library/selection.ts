import type { Album, Song } from '@/types/song';

/**
 * Selecciones puras sobre la biblioteca ya cargada en memoria.
 *
 * LÓGICA: las pantallas y el store necesitan resolver ids, álbumes y
 * artistas sin volver a consultar SQLite. Tener estas funciones puras aquí
 * (en lugar de leer el store dentro de un `useMemo`) permite declarar
 * dependencias reales en React y evita arrays nuevos en los selectores de
 * Zustand.
 */

/** Resuelve ids en el orden pedido, descartando los que ya no existen. */
export function resolveSongsByIds(songs: readonly Song[], ids: readonly number[]): Song[] {
  const byId = new Map(songs.map((song) => [song.id, song]));
  return ids
    .map((id) => byId.get(id))
    .filter((song): song is Song => song !== undefined);
}

/**
 * Canciones de un álbum.
 *
 * LÓGICA: se filtra por el id real del álbum (`songs.album_id`), no por
 * título + artista. Un disco con colaboraciones tiene artistas distintos en
 * cada pista y antes desaparecía de su propio álbum al compararse por el
 * artista de la tarjeta. El id es la identidad que asigna SQLite.
 */
export function songsOfAlbum(songs: readonly Song[], album: Pick<Album, 'id'>): Song[] {
  return songs.filter((song) => song.albumId === album.id && !song.isAudiobook);
}

/** Canciones de un artista, en el orden en que ya vienen del store. */
export function songsOfArtist(songs: readonly Song[], artist: string): Song[] {
  return songs.filter((song) => song.artist === artist && !song.isAudiobook);
}
