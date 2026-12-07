import type { SQLiteDatabase } from 'expo-sqlite';

import { mergeDuplicateAlbums } from '@/data/db/migrations';

/**
 * Pruebas de la fusión conservadora de álbumes duplicados.
 *
 * LÓGICA: un SQLite en memoria simula `albums` y `songs`. La fusión solo debe
 * unir discos del mismo título con evidencia fuerte (carpeta compartida,
 * carátula idéntica o pistas que no se repiten), sin borrar canciones ni
 * tocar sus datos. "Part 2" y carpetas distintas deben quedar separados.
 */

type AlbumRow = {
  id: number;
  title: string;
  artist_id: number;
  artwork_uri: string | null;
  created_at: number;
};

type SongRow = {
  album_id: number;
  folder_name: string | null;
  track_number: number | null;
};

type Write = { sql: string; params: unknown[] };

function album(
  id: number,
  title: string,
  overrides: Partial<AlbumRow> = {}
): AlbumRow {
  return {
    id,
    title,
    artist_id: id,
    artwork_uri: null,
    created_at: id,
    ...overrides,
  };
}

function song(
  albumId: number,
  overrides: Partial<SongRow> = {}
): SongRow {
  return {
    album_id: albumId,
    folder_name: 'Music/disco',
    track_number: 1,
    ...overrides,
  };
}

function createDb(albums: AlbumRow[], songs: SongRow[]) {
  const state = {
    albums: albums.map((row) => ({ ...row })),
    songs: songs.map((row) => ({ ...row })),
    writes: [] as Write[],
  };

  const db = {
    async getAllAsync<T>(sql: string, ...params: unknown[]): Promise<T[]> {
      if (sql.includes('FROM albums')) {
        return state.albums.map((row) => ({ ...row })) as T[];
      }
      if (sql.includes('FROM songs')) {
        const ids = new Set(params.map(Number));
        return state.songs
          .filter((row) => ids.has(row.album_id))
          .map((row) => ({ ...row })) as T[];
      }
      return [] as T[];
    },
    async withTransactionAsync<T>(fn: () => Promise<T>): Promise<T> {
      return fn();
    },
    async runAsync(sql: string, ...params: unknown[]) {
      state.writes.push({ sql, params });
      if (sql.startsWith('UPDATE songs SET album_id')) {
        const canonical = Number(params[0]);
        const moved = new Set(params.slice(1).map(Number));
        for (const row of state.songs) {
          if (moved.has(row.album_id)) {
            row.album_id = canonical;
          }
        }
      } else if (sql.startsWith('UPDATE albums SET artwork_uri')) {
        const [artwork, id] = params;
        const target = state.albums.find((row) => row.id === Number(id));
        if (target) {
          target.artwork_uri = artwork as string;
        }
      } else if (sql.startsWith('DELETE FROM albums')) {
        const removed = new Set(params.map(Number));
        state.albums = state.albums.filter((row) => !removed.has(row.id));
      }
      return { lastInsertRowId: 0, changes: 1 };
    },
  };

  return { db: db as unknown as SQLiteDatabase, state };
}

describe('mergeDuplicateAlbums', () => {
  it('funde el mismo título en la misma carpeta aunque cambie el artista', async () => {
    const { db, state } = createDb(
      [
        album(1, 'x'),
        album(2, 'x', { artwork_uri: 'file:///art/x.jpg' }),
        album(3, 'x'),
      ],
      [
        song(1, { track_number: 1 }),
        song(2, { track_number: 2 }),
        song(3, { track_number: 3 }),
      ]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(1);
    // La portada válida manda al elegir el álbum que se conserva.
    expect(state.albums[0]).toMatchObject({ id: 2, artwork_uri: 'file:///art/x.jpg' });
    expect(state.songs.map((row) => row.album_id)).toEqual([2, 2, 2]);
  });

  it('conserva la portada del álbum que se queda', async () => {
    const { db, state } = createDb(
      [album(1, 'x', { artwork_uri: 'file:///art/uno.jpg' }), album(2, 'x')],
      [song(1), song(2)]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(1);
    expect(state.albums[0].artwork_uri).toBe('file:///art/uno.jpg');
  });

  it('no toca álbumes del mismo título en carpetas distintas', async () => {
    const { db, state } = createDb(
      [album(1, 'x'), album(2, 'x')],
      [
        song(1, { folder_name: 'Music/uno', track_number: 1 }),
        song(2, { folder_name: 'Music/dos', track_number: 1 }),
      ]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(2);
    expect(state.writes).toEqual([]);
  });

  it('no confunde "x" con "x Part 2"', async () => {
    const { db, state } = createDb(
      [album(1, 'x'), album(2, 'x Part 2')],
      [song(1), song(2)]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(2);
    expect(state.writes).toEqual([]);
  });

  it('reconoce el mismo título con mayúsculas o acentos distintos', async () => {
    const { db, state } = createDb(
      [album(1, 'Álbum'), album(2, 'album')],
      [song(1), song(2)]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(1);
    expect(state.songs.map((row) => row.album_id)).toEqual([1, 1]);
  });

  it('sin carpeta (MediaStore) usa pistas que no se repiten', async () => {
    const { db, state } = createDb(
      [album(1, 'x'), album(2, 'x')],
      [
        song(1, { folder_name: null, track_number: 1 }),
        song(2, { folder_name: null, track_number: 2 }),
      ]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(1);
    expect(state.songs.map((row) => row.album_id)).toEqual([1, 1]);
  });

  it('sin carpeta funde por título aunque las pistas se repitan', async () => {
    const { db, state } = createDb(
      [album(1, 'x'), album(2, 'x')],
      [
        song(1, { folder_name: null, track_number: 1 }),
        song(2, { folder_name: null, track_number: 1 }),
      ]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(1);
    expect(state.songs.map((row) => row.album_id)).toEqual([1, 1]);
  });

  it('funde por carátula idéntica aunque no haya carpeta ni pistas', async () => {
    const { db, state } = createDb(
      [
        album(1, 'x', { artwork_uri: 'file:///art/x.jpg' }),
        album(2, 'x', { artwork_uri: 'file:///art/x.jpg' }),
      ],
      [
        song(1, { folder_name: null, track_number: null }),
        song(2, { folder_name: null, track_number: null }),
      ]
    );

    await mergeDuplicateAlbums(db);

    expect(state.albums).toHaveLength(1);
    expect(state.songs.map((row) => row.album_id)).toEqual([1, 1]);
  });

  it('es idempotente: sin duplicados no escribe nada', async () => {
    const { db, state } = createDb(
      [album(1, 'x'), album(2, 'y')],
      [song(1), song(2)]
    );

    await mergeDuplicateAlbums(db);

    expect(state.writes).toEqual([]);
  });
});
