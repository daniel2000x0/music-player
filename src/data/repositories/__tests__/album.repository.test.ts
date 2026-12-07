import { albumRepository } from '@/data/repositories/album.repository';
import { isUsableArtworkUri } from '@/services/artwork.service';
import { createFakeDatabase } from '@/testing/mocks/database';

/**
 * Pruebas del repositorio de álbumes con un SQLite falso.
 *
 * LÓGICA: la consulta agrega solo pistas disponibles y exige álbumes con
 * canciones; las filas se mapean de snake_case a la forma de dominio. La
 * portada propia se conserva si es válida y, si no, se usa la de una pista.
 */
const mockFake = createFakeDatabase();

jest.mock('@/data/db/database', () => ({
  getDatabase: jest.fn(async () => mockFake.db),
}));

jest.mock('@/services/artwork.service', () => ({
  isUsableArtworkUri: jest.fn(async () => true),
}));

const mockedIsUsable = isUsableArtworkUri as jest.MockedFunction<typeof isUsableArtworkUri>;

function albumRow(overrides: Partial<ReturnType<typeof baseAlbumRow>> = {}) {
  return { ...baseAlbumRow(), ...overrides };
}

function baseAlbumRow() {
  return {
    id: 5,
    title: 'Disco',
    artist: 'Artista',
    artwork_uri: 'file:///cartel.jpg' as string | null,
    fallback_artwork_uri: null as string | null,
    song_count: 12,
    total_duration: 3_600,
    created_at: 1_000,
  };
}

beforeEach(() => {
  mockFake.clear();
  jest.clearAllMocks();
  mockedIsUsable.mockResolvedValue(true);
});

describe('albumRepository.getAll', () => {
  it('filtra, ordena y mapea los álbumes', async () => {
    mockFake.setAll(() => [albumRow()]);

    await expect(albumRepository.getAll()).resolves.toEqual([
      {
        id: 5,
        title: 'Disco',
        artist: 'Artista',
        artwork: 'file:///cartel.jpg',
        songCount: 12,
        totalDuration: 3_600,
        createdAt: 1_000,
      },
    ]);

    const sql = mockFake.db.getAllAsync.mock.calls[0][0] as string;
    expect(sql).toContain('JOIN artists ar ON ar.id = al.artist_id');
    expect(sql).toContain('s.is_available = 1');
    expect(sql).toContain('s.is_audiobook = 0');
    expect(sql).toContain('AS fallback_artwork_uri');
    expect(sql).toContain('COUNT(s.id) AS song_count');
    expect(sql).toContain('COALESCE(SUM(s.duration), 0) AS total_duration');
    expect(sql).toContain('GROUP BY al.id');
    expect(sql).toContain('HAVING song_count > 0');
    expect(sql).toContain('ORDER BY al.title COLLATE NOCASE ASC');
  });

  it('devuelve una lista vacía sin álbumes con pistas', async () => {
    await expect(albumRepository.getAll()).resolves.toEqual([]);
  });

  it('usa la portada de una pista cuando la del álbum está vacía', async () => {
    mockFake.setAll(() => [
      albumRow({ artwork_uri: '', fallback_artwork_uri: 'file:///pista.jpg' }),
    ]);

    const [album] = await albumRepository.getAll();

    expect(album.artwork).toBe('file:///pista.jpg');
    expect(mockedIsUsable).not.toHaveBeenCalled();
  });

  it('usa la portada de una pista cuando la del álbum no se puede pintar', async () => {
    mockFake.setAll(() => [
      albumRow({
        artwork_uri: 'file:///rota.jpg',
        fallback_artwork_uri: 'file:///pista.jpg',
      }),
    ]);
    mockedIsUsable.mockResolvedValue(false);

    const [album] = await albumRepository.getAll();

    expect(album.artwork).toBe('file:///pista.jpg');
    expect(mockedIsUsable).toHaveBeenCalledWith('file:///rota.jpg');
  });

  it('conserva la portada propia si todavía se puede pintar', async () => {
    mockFake.setAll(() => [
      albumRow({
        artwork_uri: 'file:///propia.jpg',
        fallback_artwork_uri: 'file:///pista.jpg',
      }),
    ]);

    const [album] = await albumRepository.getAll();

    expect(album.artwork).toBe('file:///propia.jpg');
  });

  it('no valida dos veces cuando el álbum comparte archivo con sus pistas', async () => {
    mockFake.setAll(() => [
      albumRow({
        artwork_uri: 'file:///compartida.jpg',
        fallback_artwork_uri: 'file:///compartida.jpg',
      }),
    ]);

    const [album] = await albumRepository.getAll();

    expect(album.artwork).toBe('file:///compartida.jpg');
    expect(mockedIsUsable).not.toHaveBeenCalled();
  });
});

describe('albumRepository.getById', () => {
  it('busca por id y mapea la fila', async () => {
    mockFake.setFirst(() => albumRow());

    await expect(albumRepository.getById(5)).resolves.toEqual({
      id: 5,
      title: 'Disco',
      artist: 'Artista',
      artwork: 'file:///cartel.jpg',
      songCount: 12,
      totalDuration: 3_600,
      createdAt: 1_000,
    });

    const [sql, id] = mockFake.db.getFirstAsync.mock.calls[0];
    expect(sql).toContain('WHERE al.id = ?');
    expect(sql).toContain('HAVING song_count > 0');
    expect(id).toBe(5);
  });

  it('aplica la portada de respaldo de las pistas', async () => {
    mockFake.setFirst(() =>
      albumRow({ artwork_uri: 'file:///rota.jpg', fallback_artwork_uri: 'file:///pista.jpg' })
    );
    mockedIsUsable.mockResolvedValue(false);

    await expect(albumRepository.getById(5)).resolves.toMatchObject({
      artwork: 'file:///pista.jpg',
    });
  });

  it('devuelve null cuando el álbum no existe o no tiene pistas', async () => {
    await expect(albumRepository.getById(99)).resolves.toBeNull();
  });
});
