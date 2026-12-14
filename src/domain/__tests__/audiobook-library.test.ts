import {
  buildAudiobooks,
  getAudiobookPlayback,
} from '@/domain/library/audiobook-library';
import { makeSong } from '@/testing/fixtures';
import type { AudiobookProgress } from '@/types/audiobook';

/**
 * Pruebas de la vista de libros.
 *
 * LÓGICA: el repositorio entrega metadatos e ids; aquí se hidratan con las
 * canciones ya cargadas, se ordenan los capítulos y se calcula el progreso.
 */
const chapters = [
  makeSong({ id: 1, audiobookId: 10, isAudiobook: true, track: 2, duration: 300 }),
  makeSong({ id: 2, audiobookId: 10, isAudiobook: true, track: 1, duration: 200 }),
  makeSong({ id: 3, audiobookId: 10, isAudiobook: true, track: 3, isAvailable: false }),
  makeSong({ id: 4, audiobookId: 11, isAudiobook: true, track: 1, duration: 100 }),
];

const record = {
  id: 10,
  title: 'Libro',
  author: 'Autora',
  narrator: null,
  series: null,
  artwork: null,
  chapterIds: [1, 2, 3],
};

describe('buildAudiobooks', () => {
  it('hidrata capítulos disponibles, los ordena y suma la duración', () => {
    const books = buildAudiobooks([record], chapters);

    expect(books).toHaveLength(1);
    expect(books[0].chapters.map((chapter) => chapter.id)).toEqual([2, 1]);
    expect(books[0].totalDuration).toBe(500);
  });

  it('usa la portada de un capítulo cuando el libro no tiene una propia', () => {
    const withArt = [
      makeSong({ id: 5, audiobookId: 10, isAudiobook: true, artwork: 'file:///cover.jpg' }),
    ];

    const [book] = buildAudiobooks([{ ...record, chapterIds: [5] }], withArt);

    expect(book.artwork).toBe('file:///cover.jpg');
  });

  it('asocia el progreso guardado y descarta libros sin capítulos visibles', () => {
    const books = buildAudiobooks([record, { ...record, id: 12, chapterIds: [99] }], chapters, [
      {
        audiobookId: 10,
        songId: 2,
        positionSeconds: 42,
        durationSeconds: 200,
        completed: false,
        updatedAt: 5,
      },
    ]);

    expect(books).toHaveLength(1);
    expect(books[0].progress?.positionSeconds).toBe(42);
  });
});

describe('getAudiobookPlayback', () => {
  const loadBook = (progress?: AudiobookProgress) => {
    const [book] = buildAudiobooks(
      [record],
      chapters,
      progress ? [progress] : []
    );
    return book;
  };

  it('mide el progreso del libro completo sumando los capítulos anteriores', () => {
    // Capítulos ordenados: id 2 (200 s) y id 1 (300 s). Al ir por 150 s del
    // segundo capítulo, el libro lleva 350 de 500 s.
    const book = loadBook({
      audiobookId: 10,
      songId: 1,
      positionSeconds: 150,
      durationSeconds: 300,
      completed: false,
      updatedAt: 1,
    });

    expect(getAudiobookPlayback(book)).toMatchObject({
      playedSeconds: 350,
      fraction: 0.7,
      percent: 70,
      status: 'in-progress',
      resumeChapter: expect.objectContaining({ id: 1 }),
    });
  });

  it('reserva el 100 % para los libros marcados como terminados', () => {
    const book = loadBook({
      audiobookId: 10,
      songId: 1,
      positionSeconds: 300,
      durationSeconds: 300,
      completed: true,
      updatedAt: 2,
    });

    expect(getAudiobookPlayback(book)).toMatchObject({
      fraction: 1,
      percent: 100,
      status: 'completed',
    });
  });

  it('mantiene el 99 % mientras el libro sigue en curso', () => {
    const book = loadBook({
      audiobookId: 10,
      songId: 1,
      positionSeconds: 299,
      durationSeconds: 300,
      completed: false,
      updatedAt: 3,
    });

    expect(getAudiobookPlayback(book).percent).toBe(99);
  });

  it('devuelve el estado inicial cuando no hay progreso guardado', () => {
    const book = loadBook();

    expect(getAudiobookPlayback(book)).toMatchObject({
      playedSeconds: 0,
      fraction: 0,
      percent: 0,
      status: 'not-started',
      resumeChapter: null,
    });
  });
});
