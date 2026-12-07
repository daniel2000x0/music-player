import { audiobookRepository } from '@/data/repositories/audiobook.repository';
import { createFakeDatabase, type Row } from '@/testing/mocks/database';

/**
 * Pruebas del repositorio de audiolibros con un SQLite falso.
 *
 * LÓGICA: los libros son entidades propias y los capítulos siguen siendo
 * `songs`. Se verifica el mapeo, la edición de metadatos, la exclusividad con
 * Canciones y el guardado de progreso sin abrir una base nativa.
 */
const mockFake = createFakeDatabase();

jest.mock('@/data/db/database', () => ({
  getDatabase: jest.fn(async () => mockFake.db),
}));

function bookRow(overrides: Partial<Row> = {}): Row {
  return {
    id: 1,
    book_key: 'carpeta/libro-a',
    title: 'Libro A',
    author: 'Autora',
    narrator: null,
    series: null,
    artwork_uri: null,
    created_at: 100,
    updated_at: 100,
    ...overrides,
  };
}

function groupingRow(overrides: Partial<Row> = {}): Row {
  return {
    id: 1,
    album: 'Álbum',
    artist: 'Autora',
    title: 'Capítulo 1',
    folder: 'Libro A',
    track: 1,
    duration: 600,
    artwork: null,
    ...overrides,
  };
}

beforeEach(() => {
  mockFake.clear();
});

describe('audiobookRepository.getAll', () => {
  it('mapea libros y agrupa sus capítulos en orden de consulta', async () => {
    mockFake.setAll((sql) => {
      if (sql.includes('FROM audiobooks')) {
        return [bookRow(), bookRow({ id: 2, book_key: 'b', title: 'Libro B' })];
      }
      if (sql.includes('SELECT id, audiobook_id FROM songs')) {
        return [
          { id: 11, audiobook_id: 1 },
          { id: 12, audiobook_id: 2 },
          { id: 13, audiobook_id: 1 },
        ];
      }
      return [];
    });

    const books = await audiobookRepository.getAll();

    expect(books).toEqual([
      expect.objectContaining({ id: 1, key: 'carpeta/libro-a', chapterIds: [11, 13] }),
      expect.objectContaining({ id: 2, key: 'b', chapterIds: [12] }),
    ]);
    // La consulta de capítulos trae los tres ids: el mapeo los reparte por libro.
    expect(mockFake.db.getAllAsync).toHaveBeenCalledWith(
      expect.stringContaining('ORDER BY track_number IS NULL, track_number')
    );
  });

  it('devuelve lista vacía sin consultar capítulos', async () => {
    mockFake.setAll(() => []);

    await expect(audiobookRepository.getAll()).resolves.toEqual([]);
    expect(mockFake.db.getAllAsync).toHaveBeenCalledTimes(1);
  });
});

describe('audiobookRepository.updateMetadata', () => {
  it('actualiza solo los campos presentes y la fecha', async () => {
    await audiobookRepository.updateMetadata(7, {
      title: 'Nuevo título',
      narrator: null,
      series: 'Serie',
    });

    const update = mockFake.last();
    expect(update?.sql).toContain('UPDATE audiobooks SET title = ?, narrator = ?, series = ?');
    expect(update?.sql).toContain('updated_at = ?');
    expect(update?.params).toEqual([
      'Nuevo título',
      null,
      'Serie',
      expect.any(Number),
      7,
    ]);
  });

  it('no escribe nada si el parche está vacío', async () => {
    await audiobookRepository.updateMetadata(7, {});

    expect(mockFake.runs).toHaveLength(0);
  });
});

describe('audiobookRepository.setSongsAudiobook', () => {
  it('desmarca en una transacción y limpia libros vacíos', async () => {
    await audiobookRepository.setSongsAudiobook([3, 4], false);

    expect(mockFake.transactions).toHaveLength(1);
    expect(mockFake.callsMatching('SET is_audiobook = 0, audiobook_manual = 1, audiobook_id = NULL')).toHaveLength(1);
    expect(mockFake.callsMatching('DELETE FROM audiobooks')).toHaveLength(1);
  });

  it('agrupa los capítulos del mismo libro y separa libros distintos', async () => {
    mockFake.setAll((sql) => {
      if (sql.includes('JOIN albums')) {
        return [
          groupingRow({ id: 1, track: 1 }),
          groupingRow({ id: 2, title: 'Capítulo 2', track: 2 }),
          groupingRow({ id: 3, album: 'Álbum B', title: 'Otro' }),
        ];
      }
      return [];
    });

    const bookIds = await audiobookRepository.setSongsAudiobook([1, 2, 3], true);

    expect(bookIds).toHaveLength(2);
    expect(
      mockFake.callsMatching('SET audiobook_id = ?, is_audiobook = 1')
    ).toHaveLength(2);
    const assignment = mockFake.callsMatching('SET audiobook_id = ?, is_audiobook = 1')[0];
    // Los capítulos 1 y 2 comparten álbum (el libro): van en la misma sentencia.
    expect(assignment.params.slice(1)).toEqual([1, 2]);
  });

  it('sin ids no hace nada', async () => {
    await expect(audiobookRepository.setSongsAudiobook([], true)).resolves.toEqual([]);
    expect(mockFake.runs).toHaveLength(0);
  });
});

describe('audiobookRepository.reclassify', () => {
  it('no hace nada si la detección automática está desactivada', async () => {
    await audiobookRepository.reclassify({ autoDetect: false });

    expect(mockFake.runs).toHaveLength(0);
    expect(mockFake.db.getAllAsync).not.toHaveBeenCalled();
  });

  it('respeta decisiones manuales y reconstruye los libros detectados', async () => {
    mockFake.setFirst((sql) => {
      if (sql.includes('FROM audiobooks WHERE book_key')) {
        return { id: 5 };
      }
      return null;
    });
    mockFake.setAll((sql) => {
      if (sql.includes('WHERE s.is_available = 1')) {
        return [
          {
            id: 1,
            album: 'Serie',
            artist: 'Autora',
            title: 'Audiolibro',
            uri: 'file:///a.mp3',
            folder: null,
            duration: 60,
          },
        ];
      }
      if (sql.includes('WHERE s.is_audiobook = 1')) {
        return [groupingRow({ id: 1, folder: 'Libro A' })];
      }
      return [];
    });

    await audiobookRepository.reclassify({ thresholdMinutes: 20 });

    expect(
      mockFake.callsMatching('audiobook_manual = 0 AND is_available = 1')
    ).toHaveLength(1);
    expect(mockFake.callsMatching('SET is_audiobook = 1').length).toBeGreaterThan(0);
    expect(
      mockFake.callsMatching('SET audiobook_id = ?, is_audiobook = 1')
    ).toHaveLength(1);
  });
});

describe('audiobookRepository.saveProgress', () => {
  it('inserta o actualiza la posición y acota valores negativos', async () => {
    await audiobookRepository.saveProgress({
      audiobookId: 9,
      songId: 3,
      positionSeconds: -5,
      durationSeconds: -1,
      completed: false,
      updatedAt: 123,
    });

    const run = mockFake.last();
    expect(run?.sql).toContain('ON CONFLICT(audiobook_id) DO UPDATE SET');
    expect(run?.params).toEqual([9, 3, 0, 0, 0, 123]);
  });
});
