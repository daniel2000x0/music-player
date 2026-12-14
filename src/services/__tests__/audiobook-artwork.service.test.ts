import {
  audiobookRepository,
  type AudiobookArtworkTarget,
} from '@/data/repositories/audiobook.repository';
import { needsArtworkRepair, resolveArtworkUri } from '@/services/artwork.service';
import { reconcileAudiobookArtwork } from '@/services/audiobook-artwork.service';

/**
 * Pruebas de la reconciliación de portadas de audiolibros.
 *
 * LÓGICA: la portada de cada libro se resuelve solo con la evidencia de sus
 * propios capítulos. Se sustituyen el repositorio y el servicio de arte para
 * comprobar qué libros se revalidan, qué URI se persiste y cuándo se respeta
 * una portada manual, sin abrir archivos ni SQLite.
 */
jest.mock('@/data/repositories/audiobook.repository', () => ({
  audiobookRepository: {
    listArtworkTargets: jest.fn(async () => []),
    applyArtwork: jest.fn(async () => undefined),
    markArtworkDirtyByMediaIds: jest.fn(async () => undefined),
  },
}));

jest.mock('@/services/artwork.service', () => ({
  needsArtworkRepair: jest.fn(() => false),
  resolveArtworkUri: jest.fn(async () => null),
}));

jest.mock('@/services/error-log.service', () => ({
  logError: jest.fn(),
}));

const mockedList = jest.mocked(audiobookRepository.listArtworkTargets);
const mockedApply = jest.mocked(audiobookRepository.applyArtwork);
const mockedDirty = jest.mocked(audiobookRepository.markArtworkDirtyByMediaIds);
const mockedResolve = jest.mocked(resolveArtworkUri);
const mockedNeedsRepair = jest.mocked(needsArtworkRepair);

function chapter(songId: number, mediaId: string, folder: string | null) {
  return {
    songId,
    mediaId,
    uri: `file:///${mediaId}.mp3`,
    contentKey: `key-${mediaId}`,
    folder,
  };
}

function target(overrides: Partial<AudiobookArtworkTarget> = {}): AudiobookArtworkTarget {
  return {
    id: 1,
    artwork: null,
    artworkManual: false,
    artworkCheckedAt: null,
    chapters: [chapter(10, 'a1', 'Autora')],
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockedList.mockResolvedValue([]);
  mockedApply.mockResolvedValue(undefined);
  mockedDirty.mockResolvedValue(undefined);
  mockedResolve.mockResolvedValue(null);
  mockedNeedsRepair.mockReturnValue(false);
});

describe('reconcileAudiobookArtwork', () => {
  it('da a cada libro su propia portada aunque compartan autor y carpeta', async () => {
    mockedList.mockResolvedValue([
      target({ id: 1, chapters: [chapter(10, 'a1', 'Autora')] }),
      target({ id: 2, chapters: [chapter(20, 'b1', 'Autora')] }),
    ]);
    mockedResolve.mockImplementation(async (song) => `file:///art/${song.mediaId}.jpg`);

    const report = await reconcileAudiobookArtwork();

    expect(mockedApply).toHaveBeenCalledWith(1, 'file:///art/a1.jpg', expect.any(Number));
    expect(mockedApply).toHaveBeenCalledWith(2, 'file:///art/b1.jpg', expect.any(Number));
    expect(report).toEqual(
      expect.objectContaining({ targeted: 2, updated: 2, cleared: 0, unchanged: 0 })
    );
    // La carpeta compartida desactiva el respaldo de imagen de carpeta.
    expect(mockedResolve).toHaveBeenCalledWith(expect.objectContaining({ mediaId: 'a1' }), {
      folderArtwork: false,
    });
  });

  it('retira la portada compartida cuando ningún capítulo tiene arte propio', async () => {
    const shared = 'file:///autora/cover.jpg';
    mockedList.mockResolvedValue([
      target({ id: 1, artwork: shared, chapters: [chapter(10, 'a1', 'Autora')] }),
      target({ id: 2, artwork: shared, chapters: [chapter(20, 'b1', 'Autora')] }),
    ]);
    mockedResolve.mockResolvedValue(null);

    const report = await reconcileAudiobookArtwork();

    expect(mockedApply).toHaveBeenCalledWith(1, null, expect.any(Number));
    expect(mockedApply).toHaveBeenCalledWith(2, null, expect.any(Number));
    expect(report).toEqual(
      expect.objectContaining({ targeted: 2, updated: 0, cleared: 2 })
    );
  });

  it('usa el arte de carpeta cuando el libro es el único de ese directorio', async () => {
    mockedList.mockResolvedValue([
      target({ id: 1, chapters: [chapter(10, 'a1', 'Libro A')] }),
    ]);
    mockedResolve.mockResolvedValue('file:///Libro A/cover.jpg');

    await reconcileAudiobookArtwork();

    expect(mockedResolve).toHaveBeenCalledWith(expect.objectContaining({ mediaId: 'a1' }), {
      folderArtwork: true,
    });
    expect(mockedApply).toHaveBeenCalledWith(1, 'file:///Libro A/cover.jpg', expect.any(Number));
  });

  it('nunca reescribe un libro con portada manual', async () => {
    mockedList.mockResolvedValue([
      target({ id: 1, artworkManual: true, artwork: 'file:///user/pick.jpg' }),
      target({ id: 2, chapters: [chapter(20, 'b1', 'Autora')] }),
    ]);
    mockedResolve.mockResolvedValue('file:///art/b1.jpg');

    await reconcileAudiobookArtwork();

    expect(mockedApply).not.toHaveBeenCalledWith(1, expect.anything(), expect.any(Number));
    expect(mockedApply).toHaveBeenCalledWith(2, 'file:///art/b1.jpg', expect.any(Number));
  });

  it('omite los libros ya verificados y sin portada compartida', async () => {
    mockedList.mockResolvedValue([
      target({ id: 1, artwork: 'file:///art/a1.jpg', artworkCheckedAt: 500 }),
    ]);

    const report = await reconcileAudiobookArtwork();

    expect(mockedResolve).not.toHaveBeenCalled();
    expect(mockedApply).not.toHaveBeenCalled();
    expect(report).toEqual(expect.objectContaining({ targeted: 0, unchanged: 0 }));
  });

  it('con force revalida también los libros ya sellados', async () => {
    mockedList.mockResolvedValue([
      target({ id: 1, artwork: 'file:///art/a1.jpg', artworkCheckedAt: 500 }),
    ]);
    mockedResolve.mockResolvedValue('file:///art/a1.jpg');

    const report = await reconcileAudiobookArtwork({ force: true });

    expect(report).toEqual(expect.objectContaining({ targeted: 1, unchanged: 1 }));
    expect(mockedApply).toHaveBeenCalledWith(1, 'file:///art/a1.jpg', expect.any(Number));
  });

  it('revalida un libro sellado si su portada está compartida con otro', async () => {
    const shared = 'file:///art/shared.jpg';
    mockedList.mockResolvedValue([
      target({ id: 1, artwork: shared, artworkCheckedAt: 500 }),
      target({ id: 2, artwork: shared, artworkCheckedAt: 500 }),
    ]);
    mockedResolve.mockResolvedValue(null);

    const report = await reconcileAudiobookArtwork();

    expect(report).toEqual(expect.objectContaining({ targeted: 2, cleared: 2 }));
  });

  it('revalida un libro sellado si su URI necesita reparación', async () => {
    mockedList.mockResolvedValue([
      target({ id: 1, artwork: 'file:///cache/artwork/a1.jpg', artworkCheckedAt: 500 }),
    ]);
    mockedNeedsRepair.mockReturnValue(true);
    mockedResolve.mockResolvedValue('file:///art/a1.jpg');

    const report = await reconcileAudiobookArtwork();

    expect(mockedNeedsRepair).toHaveBeenCalledWith('file:///cache/artwork/a1.jpg');
    expect(report).toEqual(expect.objectContaining({ targeted: 1, updated: 1 }));
  });

  it('marca sucios los libros de las pistas que cambiaron antes de resolver', async () => {
    mockedList.mockResolvedValue([]);

    await reconcileAudiobookArtwork({ dirtyMediaIds: ['m1', 'm2'] });

    expect(mockedDirty).toHaveBeenCalledWith(['m1', 'm2']);
  });

  it('no consulta capítulos ni escribe cuando no hay libros', async () => {
    const report = await reconcileAudiobookArtwork();

    expect(mockedList).toHaveBeenCalledTimes(1);
    expect(mockedApply).not.toHaveBeenCalled();
    expect(report).toEqual(
      expect.objectContaining({ targeted: 0, updated: 0, cleared: 0, unchanged: 0 })
    );
  });
});
