import { buildAudiobooks } from '@/domain/library/audiobook-library';
import { makeSong } from '@/testing/fixtures';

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
