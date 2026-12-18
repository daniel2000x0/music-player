import {
  songRepository,
  type ArtworkCandidate,
  type StoredAlbumArtwork,
  type StoredArtworkUri,
} from '@/data/repositories/song.repository';
import type { ScanProgress } from '@/domain/library/scan-progress';
import {
  findStoredArtworkForSong,
  isUsableArtworkUri,
  resolveAlbumArtwork,
  resolveArtworkUri,
} from '@/services/artwork.service';
import {
  repairAlbumArtwork,
  repairMissingArtwork,
  runArtworkBackfill,
} from '@/services/artwork-backfill.service';
import { logError } from '@/services/error-log.service';

jest.mock('@/data/repositories/song.repository', () => ({
  songRepository: {
    getArtworkCandidates: jest.fn(async () => []),
    getArtworkRecoveryCandidates: jest.fn(async () => []),
    applyArtworkBackfill: jest.fn(async () => undefined),
    getStoredAlbumArtwork: jest.fn(async () => []),
    getAlbumArtworkFallbacks: jest.fn(async () => new Map<number, string[]>()),
    replaceAlbumArtwork: jest.fn(async () => 1),
    getStoredArtworkUris: jest.fn(async () => []),
    replaceArtworkUri: jest.fn(async () => undefined),
    clearArtworkUri: jest.fn(async () => undefined),
  },
}));

jest.mock('@/services/artwork.service', () => ({
  EXTRACTION_CONCURRENCY: 2,
  ensureArtworkVariants: jest.fn(async () => true),
  findStoredArtworkForSong: jest.fn(async () => null),
  isManagedArtworkUri: jest.fn(() => true),
  resolveAlbumArtwork: jest.fn(async () => null),
  resolveArtworkUri: jest.fn(async () => null),
  isUsableArtworkUri: jest.fn(async () => true),
}));

jest.mock('@/services/error-log.service', () => ({
  logError: jest.fn(),
}));

const mockedCandidates = jest.mocked(songRepository.getArtworkCandidates);
const mockedRecovery = jest.mocked(songRepository.getArtworkRecoveryCandidates);
const mockedApply = jest.mocked(songRepository.applyArtworkBackfill);
const mockedAlbums = jest.mocked(songRepository.getStoredAlbumArtwork);
const mockedFallbacks = jest.mocked(songRepository.getAlbumArtworkFallbacks);
const mockedReplaceAlbum = jest.mocked(songRepository.replaceAlbumArtwork);
const mockedStored = jest.mocked(songRepository.getStoredArtworkUris);
const mockedReplace = jest.mocked(songRepository.replaceArtworkUri);
const mockedClear = jest.mocked(songRepository.clearArtworkUri);
const mockedResolve = jest.mocked(resolveAlbumArtwork);
const mockedResolveUri = jest.mocked(resolveArtworkUri);
const mockedFindStored = jest.mocked(findStoredArtworkForSong);
const mockedIsUsable = jest.mocked(isUsableArtworkUri);
const mockedLogError = jest.mocked(logError);

function candidate(id: number, albumId: number): ArtworkCandidate {
  return {
    id,
    mediaId: `m-${id}`,
    uri: `file:///music/m-${id}.flac`,
    albumId,
  };
}

function stored(id: number, artworkUri: string): StoredArtworkUri {
  return {
    id,
    mediaId: `m-${id}`,
    uri: `file:///music/m-${id}.flac`,
    albumId: 10,
    artworkUri,
  };
}

function album(id: number, artworkUri: string | null): StoredAlbumArtwork {
  return { id, artworkUri };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockedCandidates.mockReset();
  mockedRecovery.mockReset();
  mockedApply.mockReset();
  mockedAlbums.mockReset();
  mockedFallbacks.mockReset();
  mockedReplaceAlbum.mockReset();
  mockedStored.mockReset();
  mockedReplace.mockReset();
  mockedClear.mockReset();
  mockedResolve.mockReset();
  mockedResolveUri.mockReset();
  mockedFindStored.mockReset();
  mockedIsUsable.mockReset();
  mockedCandidates.mockResolvedValue([]);
  mockedRecovery.mockResolvedValue([]);
  mockedApply.mockResolvedValue(undefined);
  mockedAlbums.mockResolvedValue([]);
  mockedFallbacks.mockResolvedValue(new Map<number, string[]>());
  mockedReplaceAlbum.mockResolvedValue(1);
  mockedStored.mockResolvedValue([]);
  mockedReplace.mockResolvedValue(undefined);
  mockedClear.mockResolvedValue(undefined);
  mockedResolve.mockResolvedValue(null);
  mockedResolveUri.mockResolvedValue(null);
  mockedFindStored.mockResolvedValue(null);
  mockedIsUsable.mockResolvedValue(true);
});

describe('repairMissingArtwork', () => {
  it('repara una URI rota compartida por varias pistas una sola vez', async () => {
    mockedStored.mockResolvedValue([
      stored(1, 'file:///cache/artwork/m-1.jpg'),
      stored(2, 'file:///cache/artwork/m-1.jpg'),
    ]);
    mockedIsUsable.mockResolvedValue(false);
    mockedResolveUri.mockResolvedValue('file:///documents/artwork/m-1.jpg');

    const report = await repairMissingArtwork();

    expect(report).toEqual({ checked: 1, resolved: 1 });
    expect(mockedResolveUri).toHaveBeenCalledTimes(1);
    expect(mockedResolveUri).toHaveBeenCalledWith({
      mediaId: 'm-1',
      uri: 'file:///music/m-1.flac',
    });
    expect(mockedReplace).toHaveBeenCalledWith(
      'file:///cache/artwork/m-1.jpg',
      'file:///documents/artwork/m-1.jpg'
    );
    expect(mockedClear).not.toHaveBeenCalled();
  });

  it('libera la URI si no se puede recuperar la portada', async () => {
    mockedStored.mockResolvedValue([stored(3, 'file:///documents/artwork/m-3.jpg')]);
    mockedIsUsable.mockResolvedValue(false);

    await expect(repairMissingArtwork()).resolves.toEqual({ checked: 1, resolved: 0 });
    expect(mockedClear).toHaveBeenCalledWith('file:///documents/artwork/m-3.jpg');
  });

  it('no toca URIs sanas', async () => {
    mockedStored.mockResolvedValue([stored(4, 'file:///music/album/cover.jpg')]);

    await expect(repairMissingArtwork()).resolves.toEqual({ checked: 0, resolved: 0 });
    expect(mockedResolveUri).not.toHaveBeenCalled();
  });

  it('valida una portada compartida una sola vez aunque haya muchas pistas', async () => {
    const shared = 'file:///documents/artwork/album.jpg';
    mockedStored.mockResolvedValue([stored(1, shared), stored(2, shared), stored(3, shared)]);
    mockedIsUsable.mockResolvedValue(true);

    await expect(repairMissingArtwork()).resolves.toEqual({ checked: 0, resolved: 0 });
    expect(mockedIsUsable).toHaveBeenCalledTimes(1);
  });

  it('continúa si falla la reparación de una URI', async () => {
    mockedStored.mockResolvedValue([
      stored(1, 'file:///cache/a.jpg'),
      stored(2, 'file:///cache/b.jpg'),
    ]);
    mockedIsUsable.mockResolvedValue(false);
    mockedResolveUri
      .mockRejectedValueOnce(new Error('tag ilegible'))
      .mockResolvedValueOnce('file:///documents/b.jpg');

    await expect(repairMissingArtwork()).resolves.toEqual({ checked: 2, resolved: 1 });
    expect(mockedLogError).toHaveBeenCalledWith(
      'artwork-backfill',
      'repair',
      expect.any(Error)
    );
    expect(mockedReplace).toHaveBeenCalledWith(
      'file:///cache/b.jpg',
      'file:///documents/b.jpg'
    );
  });
});

describe('repairAlbumArtwork', () => {
  it('reemplaza una portada de álbum rota por una válida de sus pistas', async () => {
    mockedAlbums.mockResolvedValue([album(10, 'file:///documents/artwork/rota.jpg')]);
    mockedFallbacks.mockResolvedValue(
      new Map([[10, ['file:///documents/artwork/rota.jpg', 'file:///documents/artwork/buena.jpg']]])
    );
    mockedIsUsable.mockImplementation(async (uri) => uri.includes('buena'));

    const report = await repairAlbumArtwork();

    expect(report).toEqual({ checked: 1, repaired: 1 });
    expect(mockedReplaceAlbum).toHaveBeenCalledWith(
      10,
      'file:///documents/artwork/rota.jpg',
      'file:///documents/artwork/buena.jpg'
    );
  });

  it('completa un álbum con portada nula o vacía', async () => {
    mockedAlbums.mockResolvedValue([album(1, null), album(2, '')]);
    mockedFallbacks.mockResolvedValue(
      new Map([
        [1, ['file:///documents/artwork/a.jpg']],
        [2, ['file:///documents/artwork/b.jpg']],
      ])
    );

    const report = await repairAlbumArtwork();

    expect(report).toEqual({ checked: 2, repaired: 2 });
    expect(mockedReplaceAlbum).toHaveBeenCalledWith(
      1,
      null,
      'file:///documents/artwork/a.jpg'
    );
    expect(mockedReplaceAlbum).toHaveBeenCalledWith(2, '', 'file:///documents/artwork/b.jpg');
  });

  it('no toca una portada de álbum que todavía se puede pintar', async () => {
    mockedAlbums.mockResolvedValue([album(10, 'file:///documents/artwork/vigente.jpg')]);
    mockedIsUsable.mockResolvedValue(true);

    const report = await repairAlbumArtwork();

    expect(report).toEqual({ checked: 1, repaired: 0 });
    expect(mockedFallbacks).not.toHaveBeenCalled();
    expect(mockedReplaceAlbum).not.toHaveBeenCalled();
  });

  it('no borra la URI si no hay ninguna portada de pista utilizable', async () => {
    mockedAlbums.mockResolvedValue([album(10, 'file:///documents/artwork/rota.jpg')]);
    mockedFallbacks.mockResolvedValue(new Map([[10, ['file:///documents/artwork/otra-rota.jpg']]]));
    mockedIsUsable.mockResolvedValue(false);

    const report = await repairAlbumArtwork();

    expect(report).toEqual({ checked: 1, repaired: 0 });
    expect(mockedReplaceAlbum).not.toHaveBeenCalled();
  });

  it('prueba la siguiente pista si la primera portada está rota', async () => {
    mockedAlbums.mockResolvedValue([album(10, 'file:///rota.jpg')]);
    mockedFallbacks.mockResolvedValue(
      new Map([[10, ['file:///tambien-rota.jpg', 'file:///valida.jpg']]])
    );
    mockedIsUsable.mockImplementation(async (uri) => uri === 'file:///valida.jpg');

    await repairAlbumArtwork();

    expect(mockedReplaceAlbum).toHaveBeenCalledWith(10, 'file:///rota.jpg', 'file:///valida.jpg');
  });

  it('continúa con otros álbumes si falla una escritura', async () => {
    mockedAlbums.mockResolvedValue([album(1, null), album(2, null)]);
    mockedFallbacks.mockResolvedValue(
      new Map([
        [1, ['file:///a.jpg']],
        [2, ['file:///b.jpg']],
      ])
    );
    mockedReplaceAlbum.mockRejectedValueOnce(new Error('db bloqueada')).mockResolvedValueOnce(1);

    const report = await repairAlbumArtwork();

    expect(report).toEqual({ checked: 2, repaired: 1 });
    expect(mockedLogError).toHaveBeenCalledWith(
      'artwork-backfill',
      'repair-album',
      expect.any(Error)
    );
  });

  it('tolera un fallo al leer los álbumes', async () => {
    mockedAlbums.mockRejectedValue(new Error('db bloqueada'));

    await expect(repairAlbumArtwork()).resolves.toEqual({ checked: 0, repaired: 0 });
    expect(mockedLogError).toHaveBeenCalledWith(
      'artwork-backfill',
      'albums-read',
      expect.any(Error)
    );
  });
});

describe('runArtworkBackfill', () => {
  it('no hace nada si no hay candidatas', async () => {
    const report = await runArtworkBackfill();

    expect(report).toMatchObject({
      candidates: 0,
      resolved: 0,
      albums: 0,
      albumsRepaired: 0,
    });
    expect(mockedAlbums).toHaveBeenCalledTimes(1);
    expect(mockedResolve).not.toHaveBeenCalled();
    expect(mockedApply).not.toHaveBeenCalled();
  });

  it('completa álbumes con la portada que ya tienen sus pistas', async () => {
    mockedAlbums.mockResolvedValueOnce([album(10, null)]);
    mockedFallbacks.mockResolvedValueOnce(new Map([[10, ['file:///documents/a.jpg']]]));

    const report = await runArtworkBackfill();

    expect(report).toMatchObject({
      candidates: 0,
      resolved: 0,
      albums: 0,
      albumsRepaired: 1,
    });
    expect(mockedReplaceAlbum).toHaveBeenCalledWith(10, null, 'file:///documents/a.jpg');
  });

  it('repara el álbum roto con la portada extraída en la misma pasada', async () => {
    mockedAlbums
      .mockResolvedValueOnce([album(10, 'file:///rota.jpg')])
      .mockResolvedValueOnce([album(10, 'file:///rota.jpg')]);
    mockedFallbacks
      .mockResolvedValueOnce(new Map([[10, []]]))
      .mockResolvedValueOnce(new Map([[10, ['file:///nueva.jpg']]]));
    mockedCandidates.mockResolvedValueOnce([candidate(1, 10)]);
    mockedResolve.mockResolvedValueOnce('file:///nueva.jpg');
    mockedIsUsable.mockImplementation(async (uri) => uri === 'file:///nueva.jpg');

    const report = await runArtworkBackfill();

    expect(report).toMatchObject({ resolved: 1, albums: 1, albumsRepaired: 1 });
    expect(mockedReplaceAlbum).toHaveBeenCalledWith(
      10,
      'file:///rota.jpg',
      'file:///nueva.jpg'
    );
  });

  it('continúa el barrido si falla la lectura de álbumes', async () => {
    mockedAlbums.mockRejectedValueOnce(new Error('db bloqueada'));
    mockedCandidates.mockResolvedValueOnce([candidate(1, 10)]);
    mockedResolve.mockResolvedValueOnce('file:///cache/a.jpg');

    const report = await runArtworkBackfill();

    expect(mockedLogError).toHaveBeenCalledWith(
      'artwork-backfill',
      'albums-read',
      expect.any(Error)
    );
    expect(report).toMatchObject({
      candidates: 1,
      resolved: 1,
      albums: 1,
      albumsRepaired: 0,
    });
  });

  it('propaga la portada del álbum a todas sus pistas', async () => {
    mockedCandidates.mockResolvedValueOnce([
      candidate(1, 10),
      candidate(2, 10),
      candidate(3, 20),
    ]);
    mockedResolve.mockImplementation(async (group) =>
      group[0].mediaId === 'm-1' ? 'file:///cache/a.jpg' : null
    );
    const progress: ScanProgress[] = [];

    const report = await runArtworkBackfill({
      onProgress: (next) => progress.push(next),
    });

    expect(mockedResolve).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ candidates: 3, resolved: 2, albums: 1 });
    expect(mockedApply).toHaveBeenCalledWith({
      songIds: [1, 2],
      albumId: 10,
      artwork: 'file:///cache/a.jpg',
      checkedAt: expect.any(Number),
    });
    expect(mockedApply).toHaveBeenCalledWith({
      songIds: [3],
      albumId: 20,
      artwork: null,
      checkedAt: expect.any(Number),
    });
    expect(progress.at(-1)).toMatchObject({
      phase: 'backfill',
      processed: 2,
      total: 2,
    });
  });

  it('reanuda el resto si falla al persistir un grupo', async () => {
    mockedCandidates.mockResolvedValueOnce([candidate(1, 10), candidate(2, 20)]);
    mockedResolve.mockResolvedValue('file:///cache/x.jpg');
    mockedApply
      .mockRejectedValueOnce(new Error('disco lleno'))
      .mockResolvedValueOnce(undefined);

    const report = await runArtworkBackfill();

    expect(mockedLogError).toHaveBeenCalled();
    expect(report).toMatchObject({ resolved: 1, albums: 1 });
  });

  it('recupera una portada cacheada de una pista ya verificada', async () => {
    const orphan = candidate(7, 30);
    const artwork = 'file:///documents/artwork/orphan.jpg';
    mockedRecovery.mockResolvedValueOnce([orphan]);
    mockedFindStored.mockResolvedValueOnce(artwork);

    const report = await runArtworkBackfill();

    expect(mockedFindStored).toHaveBeenCalledWith(orphan);
    expect(mockedApply).toHaveBeenCalledWith({
      songIds: [7],
      albumId: 30,
      artwork,
      checkedAt: expect.any(Number),
    });
    expect(report).toMatchObject({ candidates: 1, resolved: 1 });
  });

  it('pasa el modo forzado al repositorio y no busca huérfanos por separado', async () => {
    await runArtworkBackfill({ force: true });

    expect(mockedCandidates).toHaveBeenCalledWith(true);
    expect(mockedRecovery).not.toHaveBeenCalled();
  });

  it('informa de las URIs reparadas antes del barrido', async () => {
    mockedStored.mockResolvedValue([stored(1, 'file:///cache/a.jpg')]);
    mockedIsUsable.mockResolvedValue(false);
    mockedResolveUri.mockResolvedValue('file:///documents/a.jpg');

    const report = await runArtworkBackfill();

    expect(report.repaired).toBe(1);
    expect(mockedCandidates).toHaveBeenCalledWith(false);
  });
});
