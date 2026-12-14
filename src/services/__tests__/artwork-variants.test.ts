import { SaveFormat } from 'expo-image-manipulator';

import {
  ensureArtworkVariants,
  getArtworkVariantUri,
} from '@/services/artwork.service';
import { renderOptimizedVariant } from '@/services/artwork-processor.service';
import { __getFile, __reset, __seedFile } from '@/testing/mocks/expo-file-system';

/**
 * Variantes optimizadas de portada (`artwork/v1/...`).
 *
 * LÓGICA: la base de datos sigue guardando la URI de la portada fuente; la UI
 * traduce esa URI a la variante disponible en disco. Estas pruebas fijan ese
 * contrato y la migración perezosa (`ensureArtworkVariants`), que debe generar
 * cada variante una sola vez y nunca tocar el archivo original.
 */

jest.mock('expo-file-system', () => {
  const fake = jest.requireActual<typeof import('@/testing/mocks/expo-file-system')>(
    '@/testing/mocks/expo-file-system'
  );
  // El doble exporta FakeFile/FakeDirectory; el servicio importa File/Directory.
  return { ...fake, File: fake.FakeFile, Directory: fake.FakeDirectory };
});

jest.mock('@/services/artwork-processor.service', () => {
  const actual = jest.requireActual<typeof import('@/services/artwork-processor.service')>(
    '@/services/artwork-processor.service'
  );
  return { ...actual, renderOptimizedVariant: jest.fn() };
});

jest.mock('@/services/error-log.service', () => ({
  logError: jest.fn(),
  logWarning: jest.fn(),
}));

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const SOURCE = 'file:///documents/artwork/huella.jpg';
const THUMBNAIL = 'file:///documents/artwork/v1/thumbnail-256/huella.jpg';
const PLAYER = 'file:///documents/artwork/v1/player-1000/huella.jpg';

const mockedRender = jest.mocked(renderOptimizedVariant);

beforeEach(() => {
  __reset();
  mockedRender.mockReset();
});

describe('getArtworkVariantUri', () => {
  it('devuelve la URI fuente cuando todavía no existe la variante', () => {
    __seedFile(SOURCE, JPEG);

    expect(getArtworkVariantUri(SOURCE, 'thumbnail')).toBe(SOURCE);
    expect(getArtworkVariantUri(SOURCE, 'player')).toBe(SOURCE);
  });

  it('mapea la fuente a la variante generada', () => {
    __seedFile(SOURCE, JPEG);
    __seedFile(THUMBNAIL, JPEG);
    __seedFile(PLAYER, JPEG);

    expect(getArtworkVariantUri(SOURCE, 'thumbnail')).toBe(THUMBNAIL);
    expect(getArtworkVariantUri(SOURCE, 'player')).toBe(PLAYER);
  });

  it('acepta una variante como entrada y resuelve otra variante de la misma clave', () => {
    __seedFile(THUMBNAIL, JPEG);
    __seedFile(PLAYER, JPEG);

    expect(getArtworkVariantUri(THUMBNAIL, 'player')).toBe(PLAYER);
    // Si la variante pedida no existe, conserva la URI recibida.
    expect(getArtworkVariantUri('file:///documents/artwork/v1/thumbnail-256/otra.jpg', 'player')).toBe(
      'file:///documents/artwork/v1/thumbnail-256/otra.jpg'
    );
  });

  it('no reescribe portadas externas (carpeta/content) para no duplicarlas', () => {
    expect(getArtworkVariantUri('file:///music/album/cover.jpg', 'player')).toBe(
      'file:///music/album/cover.jpg'
    );
    expect(getArtworkVariantUri('content://media/external/audio/1', 'thumbnail')).toBe(
      'content://media/external/audio/1'
    );
  });
});

describe('ensureArtworkVariants', () => {
  function mockRenders(): void {
    let index = 0;
    mockedRender.mockImplementation(async ({ outputVariant }) => {
      index += 1;
      const uri = `file:///cache/render-${index}.jpg`;
      __seedFile(uri, JPEG);
      return {
        uri,
        width: outputVariant === 'thumbnail' ? 256 : 1000,
        height: outputVariant === 'thumbnail' ? 256 : 1000,
        format: SaveFormat.JPEG,
      };
    });
  }

  it('genera ambas variantes desde la portada almacenada sin releer el audio', async () => {
    __seedFile(SOURCE, JPEG);
    mockRenders();

    await expect(ensureArtworkVariants(SOURCE)).resolves.toBe(true);

    expect(__getFile(THUMBNAIL)?.exists).toBe(true);
    expect(__getFile(PLAYER)?.exists).toBe(true);
    expect(mockedRender).toHaveBeenCalledTimes(2);
    expect(mockedRender).toHaveBeenCalledWith(
      expect.objectContaining({ sourceUri: SOURCE, outputVariant: 'thumbnail' })
    );
    expect(mockedRender).toHaveBeenCalledWith(
      expect.objectContaining({ sourceUri: SOURCE, outputVariant: 'player' })
    );
  });

  it('es idempotente: si ambas variantes existen no vuelve a decodificar', async () => {
    __seedFile(SOURCE, JPEG);
    __seedFile(THUMBNAIL, JPEG);
    __seedFile(PLAYER, JPEG);
    mockRenders();

    await expect(ensureArtworkVariants(SOURCE)).resolves.toBe(true);
    expect(mockedRender).not.toHaveBeenCalled();
  });

  it('ignora URIs no gestionadas y fuentes inexistentes', async () => {
    mockRenders();

    await expect(ensureArtworkVariants('file:///music/album/cover.jpg')).resolves.toBe(false);
    await expect(ensureArtworkVariants('file:///documents/artwork/ausente.jpg')).resolves.toBe(false);
    expect(mockedRender).not.toHaveBeenCalled();
  });
});
