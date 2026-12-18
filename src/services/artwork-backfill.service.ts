import {
  songRepository,
  type ArtworkCandidate,
  type StoredAlbumArtwork,
} from '@/data/repositories/song.repository';
import type { ScanProgress } from '@/domain/library/scan-progress';
import {
  EXTRACTION_CONCURRENCY,
  ensureArtworkVariants,
  findStoredArtworkForSong,
  isManagedArtworkUri,
  isUsableArtworkUri,
  resolveAlbumArtwork,
  resolveArtworkUri,
} from '@/services/artwork.service';
import { logError } from '@/services/error-log.service';
import { mapLimit } from '@/utils/async';

/**
 * Barrido de carátulas ausentes (`FASE 5.1`).
 *
 * LÓGICA: las pistas guardadas antes de leer FLAC o arte de carpeta quedaron
 * con `artwork_uri = null` y el escaneo incremental no las vuelve a tocar (su
 * `modification_time` no cambió). Este servicio relee solo esas pistas y les
 * asigna la portada que ahora sí sabemos extraer.
 *
 * - Automático (dentro del escaneo): solo pistas nunca verificadas
 *   (`artwork_checked_at IS NULL`), así corre una vez por pista.
 * - Manual (Ajustes): `force` revisa todas las que siguen sin portada, útil
 *   tras añadir un `cover.jpg` a una carpeta.
 * - Antes de extraer, repara las URIs de portada rotas (archivo borrado, ruta
 *   antigua del caché) y completa los álbumes sin portada o con una URI
 *   inválida desde una pista disponible del mismo álbum. Nunca pisa una
 *   portada válida.
 *
 * La extracción se agrupa por álbum (una por disco) y se sella por grupo, de
 * modo que un barrido interrumpido se reanuda donde quedó.
 */

export type ArtworkBackfillReport = {
  /** Pistas candidatas revisadas en esta pasada. */
  candidates: number;
  /** Pistas a las que se les asignó una portada. */
  resolved: number;
  /** Álbumes que recibieron portada nueva al resolver sus pistas. */
  albums: number;
  /**
   * Álbumes cuya portada se completó o reparó desde una pista del mismo álbum
   * (estaba nula, vacía o apuntaba a un archivo inexistente).
   */
  albumsRepaired: number;
  /** URIs reparadas tras perder el archivo por una limpieza de caché. */
  repaired: number;
  durationMs: number;
};

export type ArtworkBackfillOptions = {
  /** `true` revisa todas las pistas sin portada, no solo las nunca verificadas. */
  force?: boolean;
  onProgress?: (progress: ScanProgress) => void;
};

export type ArtworkRepairReport = {
  /** URIs huérfanas detectadas (caché borrada o archivo persistent perdido). */
  checked: number;
  /** URIs que volvieron a apuntar a un archivo persistente. */
  resolved: number;
};

export type AlbumArtworkRepairReport = {
  /** Álbumes con pistas disponibles revisados. */
  checked: number;
  /** Álbumes cuya portada inválida se sustituyó por una válida. */
  repaired: number;
};

/**
 * Repara las URIs de portada que siguen en SQLite pero cuyo archivo ya no
 * existe, y las que aún apuntan al caché antiguo. `resolveArtworkUri` promueve
 * el archivo del caché al directorio persistente o vuelve a extraerlo del audio.
 * Si no hay forma de recuperarlo, se libera la URI para que un barrido posterior
 * lo intente de nuevo.
 */
export async function repairMissingArtwork(): Promise<ArtworkRepairReport> {
  const stored = await songRepository.getStoredArtworkUris();
  const broken = new Map<string, (typeof stored)[number]>();
  // Deduplica por URI ya verificada, no solo por las rotas: todas las pistas de
  // un álbum comparten la misma portada, así que validar la imagen una vez por
  // URI evita abrir el archivo N veces en cada escaneo.
  const checked = new Set<string>();
  /** Portadas gestionadas y usables a las que les faltan variantes optimizadas. */
  const optimizable: string[] = [];

  for (const row of stored) {
    if (checked.has(row.artworkUri)) {
      continue;
    }
    checked.add(row.artworkUri);
    // Un archivo corrupto también sale negro: se trata como roto para que
    // `resolveArtworkUri` vuelva a extraerlo del audio en esta misma pasada.
    if (!(await isUsableArtworkUri(row.artworkUri))) {
      broken.set(row.artworkUri, row);
    } else if (isManagedArtworkUri(row.artworkUri)) {
      optimizable.push(row.artworkUri);
    }
  }

  // Migración perezosa y acotada: las portadas ya guardadas antes de existir
  // las variantes se optimizan aquí sin releer audio. Es idempotente —cuando la
  // variante existe solo se comprueban dos `exists`— y no bloquea la UI porque
  // el barrido ya corre en segundo plano dentro del escaneo.
  if (optimizable.length > 0) {
    try {
      await mapLimit(optimizable, EXTRACTION_CONCURRENCY, (uri) => ensureArtworkVariants(uri));
    } catch (error) {
      logError('artwork-backfill', 'optimize-variants', error);
    }
  }

  let resolved = 0;
  for (const [oldUri, row] of broken) {
    try {
      const uri = await resolveArtworkUri({
        mediaId: row.mediaId,
        uri: row.uri,
        contentKey: row.contentKey,
      });
      if (!uri || uri === oldUri) {
        await songRepository.clearArtworkUri(oldUri);
        continue;
      }
      await songRepository.replaceArtworkUri(oldUri, uri);
      resolved += 1;
    } catch (error) {
      logError('artwork-backfill', 'repair', error);
    }
  }

  return { checked: broken.size, resolved };
}

/**
 * Repara la portada de los álbumes cuya URI guardada no sirve.
 *
 * LÓGICA: `albums.artwork_uri` puede quedar nula, vacía o apuntar a un archivo
 * borrado/ruta antigua. Ninguna reparación de canciones cubre ese caso cuando
 * la URI del álbum no coincide exactamente con la de una pista. Aquí se valida
 * la URI del álbum y, si no se puede pintar, se sustituye por la primera
 * portada válida de sus pistas. Si no hay ninguna candidata válida no se borra
 * nada: la URI se conserva y se reintenta en la siguiente pasada.
 */
export async function repairAlbumArtwork(
  albumIds?: number[]
): Promise<AlbumArtworkRepairReport> {
  let albums: StoredAlbumArtwork[];
  try {
    albums = await songRepository.getStoredAlbumArtwork();
  } catch (error) {
    logError('artwork-backfill', 'albums-read', error);
    return { checked: 0, repaired: 0 };
  }

  if (albumIds) {
    // La segunda pasada solo necesita revisar los discos que acaban de recibir
    // una portada nueva; validar toda la biblioteca otra vez duplicaría el
    // trabajo de archivo sin aportar nada.
    const wanted = new Set(albumIds);
    albums = albums.filter((album) => wanted.has(album.id));
  }

  const needingArtwork: StoredAlbumArtwork[] = [];
  for (const album of albums) {
    if (album.artworkUri !== null && album.artworkUri !== '') {
      try {
        if (await isUsableArtworkUri(album.artworkUri)) {
          continue;
        }
      } catch {
        // Si no se puede validar, se trata como inválida y se busca reemplazo.
      }
    }
    needingArtwork.push(album);
  }

  if (needingArtwork.length === 0) {
    return { checked: albums.length, repaired: 0 };
  }

  let fallbacks: Map<number, string[]>;
  try {
    fallbacks = await songRepository.getAlbumArtworkFallbacks(
      needingArtwork.map((album) => album.id)
    );
  } catch (error) {
    logError('artwork-backfill', 'albums-fallbacks', error);
    return { checked: albums.length, repaired: 0 };
  }

  let repaired = 0;
  for (const album of needingArtwork) {
    let replacement: string | null = null;
    for (const candidate of fallbacks.get(album.id) ?? []) {
      if (candidate === album.artworkUri) {
        continue;
      }
      try {
        if (await isUsableArtworkUri(candidate)) {
          replacement = candidate;
          break;
        }
      } catch {
        // Una pista ilegible no debe impedir probar la siguiente.
      }
    }
    if (!replacement) {
      continue;
    }
    try {
      repaired += await songRepository.replaceAlbumArtwork(
        album.id,
        album.artworkUri,
        replacement
      );
    } catch (error) {
      logError('artwork-backfill', 'repair-album', error);
    }
  }

  return { checked: albums.length, repaired };
}

export async function runArtworkBackfill(
  options: ArtworkBackfillOptions = {}
): Promise<ArtworkBackfillReport> {
  const startedAt = Date.now();
  const { force = false, onProgress } = options;

  // Primero se reparan las URIs rotas: si no, el backfill no las ve porque no
  // están vacías. Un fallo aquí no impide revisar el resto de la biblioteca.
  let repaired = 0;
  try {
    repaired = (await repairMissingArtwork()).resolved;
  } catch (error) {
    logError('artwork-backfill', 'repair-pass', error);
  }

  // Las pistas pueden tener portada y el álbum no, o el álbum puede conservar
  // una URI no nula pero rota (archivo borrado, ruta antigua). Se repara antes
  // de buscar candidatas para que el trabajo ya hecho no se pierda y para que
  // `applyArtworkBackfill` solo tenga que completar álbumes realmente vacíos.
  let albumsRepaired = 0;
  try {
    albumsRepaired += (await repairAlbumArtwork()).repaired;
  } catch (error) {
    logError('artwork-backfill', 'repair-albums', error);
  }

  const candidates = await songRepository.getArtworkCandidates(force);
  // Las pistas ya selladas no se reextraen, pero pueden conservar una imagen
  // persistida huérfana de una versión anterior del parser. Se recupera solo
  // desde el archivo ya cacheado, sin volver a abrir el audio.
  const recovery = force ? [] : await songRepository.getArtworkRecoveryCandidates();
  const recovered = new Map<number, string>();
  for (const candidate of recovery) {
    try {
      const uri = await findStoredArtworkForSong(candidate);
      if (!uri) {
        continue;
      }
      recovered.set(candidate.id, uri);
      try {
        await ensureArtworkVariants(uri);
      } catch (error) {
        logError('artwork-backfill', 'recover-variants', error);
      }
    } catch (error) {
      logError('artwork-backfill', 'recover-stored', error);
    }
  }

  if (candidates.length === 0 && recovered.size === 0) {
    return {
      candidates: candidates.length + recovery.length,
      resolved: 0,
      albums: 0,
      albumsRepaired,
      repaired,
      durationMs: Date.now() - startedAt,
    };
  }

  // Agrupa por álbum: una extracción por disco cubre a todas sus pistas.
  const groups = new Map<number, ArtworkCandidate[]>();
  for (const candidate of candidates) {
    const bucket = groups.get(candidate.albumId);
    if (bucket) {
      bucket.push(candidate);
    } else {
      groups.set(candidate.albumId, [candidate]);
    }
  }
  const entries = [...groups.values()];

  let processed = 0;
  const emit = (): void => {
    onProgress?.({ phase: 'backfill', processed, total: entries.length });
  };
  emit();

  const uris = await mapLimit(entries, EXTRACTION_CONCURRENCY, async (group) => {
    const uri = await resolveAlbumArtwork(group);
    processed += 1;
    emit();
    return uri;
  });

  const checkedAt = Date.now();
  let resolved = 0;
  let albums = 0;
  const albumsWithArtwork: number[] = [];

  for (const candidate of recovery) {
    const artwork = recovered.get(candidate.id);
    if (!artwork) {
      continue;
    }
    try {
      await songRepository.applyArtworkBackfill({
        songIds: [candidate.id],
        albumId: candidate.albumId,
        artwork,
        checkedAt,
      });
      resolved += 1;
      albumsWithArtwork.push(candidate.albumId);
    } catch (error) {
      logError('artwork-backfill', 'recover-persist', error);
    }
  }

  for (let index = 0; index < entries.length; index++) {
    const group = entries[index];
    const artwork = uris[index];
    try {
      await songRepository.applyArtworkBackfill({
        songIds: group.map((candidate) => candidate.id),
        albumId: group[0].albumId,
        artwork,
        checkedAt,
      });
    } catch (error) {
      // Un fallo al persistir un grupo no debe abortar el resto del barrido.
      logError('artwork-backfill', 'persist', error);
      continue;
    }
    if (artwork) {
      resolved += group.length;
      albums += 1;
      albumsWithArtwork.push(group[0].albumId);
    }
  }

  // Segunda pasada acotada: las pistas que acaban de recibir portada permiten
  // reparar la URI rota de su álbum, que la primera pasada no pudo completar.
  if (albumsWithArtwork.length > 0) {
    try {
      albumsRepaired += (await repairAlbumArtwork(albumsWithArtwork)).repaired;
    } catch (error) {
      logError('artwork-backfill', 'repair-albums-after', error);
    }
  }

  return {
    candidates: candidates.length + recovery.length,
    resolved,
    albums,
    albumsRepaired,
    repaired,
    durationMs: Date.now() - startedAt,
  };
}
