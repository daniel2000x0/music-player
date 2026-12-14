import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { logError } from '@/services/error-log.service';
import {
  ARTWORK_TARGETS,
  renderOptimizedVariant,
  targetExtension,
  targetSaveFormat,
  validateArtworkBytes,
} from '@/services/artwork-processor.service';

jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: jest.fn() },
  SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
}));

jest.mock('@/services/error-log.service', () => ({
  logError: jest.fn(),
  logWarning: jest.fn(),
}));

const mockedManipulate = jest.mocked(ImageManipulator.manipulate);
const mockedLogError = jest.mocked(logError);

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngOfSize(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set(PNG, 0);
  const write = (offset: number, value: number): void => {
    bytes[offset] = (value >>> 24) & 0xff;
    bytes[offset + 1] = (value >>> 16) & 0xff;
    bytes[offset + 2] = (value >>> 8) & 0xff;
    bytes[offset + 3] = value & 0xff;
  };
  write(16, width);
  write(20, height);
  return bytes;
}

type FakeImage = ReturnType<typeof makeImage>;

function makeImage(width: number, height: number) {
  return {
    width,
    height,
    saveAsync: jest.fn(async (options: { format?: SaveFormat }) => ({
      uri: `file:///cache/out.${options.format === SaveFormat.PNG ? 'png' : 'jpg'}`,
      width,
      height,
    })),
    release: jest.fn(),
  };
}

type FakeContext = {
  resize: jest.Mock;
  renderAsync: jest.Mock;
  release: jest.Mock;
};

function makeContext(images: FakeImage[]): FakeContext {
  const queue = [...images];
  const context: FakeContext = {
    resize: jest.fn(),
    renderAsync: jest.fn(async () => {
      const next = queue.shift();
      if (!next) {
        throw new Error('no more images');
      }
      return next;
    }),
    release: jest.fn(),
  };
  context.resize.mockImplementation(() => context);
  return context;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('validateArtworkBytes', () => {
  it('rechaza bytes vacíos', () => {
    expect(validateArtworkBytes(new Uint8Array(0))).toEqual({ ok: false, reason: 'empty' });
  });

  it('rechaza firmas desconocidas', () => {
    expect(validateArtworkBytes(new TextEncoder().encode('texto'))).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
  });

  it('rechaza imágenes por encima del límite de bytes', () => {
    expect(validateArtworkBytes(JPEG, { maxEmbeddedBytes: 4 })).toMatchObject({
      ok: false,
      reason: 'too_large_bytes',
    });
  });

  it('rechaza imágenes demasiado pequeñas cuando conoce las dimensiones', () => {
    expect(validateArtworkBytes(pngOfSize(40, 40))).toMatchObject({
      ok: false,
      reason: 'too_small',
      width: 40,
      height: 40,
    });
  });

  it('rechaza proporciones extremas', () => {
    expect(validateArtworkBytes(pngOfSize(2000, 100))).toMatchObject({
      ok: false,
      reason: 'extreme_aspect_ratio',
    });
  });

  it('acepta una portada cuadrada válida', () => {
    expect(validateArtworkBytes(pngOfSize(500, 500))).toMatchObject({
      ok: true,
      mime: 'image/png',
      width: 500,
      height: 500,
    });
  });

  it('acepta una firma válida sin dimensiones legibles para que el decodificador nativo decida', () => {
    expect(validateArtworkBytes(JPEG)).toMatchObject({ ok: true, mime: 'image/jpeg' });
  });
});

describe('targetSaveFormat / targetExtension', () => {
  it('conserva PNG para formatos con transparencia', () => {
    expect(targetSaveFormat('image/png')).toBe(SaveFormat.PNG);
    expect(targetSaveFormat('image/webp')).toBe(SaveFormat.PNG);
    expect(targetSaveFormat('image/gif')).toBe(SaveFormat.PNG);
    expect(targetSaveFormat('image/jpeg')).toBe(SaveFormat.JPEG);
    expect(targetSaveFormat(null)).toBe(SaveFormat.JPEG);
  });

  it('deriva la extensión del formato guardado', () => {
    expect(targetExtension(SaveFormat.PNG)).toBe('png');
    expect(targetExtension(SaveFormat.JPEG)).toBe('jpg');
  });
});

describe('renderOptimizedVariant', () => {
  it('deja que el decodificador reduzca al tamaño objetivo sin ampliar ni recortar', async () => {
    const image = makeImage(1000, 750);
    const context = makeContext([image]);
    mockedManipulate.mockReturnValue(context as never);

    const result = await renderOptimizedVariant({
      sourceUri: 'file:///cache/source.jpg',
      outputVariant: 'player',
      sourceMime: 'image/jpeg',
    });

    expect(mockedManipulate).toHaveBeenCalledWith('file:///cache/source.jpg', {
      maxWidth: ARTWORK_TARGETS.player.size,
      maxHeight: ARTWORK_TARGETS.player.size,
    });
    expect(context.resize).not.toHaveBeenCalled();
    expect(image.saveAsync).toHaveBeenCalledWith({
      compress: ARTWORK_TARGETS.player.compress,
      format: SaveFormat.JPEG,
    });
    expect(result).toEqual({
      uri: 'file:///cache/out.jpg',
      width: 1000,
      height: 750,
      format: SaveFormat.JPEG,
    });
    expect(image.release).toHaveBeenCalled();
    expect(context.release).toHaveBeenCalled();
  });

  it('genera miniaturas PNG conservando la transparencia', async () => {
    const image = makeImage(256, 256);
    const context = makeContext([image]);
    mockedManipulate.mockReturnValue(context as never);

    await renderOptimizedVariant({
      sourceUri: 'file:///cache/source.png',
      outputVariant: 'thumbnail',
      sourceMime: 'image/png',
    });

    expect(mockedManipulate).toHaveBeenCalledWith('file:///cache/source.png', {
      maxWidth: ARTWORK_TARGETS.thumbnail.size,
      maxHeight: ARTWORK_TARGETS.thumbnail.size,
    });
    expect(image.saveAsync).toHaveBeenCalledWith({
      compress: ARTWORK_TARGETS.thumbnail.compress,
      format: SaveFormat.PNG,
    });
  });

  it('acota el lado largo si la plataforma ignora maxWidth/maxHeight', async () => {
    const oversized = makeImage(4000, 2000);
    const clamped = makeImage(1000, 500);
    const context = makeContext([oversized, clamped]);
    mockedManipulate.mockReturnValue(context as never);

    const result = await renderOptimizedVariant({
      sourceUri: 'file:///cache/source.jpg',
      outputVariant: 'player',
      sourceMime: 'image/jpeg',
    });

    expect(context.resize).toHaveBeenCalledWith({ width: 1000, height: 500 });
    expect(oversized.release).toHaveBeenCalled();
    expect(result).toMatchObject({ width: 1000, height: 500 });
  });

  it('devuelve null y registra el error si el decodificador falla', async () => {
    const context = {
      resize: jest.fn(),
      renderAsync: jest.fn(async () => {
        throw new Error('decode failed');
      }),
      release: jest.fn(),
    };
    mockedManipulate.mockReturnValue(context as never);

    await expect(
      renderOptimizedVariant({
        sourceUri: 'file:///cache/broken.jpg',
        outputVariant: 'thumbnail',
      })
    ).resolves.toBeNull();
    expect(mockedLogError).toHaveBeenCalledWith(
      'artwork-processor',
      'render:thumbnail',
      expect.any(Error)
    );
    expect(context.release).toHaveBeenCalled();
  });
});
