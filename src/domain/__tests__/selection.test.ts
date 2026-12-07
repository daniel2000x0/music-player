import {
  resolveSongsByIds,
  songsOfAlbum,
  songsOfArtist,
} from '@/domain/library/selection';

import { makeSong } from '@/testing/fixtures';

const songs = [
  makeSong({ id: 1, title: 'Uno', artist: 'Ana', album: 'A', albumId: 10 }),
  makeSong({ id: 2, title: 'Dos', artist: 'Beto', album: 'B', albumId: 20 }),
  makeSong({ id: 3, title: 'Tres', artist: 'Ana', album: 'B', albumId: 20 }),
  makeSong({ id: 4, title: 'Cuatro', artist: 'Ana', album: 'A', albumId: 10 }),
];

describe('resolveSongsByIds', () => {
  it('respeta el orden pedido', () => {
    expect(resolveSongsByIds(songs, [3, 1, 2]).map((song) => song.id)).toEqual([3, 1, 2]);
  });

  it('descarta ids inexistentes y no muta la lista original', () => {
    expect(resolveSongsByIds(songs, [9, 2]).map((song) => song.id)).toEqual([2]);
    expect(songs).toHaveLength(4);
  });

  it('devuelve una lista vacía sin ids', () => {
    expect(resolveSongsByIds(songs, [])).toEqual([]);
  });
});

describe('songsOfAlbum', () => {
  it('filtra por el id real del álbum, no por título + artista', () => {
    const result = songsOfAlbum(songs, { id: 10 });
    expect(result.map((song) => song.id)).toEqual([1, 4]);
  });

  it('incluye pistas de artistas distintos aunque compartan álbum', () => {
    const result = songsOfAlbum(songs, { id: 20 });
    expect(result.map((song) => song.id)).toEqual([2, 3]);
  });

  it('devuelve una lista vacía si no hay coincidencias', () => {
    expect(songsOfAlbum(songs, { id: 99 })).toEqual([]);
  });

  it('excluye capítulos de audiolibros del detalle de álbum', () => {
    const withBook = [
      ...songs,
      makeSong({ id: 9, album: 'A', albumId: 10, isAudiobook: true }),
    ];
    expect(songsOfAlbum(withBook, { id: 10 }).map((song) => song.id)).toEqual([1, 4]);
  });
});

describe('songsOfArtist', () => {
  it('devuelve las canciones del artista en el orden original', () => {
    expect(songsOfArtist(songs, 'Ana').map((song) => song.id)).toEqual([1, 3, 4]);
  });

  it('devuelve una lista vacía si el artista no existe', () => {
    expect(songsOfArtist(songs, 'Nadie')).toEqual([]);
  });

  it('excluye capítulos de audiolibros del detalle de artista', () => {
    const withBook = [
      ...songs,
      makeSong({ id: 9, artist: 'Ana', isAudiobook: true }),
    ];
    expect(songsOfArtist(withBook, 'Ana').map((song) => song.id)).toEqual([1, 3, 4]);
  });
});
