import { extractOggArtwork } from '@/domain/artwork/ogg';
import type { AsyncByteReader } from '@/domain/artwork/bytes';

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function str(value: string): Uint8Array {
  const out = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {
    out[i] = value.charCodeAt(i) & 0xff;
  }
  return out;
}

function u32le(value: number): Uint8Array {
  return new Uint8Array([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ]);
}

function u32be(value: number): Uint8Array {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function lacingForSize(size: number): number[] {
  const out: number[] = [];
  let remaining = size;
  while (remaining >= 255) {
    out.push(255);
    remaining -= 255;
  }
  out.push(remaining);
  return out;
}

function oggPage(
  packets: Uint8Array[],
  options: { sequence: number; headerType?: number; continuedPacket?: Uint8Array }
): Uint8Array {
  const segments: number[] = [];
  const bodyParts: Uint8Array[] = [];

  if (options.continuedPacket) {
    const lacing = lacingForSize(options.continuedPacket.length);
    // Continuation fragment: no terminating segment (<255). Only valid on 255-byte
    // boundaries; lacingForSize adds a trailing 0 in that case, so drop it.
    if (lacing.length > 0 && lacing[lacing.length - 1] === 0) {
      lacing.pop();
    } else if (lacing.length > 0 && lacing[lacing.length - 1] < 255) {
      // Non-255-multiple continuations are not representable in real Ogg; keep as
      // a forced 255 marker for synthetic tests.
      lacing[lacing.length - 1] = 255;
    }
    segments.push(...lacing);
    bodyParts.push(options.continuedPacket);
  }

  packets.forEach((packet) => {
    segments.push(...lacingForSize(packet.length));
    bodyParts.push(packet);
  });

  const body = concat(...bodyParts);
  const header = new Uint8Array(27);
  header.set(str('OggS'), 0);
  header[4] = 0; // version
  header[5] = options.headerType ?? 0;
  // granule position (8 bytes) = 0
  // serial (4 bytes) = 1
  header.set(u32le(1), 14);
  header.set(u32le(options.sequence), 18);
  // checksum (4 bytes) = 0 (no verificado por nuestro parser)
  header[26] = segments.length;
  return concat(header, new Uint8Array(segments), body);
}

function commentPacket(prefix: string, entries: string[]): Uint8Array {
  const vendor = str('test');
  const parts: Uint8Array[] = [str(prefix), u32le(vendor.length), vendor, u32le(entries.length)];
  for (const entry of entries) {
    const bytes = new TextEncoder().encode(entry);
    parts.push(u32le(bytes.length), bytes);
  }
  return concat(...parts);
}

function opusIdPacket(): Uint8Array {
  // Firma mínima de cabecera OpusHead (no la parseamos, solo importa que no sea OpusTags).
  return concat(str('OpusHead'), new Uint8Array([1, 2, 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0]));
}

function vorbisIdPacket(): Uint8Array {
  // \x01 + "vorbis" + payload mínimo
  return concat(new Uint8Array([0x01]), str('vorbis'), new Uint8Array(23));
}

function pictureBlock(pictureType: number, mime: string, image: Uint8Array): Uint8Array {
  const mimeBytes = str(mime);
  return concat(
    u32be(pictureType),
    u32be(mimeBytes.length),
    mimeBytes,
    u32be(0), // description length
    u32be(0), // width
    u32be(0), // height
    u32be(0), // depth
    u32be(0), // colors
    u32be(image.length),
    image
  );
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += BASE64[b0 >> 2];
    out += BASE64[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : BASE64[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : BASE64[b2 & 0x3f];
  }
  return out;
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

function readerFor(buffer: Uint8Array): AsyncByteReader {
  return async (offset, length) => {
    if (offset < 0 || offset >= buffer.length) {
      return null;
    }
    return buffer.slice(offset, offset + length);
  };
}

describe('extractOggArtwork', () => {
  it('extracts front cover from OpusTags METADATA_BLOCK_PICTURE', async () => {
    const encoded = base64(pictureBlock(3, 'image/jpeg', JPEG));
    const file = concat(
      oggPage([opusIdPacket()], { sequence: 0, headerType: 0x02 }),
      oggPage([commentPacket('OpusTags', ['TITLE=Track', `METADATA_BLOCK_PICTURE=${encoded}`])], {
        sequence: 1,
      })
    );

    const artwork = await extractOggArtwork(readerFor(file), file.length);

    expect(artwork?.mime).toBe('image/jpeg');
    expect(Array.from(artwork?.data ?? [])).toEqual(Array.from(JPEG));
  });

  it('extracts artwork from Ogg Vorbis comments', async () => {
    const encoded = base64(pictureBlock(3, 'image/png', PNG));
    const file = concat(
      oggPage([vorbisIdPacket()], { sequence: 0, headerType: 0x02 }),
      oggPage([commentPacket('\x03vorbis', [`METADATA_BLOCK_PICTURE=${encoded}`])], { sequence: 1 })
    );

    const artwork = await extractOggArtwork(readerFor(file), file.length);

    expect(artwork?.mime).toBe('image/png');
  });

  it('prefers front cover over other picture types', async () => {
    const back = base64(pictureBlock(4, 'image/png', PNG));
    const front = base64(pictureBlock(3, 'image/jpeg', JPEG));
    const file = concat(
      oggPage([opusIdPacket()], { sequence: 0, headerType: 0x02 }),
      oggPage(
        [
          commentPacket('OpusTags', [
            `METADATA_BLOCK_PICTURE=${back}`,
            `METADATA_BLOCK_PICTURE=${front}`,
          ]),
        ],
        { sequence: 1 }
      )
    );

    const artwork = await extractOggArtwork(readerFor(file), file.length);

    expect(artwork?.mime).toBe('image/jpeg');
  });

  it('reads a comment packet that spans page boundary (continued)', async () => {
    // Make payload large enough to require a real 255-byte lacing continuation.
    const bigJpeg = concat(JPEG, new Uint8Array(600).fill(0x11));
    const encoded = base64(pictureBlock(3, 'image/jpeg', bigJpeg));
    const packet = commentPacket('OpusTags', [`METADATA_BLOCK_PICTURE=${encoded}`]);
    const split = 255 * Math.max(1, Math.floor(packet.length / 2 / 255));
    const first = packet.slice(0, split);
    const second = packet.slice(split);

    const file = concat(
      oggPage([opusIdPacket()], { sequence: 0, headerType: 0x02 }),
      oggPage([], { sequence: 1, continuedPacket: first }),
      oggPage([second], { sequence: 2, headerType: 0x01 })
    );

    const artwork = await extractOggArtwork(readerFor(file), file.length);

    expect(artwork?.mime).toBe('image/jpeg');
  });

  it('returns null when no picture is present', async () => {
    const file = concat(
      oggPage([opusIdPacket()], { sequence: 0, headerType: 0x02 }),
      oggPage([commentPacket('OpusTags', ['TITLE=No cover'])], { sequence: 1 })
    );

    await expect(extractOggArtwork(readerFor(file), file.length)).resolves.toBeNull();
  });

  it('returns null for non-ogg data', async () => {
    const file = new TextEncoder().encode('ID3garbage');
    await expect(extractOggArtwork(readerFor(file), file.length)).resolves.toBeNull();
  });

  it('extracts legacy COVERART (raw image base64) when no METADATA_BLOCK_PICTURE exists', async () => {
    const encoded = base64(JPEG);
    const file = concat(
      oggPage([opusIdPacket()], { sequence: 0, headerType: 0x02 }),
      oggPage([commentPacket('OpusTags', ['TITLE=Track', `COVERART=${encoded}`])], { sequence: 1 })
    );

    const artwork = await extractOggArtwork(readerFor(file), file.length);

    expect(artwork?.mime).toBe('image/jpeg');
    expect(Array.from(artwork?.data ?? [])).toEqual(Array.from(JPEG));
  });
});
