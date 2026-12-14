import {
  aspectRatio,
  isExtremeAspectRatio,
  readImageDimensions,
} from '@/domain/artwork/image-dimensions';

function writeUint16BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function writeUint16LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeUint32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  writeUint32BE(bytes, 16, width);
  writeUint32BE(bytes, 20, height);
  return bytes;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // "GIF89a"
  writeUint16LE(bytes, 6, width);
  writeUint16LE(bytes, 8, height);
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(20);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0);
  writeUint16BE(bytes, 7, height);
  writeUint16BE(bytes, 9, width);
  return bytes;
}

function webp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // "VP8X"
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >>> 8) & 0xff;
  bytes[26] = (w >>> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >>> 8) & 0xff;
  bytes[29] = (h >>> 16) & 0xff;
  return bytes;
}

describe('readImageDimensions', () => {
  it('lee dimensiones PNG del IHDR', () => {
    expect(readImageDimensions(png(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it('lee dimensiones GIF little-endian', () => {
    expect(readImageDimensions(gif(300, 200))).toEqual({ width: 300, height: 200 });
  });

  it('lee dimensiones JPEG desde el marcador SOF', () => {
    expect(readImageDimensions(jpeg(1200, 900))).toEqual({ width: 1200, height: 900 });
  });

  it('lee dimensiones WebP VP8X', () => {
    expect(readImageDimensions(webp(1000, 1500))).toEqual({ width: 1000, height: 1500 });
  });

  it('devuelve null para bytes desconocidos o truncados', () => {
    expect(readImageDimensions(new TextEncoder().encode('no soy una imagen'))).toBeNull();
    expect(readImageDimensions(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
});

describe('aspectRatio / isExtremeAspectRatio', () => {
  it('calcula el cociente ancho/alto', () => {
    expect(aspectRatio(1000, 500)).toBe(2);
    expect(aspectRatio(0, 500)).toBe(0);
  });

  it('solo marca formas realmente extremas', () => {
    expect(isExtremeAspectRatio(1000, 600)).toBe(false);
    expect(isExtremeAspectRatio(1000, 1000)).toBe(false);
    // Un banner 10:1 o una tira vertical 1:10 no son portadas.
    expect(isExtremeAspectRatio(1000, 100)).toBe(true);
    expect(isExtremeAspectRatio(100, 1000)).toBe(true);
    expect(isExtremeAspectRatio(0, 1000)).toBe(true);
  });
});
