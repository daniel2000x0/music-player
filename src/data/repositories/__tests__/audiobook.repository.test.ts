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

  it('fija la portada manual y la replica en los capítulos', async () => {
    await audiobookRepository.updateMetadata(7, { artwork: 'file:///art/book.jpg' });

    const bookUpdate = mockFake.runs[0];
    expect(bookUpdate.sql).toContain('artwork_uri = ?');
    expect(bookUpdate.sql).toContain('artwork_manual = ?');
    expect(bookUpdate.sql).toContain('artwork_checked_at = ?');
    expect(bookUpdate.params).toEqual([
      'file:///art/book.jpg',
      1,
      expect.any(Number),
      expect.any(Number),
      7,
    ]);

    const chapterUpdate = mockFake.callsMatching('UPDATE songs');
    expect(chapterUpdate).toHaveLength(1);
    expect(chapterUpdate[0].sql).toContain('WHERE audiobook_id = ? AND is_audiobook = 1');
    expect(chapterUpdate[0].params).toEqual([
      'file:///art/book.jpg',
      expect.any(Number),
      7,
    ]);
  });

  it('liberar la portada manual devuelve el libro a la reconciliación', async () => {
    await audiobookRepository.updateMetadata(7, { artworkManual: false });

    const update = mockFake.last();
    expect(update?.sql).toContain('artwork_manual = ?');
    expect(update?.sql).toContain('artwork_checked_at = NULL');
    expect(mockFake.callsMatching('UPDATE songs')).toHaveLength(0);
  });
});

describe('audiobookRepository.listArtworkTargets', () => {
  it('agrupa los capítulos de cada libro con su huella y carpeta', async () => {
    mockFake.setAll((sql) => {
      if (sql.includes('FROM audiobooks')) {
        return [
          { id: 1, artwork_uri: 'file:///art/a.jpg', artwork_manual: 0, artwork_checked_at: null },
          { id: 2, artwork_uri: null, artwork_manual: 1, artwork_checked_at: 99 },
        ];
      }
      if (sql.includes('FROM songs')) {
        return [
          {
            audiobook_id: 1,
            id: 10,
            media_id: 'm10',
            uri: 'file:///libro-a/01.mp3',
            content_key: 'k10',
            folder_name: 'Libro A',
          },
          {
            audiobook_id: 2,
            id: 20,
            media_id: 'm20',
            uri: 'file:///libro-b/01.mp3',
            content_key: null,
            folder_name: 'Libro B',
          },
        ];
      }
      return [];
    });

    const targets = await audiobookRepository.listArtworkTargets();

    expect(targets).toEqual([
      {
        id: 1,
        artwork: 'file:///art/a.jpg',
        artworkManual: false,
        artworkCheckedAt: null,
        chapters: [
          {
            songId: 10,
            mediaId: 'm10',
            uri: 'file:///libro-a/01.mp3',
            contentKey: 'k10',
            folder: 'Libro A',
          },
        ],
      },
      {
        id: 2,
        artwork: null,
        artworkManual: true,
        artworkCheckedAt: 99,
        chapters: [
          {
            songId: 20,
            mediaId: 'm20',
            uri: 'file:///libro-b/01.mp3',
            contentKey: null,
            folder: 'Libro B',
          },
        ],
      },
    ]);
  });
});

describe('audiobookRepository.markArtworkDirty', () => {
  it('limpia el sello de los libros no manuales que contienen las pistas', async () => {
    await audiobookRepository.markArtworkDirtyByMediaIds(['m10', 'm10', 'm20']);

    const update = mockFake.last();
    expect(update?.sql).toContain('SET artwork_checked_at = NULL');
    expect(update?.sql).toContain('artwork_manual = 0');
    expect(update?.sql).toContain('media_id IN (?,?)');
    // Duplicados eliminados.
    expect(update?.params).toEqual(['m10', 'm20']);
  });

  it('sin pistas no escribe nada', async () => {
    await audiobookRepository.markArtworkDirtyByMediaIds([]);

    expect(mockFake.runs).toHaveLength(0);
  });
});

describe('audiobookRepository.applyArtwork', () => {
  it('escribe la portada del libro y la de sus capítulos en una transacción', async () => {
    await audiobookRepository.applyArtwork(3, 'file:///art/libro.jpg', 1234);

    expect(mockFake.transactions).toHaveLength(1);
    const [bookUpdate, chapterUpdate] = mockFake.runs;
    expect(bookUpdate.sql).toContain('UPDATE audiobooks');
    expect(bookUpdate.sql).toContain('WHERE id = ? AND artwork_manual = 0');
    expect(bookUpdate.params).toEqual(['file:///art/libro.jpg', 1234, 1234, 3]);
    expect(chapterUpdate.sql).toContain('UPDATE songs');
    expect(chapterUpdate.sql).toContain('audiobook_id IN (SELECT id FROM audiobooks WHERE artwork_manual = 0)');
    expect(chapterUpdate.params).toEqual(['file:///art/libro.jpg', 1234, 3]);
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
  it('resuelve libro y pista en una sola sentencia y acota valores negativos', async () => {
    await audiobookRepository.saveProgress({
      audiobookId: 1,
      songId: 3,
      positionSeconds: -5,
      durationSeconds: -1,
      completed: false,
      updatedAt: 123,
    });

    const run = mockFake.last();
    // El join evita la carrera entre leer el libro y escribir el progreso:
    // si la pista o el libro desaparecieron, no se inserta ninguna fila.
    expect(run?.sql).toContain('FROM songs AS s');
    expect(run?.sql).toContain('JOIN audiobooks AS a ON a.id = s.audiobook_id');
    expect(run?.sql).toContain('ON CONFLICT(audiobook_id) DO UPDATE SET');
    // Parámetros: posición, duración, completado, fecha y pista. El id de libro
    // del llamador se ignora; sale del join con `songs`.
    expect(run?.params).toEqual([0, 0, 0, 123, 3]);
  });

  it('no escribe si la pista dejó de pertenecer a un libro', async () => {
    // La sentencia es única: no hay un SELECT previo que pueda quedar obsoleto.
    await audiobookRepository.saveProgress({
      audiobookId: 9,
      songId: 3,
      positionSeconds: 10,
      durationSeconds: 100,
      completed: false,
    });

    expect(mockFake.db.getFirstAsync).not.toHaveBeenCalled();
    expect(mockFake.runs).toHaveLength(1);
    expect(mockFake.last()?.sql).toContain('JOIN audiobooks AS a');
  });
});
