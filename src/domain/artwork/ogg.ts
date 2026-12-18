import {
  ascii,
  sniffArtwork,
  u32le,
  type AsyncByteReader,
  type EmbeddedArtwork,
} from '@/domain/artwork/bytes';
import { decodeBase64, parseFlacPicture } from '@/domain/artwork/flac';
import { decodeUtf8 } from '@/domain/metadata';

/**
 * Parser de carátulas embebidas en contenedores Ogg (Opus/Vorbis).
 *
 * LÓGICA: la portada vive en los Vorbis comments del paquete de cabecera de
 * comentarios (el segundo paquete lógico). En Ogg Opus ese paquete empieza por
 * "OpusTags"; en Ogg Vorbis por "\x03vorbis". Los comentarios usan el mismo
 * formato que FLAC (vendor + entradas `CLAVE=valor` en little-endian) y la
 * portada se guarda como `METADATA_BLOCK_PICTURE` en base64 (bloque PICTURE).
 *
 * Se recorren las páginas Ogg reensamblando paquetes por la tabla de segmentos,
 * pero solo se materializa el paquete de comentarios: el resto se descarta para
 * no cargar el audio. La lectura se acota por páginas y tamaño.
 */

const OGG_SIGNATURE = 'OggS';
const OGG_HEADER_BYTES = 27;
const MAX_PAGES = 64;
/** Techo de seguridad para un paquete de comentarios con portada embebida. */
const MAX_COMMENT_PACKET_BYTES = 12 * 1024 * 1024;

type OggPage = {
  headerType: number;
  segmentCount: number;
  bodySize: number;
  nextOffset: number;
};

type PacketChunk = {
  data: Uint8Array;
  complete: boolean;
};

function isCommentPacket(packet: Uint8Array): boolean {
  if (packet.length >= 8 && ascii(packet, 0, 8) === 'OpusTags') {
    return true;
  }
  return packet.length >= 7 && packet[0] === 0x03 && ascii(packet, 1, 6) === 'vorbis';
}

async function readPage(
  read: AsyncByteReader,
  offset: number,
  fileSize: number
): Promise<OggPage | null> {
  if (offset + OGG_HEADER_BYTES > fileSize) {
    return null;
  }
  const header = await read(offset, OGG_HEADER_BYTES);
  if (!header || header.length < OGG_HEADER_BYTES || ascii(header, 0, 4) !== OGG_SIGNATURE) {
    return null;
  }
  const segmentCount = header[26];
  const tableStart = offset + OGG_HEADER_BYTES;
  if (tableStart + segmentCount > fileSize) {
    return null;
  }
  const table = segmentCount > 0 ? await read(tableStart, segmentCount) : new Uint8Array(0);
  if (!table || table.length < segmentCount) {
    return null;
  }
  let bodySize = 0;
  for (let index = 0; index < segmentCount; index++) {
    bodySize += table[index];
  }
  const bodyStart = tableStart + segmentCount;
  const nextOffset = bodyStart + bodySize;
  if (nextOffset > fileSize) {
    return null;
  }
  return { headerType: header[5], segmentCount, bodySize, nextOffset };
}

async function readPagePackets(
  read: AsyncByteReader,
  offset: number,
  page: OggPage
): Promise<PacketChunk[] | null> {
  const table = await read(offset + OGG_HEADER_BYTES, page.segmentCount);
  if (!table || table.length < page.segmentCount) {
    return null;
  }
  const bodyStart = offset + OGG_HEADER_BYTES + page.segmentCount;
  const body = page.bodySize > 0 ? await read(bodyStart, page.bodySize) : new Uint8Array(0);
  if (!body || body.length < page.bodySize) {
    return null;
  }

  const packets: PacketChunk[] = [];
  let cursor = 0;
  let segmentStart = 0;
  for (let index = 0; index < page.segmentCount; index++) {
    const size = table[index];
    if (cursor + size > body.length) {
      return null;
    }
    cursor += size;
    // Un segmento < 255 cierra el paquete; 255 indica continuación.
    if (size < 255) {
      packets.push({ data: body.slice(segmentStart, cursor), complete: true });
      segmentStart = cursor;
    }
  }
  if (segmentStart < cursor) {
    packets.push({ data: body.slice(segmentStart, cursor), complete: false });
  }
  return packets;
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function readOggCommentPacket(
  read: AsyncByteReader,
  fileSize: number
): Promise<Uint8Array | null> {
  const signature = await read(0, 4);
  if (!signature || signature.length < 4 || ascii(signature, 0, 4) !== OGG_SIGNATURE) {
    return null;
  }

  let offset = 0;
  let packetIndex = 0;
  let pending: Uint8Array[] = [];
  let pendingSize = 0;

  for (let pageIndex = 0; pageIndex < MAX_PAGES && offset < fileSize; pageIndex++) {
    const page = await readPage(read, offset, fileSize);
    if (!page) {
      return null;
    }

    // Continuación de un paquete empezado en la página anterior.
    const continued = (page.headerType & 0x01) !== 0;
    if (!continued) {
      pending = [];
      pendingSize = 0;
    }

    const packets = await readPagePackets(read, offset, page);
    if (!packets) {
      return null;
    }

    for (let index = 0; index < packets.length; index++) {
      const chunk = packets[index];
      const continuesPrevious = continued && index === 0 && pending.length > 0;
      if (chunk.complete) {
        const packet = continuesPrevious ? concatChunks([...pending, chunk.data]) : chunk.data;
        pending = [];
        pendingSize = 0;
        packetIndex += 1;
        if (isCommentPacket(packet)) {
          return packet;
        }
        // En Opus/Vorbis el comentario es el segundo paquete; si ya pasamos,
        // no hay portada que buscar.
        if (packetIndex >= 2) {
          return null;
        }
      } else {
        const nextSize = pendingSize + chunk.data.length;
        if (nextSize > MAX_COMMENT_PACKET_BYTES) {
          return null;
        }
        pending = continuesPrevious ? [...pending, chunk.data] : [chunk.data];
        pendingSize = nextSize;
      }
    }

    offset = page.nextOffset;
  }

  return null;
}

type CommentEntry = { key: string; value: string };

function parseVorbisComments(packet: Uint8Array): CommentEntry[] {
  // OpusTags: "OpusTags"(8) + vendor len + vendor + count + entries
  // Vorbis:  0x03 + "vorbis"(6) + vendor len + vendor + count + entries
  let offset = -1;
  if (packet.length >= 8 && ascii(packet, 0, 8) === 'OpusTags') {
    offset = 8;
  } else if (packet.length >= 7 && packet[0] === 0x03 && ascii(packet, 1, 6) === 'vorbis') {
    offset = 7;
  } else {
    return [];
  }

  if (offset + 4 > packet.length) {
    return [];
  }
  const vendorLength = u32le(packet, offset);
  offset += 4 + vendorLength;
  if (offset + 4 > packet.length) {
    return [];
  }
  const count = u32le(packet, offset);
  offset += 4;

  const entries: CommentEntry[] = [];
  for (let index = 0; index < count && offset + 4 <= packet.length; index++) {
    const length = u32le(packet, offset);
    offset += 4;
    if (length < 0 || offset + length > packet.length) {
      break;
    }
    const raw = decodeUtf8(packet, offset, offset + length);
    offset += length;
    const separator = raw.indexOf('=');
    if (separator <= 0) {
      continue;
    }
    entries.push({
      key: raw.slice(0, separator).toUpperCase(),
      value: raw.slice(separator + 1),
    });
  }
  return entries;
}

function artworkFromCommentPicture(value: string): {
  artwork: EmbeddedArtwork;
  pictureType: number;
} | null {
  const decoded = decodeBase64(value.trim());
  if (!decoded) {
    return null;
  }
  const picture = parseFlacPicture(decoded);
  if (!picture) {
    return null;
  }
  const artwork = sniffArtwork(picture.data);
  if (!artwork) {
    return null;
  }
  return { artwork, pictureType: picture.pictureType };
}

/**
 * Extrae la portada embebida de un archivo Ogg (Opus/Vorbis).
 *
 * Soporta `METADATA_BLOCK_PICTURE` (FLAC picture block en base64, convención
 * moderna) y `COVERART` (imagen cruda en base64, convención legacy de algunos
 * tagueadores). Devuelve `null` si no es Ogg, no trae comentarios o no contiene
 * una imagen reconocible.
 */
export async function extractOggArtwork(
  read: AsyncByteReader,
  fileSize: number
): Promise<EmbeddedArtwork | null> {
  const packet = await readOggCommentPacket(read, fileSize);
  if (!packet) {
    return null;
  }

  let anyArtwork: EmbeddedArtwork | null = null;
  let coverArtFallback: EmbeddedArtwork | null = null;

  for (const entry of parseVorbisComments(packet)) {
    if (entry.key === 'METADATA_BLOCK_PICTURE') {
      const result = artworkFromCommentPicture(entry.value);
      if (!result) {
        continue;
      }
      // Prefiere la portada frontal (tipo 3), igual que FLAC.
      if (result.pictureType === 3) {
        return result.artwork;
      }
      anyArtwork = anyArtwork ?? result.artwork;
      continue;
    }

    // COVERART (legacy): base64 de la imagen cruda, no un bloque PICTURE.
    // Se guarda como respaldo por si no aparece METADATA_BLOCK_PICTURE válido.
    if (entry.key === 'COVERART' && !coverArtFallback) {
      const decoded = decodeBase64(valueToBase64Bytes(entry.value));
      if (!decoded) {
        continue;
      }
      const artwork = sniffArtwork(decoded);
      if (artwork) {
        coverArtFallback = artwork;
      }
    }
  }

  return anyArtwork ?? coverArtFallback;
}

function valueToBase64Bytes(value: string): string {
  // Algunos tagueadores guardan base64 con espacios/saltos; decodeBase64 ya
  // limpia, pero normalizamos acá para dejar la intención explícita.
  return value.trim();
}
