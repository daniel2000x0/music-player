import {
  AUDIOBOOK_AVG_DURATION,
  AUDIOBOOK_SINGLE_DURATION,
  audiobookBookKey,
  collectAudiobooks,
  detectAudiobookSongIds,
  planAudiobookBooks,
  UNTITLED_AUDIOBOOK,
} from '@/domain/library/audiobooks';
import { UNKNOWN_ALBUM, UNKNOWN_ARTIST, UNKNOWN_AUTHOR } from '@/domain/metadata';

import { makeSong } from '@/testing/fixtures';

describe('detectAudiobookSongIds (heurística de escaneo)', () => {
  it('marca una serie de capítulos largos por duración media', () => {
    const songs = [
      makeSong({ id: 1, album: 'El Hobbit', artist: 'Tolkien', duration: AUDIOBOOK_AVG_DURATION }),
      makeSong({ id: 2, album: 'El Hobbit', artist: 'Tolkien', duration: AUDIOBOOK_AVG_DURATION }),
      makeSong({ id: 3, album: 'Éxitos', artist: 'Banda', duration: 200 }),
    ];
    expect(detectAudiobookSongIds(songs)).toEqual(new Set([1, 2]));
  });

  it('marca una pista única larga', () => {
    const songs = [
      makeSong({ id: 9, album: 'Charla', artist: 'Ponente', duration: AUDIOBOOK_SINGLE_DURATION }),
    ];
    expect(detectAudiobookSongIds(songs)).toEqual(new Set([9]));
  });

  it('agrupa por carpeta cuando el álbum es desconocido (URIs content://)', () => {
    const songs = [
      makeSong({
        id: 11,
        album: UNKNOWN_ALBUM,
        artist: 'Autora',
        folder: 'La Odisea',
        duration: AUDIOBOOK_AVG_DURATION,
      }),
      makeSong({
        id: 12,
        album: UNKNOWN_ALBUM,
        artist: 'Autora',
        folder: 'La Odisea',
        duration: AUDIOBOOK_AVG_DURATION,
      }),
      makeSong({
        id: 13,
        album: UNKNOWN_ALBUM,
        artist: 'Autora',
        folder: 'Otra Carpeta',
        duration: 120,
      }),
    ];

    expect(detectAudiobookSongIds(songs)).toEqual(new Set([11, 12]));
  });

  it('marca por palabra clave aunque la duración sea corta', () => {
    const songs = [
      makeSong({ id: 1, album: 'Mi Audiolibro', artist: 'Autor', duration: 300 }),
      makeSong({ id: 2, album: 'Mi Audiolibro', artist: 'Autor', duration: 300 }),
    ];
    expect(detectAudiobookSongIds(songs)).toEqual(new Set([1, 2]));
  });

  it('excluye álbumes de música normal', () => {
    const songs = [
      makeSong({ id: 1, album: 'Éxitos', artist: 'Banda', duration: 200 }),
      makeSong({ id: 2, album: 'Éxitos', artist: 'Banda', duration: 210 }),
      makeSong({ id: 3, album: 'Éxitos', artist: 'Banda', duration: 180 }),
    ];
    expect(detectAudiobookSongIds(songs)).toEqual(new Set());
  });

  it('agrupa por álbum y autor a la vez', () => {
    const songs = [
      makeSong({ id: 1, album: 'Historias', artist: 'Autor A', duration: AUDIOBOOK_AVG_DURATION }),
      makeSong({ id: 2, album: 'Historias', artist: 'Autor B', duration: AUDIOBOOK_AVG_DURATION }),
    ];
    // Cada autor tiene una sola pista larga de 10 min: no alcanza el umbral
    // de pista suelta (20 min), así que ninguna califica.
    expect(detectAudiobookSongIds(songs)).toEqual(new Set());
  });

  it('marca un archivo .m4b aunque sea corto', () => {
    const songs = [
      makeSong({ id: 5, album: 'Desconocido', artist: 'Autor', uri: 'file:///libros/libro.m4b', duration: 300 }),
    ];
    expect(detectAudiobookSongIds(songs)).toEqual(new Set([5]));
  });

  it('marca una serie de capítulos cortos reconocibles', () => {
    // 6 capítulos de 6 min: ni la media ni la duración total por sí solas
    // llegan a los umbrales de audiolibro, pero el patrón de capítulos sí.
    const songs = Array.from({ length: 6 }, (_, index) =>
      makeSong({
        id: index + 1,
        album: 'Serie',
        artist: 'Autor',
        title: `Capítulo ${index + 1}`,
        duration: 6 * 60,
      })
    );
    expect(detectAudiobookSongIds(songs)).toEqual(new Set([1, 2, 3, 4, 5, 6]));
  });

  it('detecta por palabra clave en el título o la carpeta', () => {
    const songs = [
      makeSong({ id: 1, album: 'Serie', artist: 'Autor', title: 'Audiolibro corto', duration: 60 }),
      makeSong({ id: 2, album: UNKNOWN_ALBUM, artist: 'Autor', folder: 'audiolibro', duration: 60 }),
    ];
    expect(detectAudiobookSongIds(songs)).toEqual(new Set([1, 2]));
  });

  it('agrupa por carpeta antes que por álbum aunque el tag de álbum coincida', () => {
    // Con la regla anterior (álbum primero) estas dos pistas de 10 min se
    // agrupaban y calificaban como serie. Ahora son dos libros de una pista:
    // ninguna alcanza el umbral de pista suelta.
    const songs = [
      makeSong({ id: 1, album: 'Historias', artist: 'Autor', folder: 'Libro A', duration: 600 }),
      makeSong({ id: 2, album: 'Historias', artist: 'Autor', folder: 'Libro B', duration: 600 }),
    ];
    expect(audiobookBookKey('Historias', 'Autor', 'Libro A')).not.toBe(
      audiobookBookKey('Historias', 'Autor', 'Libro B')
    );
    expect(detectAudiobookSongIds(songs)).toEqual(new Set());
  });

  it('respeta el umbral configurable de pista suelta', () => {
    const songs = [makeSong({ id: 7, album: 'Charla', artist: 'Ponente', duration: 8 * 60 })];

    expect(detectAudiobookSongIds(songs)).toEqual(new Set());
    expect(detectAudiobookSongIds(songs, { thresholdMinutes: 5 })).toEqual(new Set([7]));
  });
});

describe('collectAudiobooks (agrupación por marca)', () => {
  const albums = [
    {
      id: 7,
      title: 'El Hobbit',
      artist: 'Tolkien',
      songCount: 2,
      totalDuration: 1200,
      artwork: null,
      createdAt: 1,
    },
  ];

  it('agrupa solo las canciones marcadas como audiolibro', () => {
    const songs = [
      makeSong({ id: 1, album: 'El Hobbit', artist: 'Tolkien', isAudiobook: true, title: 'Capítulo 1' }),
      makeSong({ id: 2, album: 'El Hobbit', artist: 'Tolkien', isAudiobook: true, title: 'Capítulo 2' }),
      makeSong({ id: 3, album: 'El Hobbit', artist: 'Tolkien', isAudiobook: false, title: 'Capítulo 3' }),
      makeSong({ id: 4, album: 'Éxitos', artist: 'Banda', isAudiobook: false }),
    ];
    const books = collectAudiobooks(songs, albums);
    expect(books).toHaveLength(1);
    expect(books[0].albumId).toBe(7);
    expect(books[0].chapters.map((song) => song.id)).toEqual([1, 2]);
  });

  it('excluye canciones marcadas pero no disponibles', () => {
    const songs = [
      makeSong({ id: 1, album: 'Serie', artist: 'Autor', isAudiobook: true, isAvailable: false }),
      makeSong({ id: 2, album: 'Serie', artist: 'Autor', isAudiobook: true }),
    ];
    const books = collectAudiobooks(songs, []);
    expect(books).toHaveLength(1);
    expect(books[0].chapters.map((song) => song.id)).toEqual([2]);
  });

  it('ordena los capítulos numéricamente por título', () => {
    const songs = [
      makeSong({ id: 2, album: 'Serie', artist: 'Autor', isAudiobook: true, title: 'Capítulo 10' }),
      makeSong({ id: 1, album: 'Serie', artist: 'Autor', isAudiobook: true, title: 'Capítulo 2' }),
    ];
    const books = collectAudiobooks(songs, []);
    expect(books[0].chapters.map((song) => song.title)).toEqual([
      'Capítulo 2',
      'Capítulo 10',
    ]);
  });

  it('calcula la duración total del grupo', () => {
    const songs = [
      makeSong({ id: 1, album: 'Serie', artist: 'Autor', isAudiobook: true, duration: 600 }),
      makeSong({ id: 2, album: 'Serie', artist: 'Autor', isAudiobook: true, duration: 900 }),
    ];
    expect(collectAudiobooks(songs, [])[0].totalDuration).toBe(1500);
  });

  it('devuelve albumId null si el álbum no está en la lista', () => {
    const songs = [makeSong({ id: 1, album: 'Desconocido', artist: 'Autor', isAudiobook: true })];
    expect(collectAudiobooks(songs, [])[0].albumId).toBeNull();
  });

  it('ordena los capítulos por número de pista cuando existe', () => {
    const songs = [
      makeSong({ id: 3, album: 'Serie', artist: 'Autor', isAudiobook: true, title: 'Final', track: 3 }),
      makeSong({ id: 1, album: 'Serie', artist: 'Autor', isAudiobook: true, title: 'Inicio', track: 1 }),
      makeSong({ id: 2, album: 'Serie', artist: 'Autor', isAudiobook: true, title: 'Medio', track: 2 }),
    ];
    expect(collectAudiobooks(songs, [])[0].chapters.map((song) => song.id)).toEqual([1, 2, 3]);
  });

  it('deja al final los capítulos sin número de pista', () => {
    const songs = [
      makeSong({ id: 9, album: 'Serie', artist: 'Autor', isAudiobook: true, title: 'Sin pista', track: null }),
      makeSong({ id: 2, album: 'Serie', artist: 'Autor', isAudiobook: true, title: 'Pista 2', track: 2 }),
    ];
    expect(collectAudiobooks(songs, [])[0].chapters.map((song) => song.id)).toEqual([2, 9]);
  });

  it('usa la carpeta como libro cuando no hay álbum', () => {
    const songs = [
      makeSong({ id: 1, album: UNKNOWN_ALBUM, artist: 'Autor', folder: 'El Quijote', isAudiobook: true }),
      makeSong({ id: 2, album: UNKNOWN_ALBUM, artist: 'Autor', folder: 'El Quijote', isAudiobook: true }),
      makeSong({ id: 3, album: UNKNOWN_ALBUM, artist: 'Autor', folder: 'Otro Libro', isAudiobook: true }),
    ];
    const books = collectAudiobooks(songs, []);
    expect(books).toHaveLength(2);
    expect(books.map((book) => book.title)).toEqual(['El Quijote', 'Otro Libro']);
    expect(books[0].chapters.map((song) => song.id)).toEqual([1, 2]);
  });

  it('muestra "Autor desconocido" cuando no hay etiqueta de autor', () => {
    const songs = [
      makeSong({ id: 1, album: 'Serie', artist: UNKNOWN_ARTIST, isAudiobook: true }),
    ];
    expect(collectAudiobooks(songs, [])[0].author).toBe(UNKNOWN_AUTHOR);
  });

  it('usa la etiqueta genérica si no hay álbum ni carpeta útil', () => {
    const songs = [
      makeSong({ id: 1, album: UNKNOWN_ALBUM, artist: 'Autor', folder: 'Download', isAudiobook: true }),
    ];
    expect(collectAudiobooks(songs, [])[0].title).toBe(UNTITLED_AUDIOBOOK);
  });
});

describe('planAudiobookBooks (vista previa de selección)', () => {
  it('separa cada libro de una saga aunque compartan carpeta y álbum', () => {
    const songs = Array.from({ length: 7 }, (_, index) =>
      makeSong({
        id: index + 1,
        album: 'La Saga',
        artist: 'Autora',
        folder: 'La Saga',
        title: `Libro ${index + 1}`,
        uri: `file:///libros/la-saga-${index + 1}.m4b`,
        duration: 2 * 60 * 60,
      })
    );

    const drafts = planAudiobookBooks(songs);

    expect(drafts).toHaveLength(7);
    expect(drafts.every((draft) => draft.chapters.length === 1)).toBe(true);
    expect(drafts.map((draft) => draft.title)).toEqual([
      'Libro 1',
      'Libro 2',
      'Libro 3',
      'Libro 4',
      'Libro 5',
      'Libro 6',
      'Libro 7',
    ]);
  });

  it('agrupa los capítulos de un mismo libro y los ordena por pista', () => {
    const songs = [
      makeSong({
        id: 1,
        album: 'El Hobbit',
        artist: 'Tolkien',
        folder: 'El Hobbit',
        title: 'Capítulo 2',
        track: 2,
        duration: 600,
      }),
      makeSong({
        id: 2,
        album: 'El Hobbit',
        artist: 'Tolkien',
        folder: 'El Hobbit',
        title: 'Capítulo 1',
        track: 1,
        duration: 600,
      }),
    ];

    const drafts = planAudiobookBooks(songs);

    expect(drafts).toHaveLength(1);
    expect(drafts[0].title).toBe('El Hobbit');
    expect(drafts[0].chapters.map((song) => song.id)).toEqual([2, 1]);
  });

  it('trata un .m4b corto como un libro individual', () => {
    const songs = [
      makeSong({
        id: 1,
        album: 'Antología',
        artist: 'Autor',
        folder: 'Antología',
        title: 'Relato corto',
        uri: 'file:///libros/relato-corto.m4b',
        duration: 5 * 60,
      }),
    ];

    const drafts = planAudiobookBooks(songs);

    expect(drafts).toHaveLength(1);
    expect(drafts[0].title).toBe('Relato corto');
  });

  it('separa libros del mismo álbum con autores distintos', () => {
    const songs = [
      makeSong({ id: 1, album: 'Historias', artist: 'Autor A', folder: null }),
      makeSong({ id: 2, album: 'Historias', artist: 'Autor B', folder: null }),
    ];

    expect(planAudiobookBooks(songs)).toHaveLength(2);
  });
});
