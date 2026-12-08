import {
  audiobookRepository,
  type AudiobookArtworkChapter,
  type AudiobookArtworkTarget,
} from '@/data/repositories/audiobook.repository';
import { needsArtworkRepair, resolveArtworkUri } from '@/services/artwork.service';
import { logError } from '@/services/error-log.service';
import { mapLimit } from '@/utils/async';

/**
 * Reconciliación de la portada de cada audiolibro.
 *
 * LÓGICA: el escaneo resuelve las carátulas por álbum/carpeta y las propaga a
 * todas las pistas del grupo. En audiolibros eso mezcla libros distintos que
 * comparten carpeta o carecen de etiqueta de álbum. Este servicio decide la
 * portada de cada libro usando SOLO la evidencia de sus propios capítulos:
 *
 * 1. Arte embebido del propio archivo (o su copia persistente, indexada por la
 *    huella de contenido). Nunca se lee `songs.artwork_uri`, porque puede ser
 *    una portada prestada por el agrupamiento de álbum.
 * 2. Arte de carpeta solo si esa carpeta pertenece a un único libro. Si varios
 *    libros comparten directorio, se prefiere dejarlos sin portada antes que
 *    mostrar la imagen de otro libro.
 *
 * El resultado se guarda en `audiobooks.artwork_uri` y se replica en las
 * pistas del libro para que lista, detalle y reproducción coincidan. Los
 * libros con portada manual (`artwork_manual = 1`) nunca se tocan. El sello
 * `artwork_checked_at` evita reextraer portadas de libros sin cambios.
 */

/** Capítulos que se prueban por libro antes de aceptar que no hay portada. */
export const AUDIOBOOK_ARTWORK_ATTEMPTS = 5;

/** Libros analizados en paralelo; la persistencia se hace en serie. */
const AUDIOBOOK_ARTWORK_CONCURRENCY = 2;

export type AudiobookArtworkReport = {
  /** Libros que necesitaban revalidación. */
  targeted: number;
  /** Libros cuya URI de portada cambió. */
  updated: number;
  /** Libros a los que se les retiró una portada compartida/ajena. */
  cleared: number;
  /** Libros revisados sin cambios. */
  unchanged: number;
  durationMs: number;
};

export type ReconcileAudiobookArtworkOptions = {
  /** Pistas que cambiaron en el escaneo; sus libros se revalidan. */
  dirtyMediaIds?: readonly string[];
  /** Revisa todos los libros no manuales, aunque ya estén sellados. */
  force?: boolean;
};

function sharedFolderMap(
  targets: readonly AudiobookArtworkTarget[]
): Map<string, Set<number>> {
  const folders = new Map<string, Set<number>>();
  for (const target of targets) {
    for (const chapter of target.chapters) {
      if (!chapter.folder) {
        continue;
      }
      const bucket = folders.get(chapter.folder);
      if (bucket) {
        bucket.add(target.id);
      } else {
        folders.set(chapter.folder, new Set([target.id]));
      }
    }
  }
  return folders;
}

function artworkUriCounts(targets: readonly AudiobookArtworkTarget[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const target of targets) {
    if (!target.artwork) {
      continue;
    }
    counts.set(target.artwork, (counts.get(target.artwork) ?? 0) + 1);
  }
  return counts;
}

function needsRepair(uri: string | null): boolean {
  if (!uri) {
    return false;
  }
  try {
    return needsArtworkRepair(uri);
  } catch {
    return false;
  }
}

/**
 * Resuelve la portada de un libro probando sus primeros capítulos.
 *
 * PRIORIDAD: arte propio del archivo; luego arte de carpeta si el directorio
 * no está compartido con otro libro. El arte embebido se cachea por huella de
 * contenido, así que dos libros distintos nunca comparten archivo de portada
 * aunque tengan el mismo autor o carpeta.
 */
async function resolveBookArtwork(
  target: AudiobookArtworkTarget,
  folders: Map<string, Set<number>>
): Promise<string | null> {
  const chapters: AudiobookArtworkChapter[] = target.chapters.slice(
    0,
    AUDIOBOOK_ARTWORK_ATTEMPTS
  );
  for (const chapter of chapters) {
    const folderOwners = chapter.folder ? folders.get(chapter.folder)?.size ?? 0 : 0;
    const folderArtwork = folderOwners <= 1;
    try {
      const uri = await resolveArtworkUri(
        {
          mediaId: chapter.mediaId,
          uri: chapter.uri,
          contentKey: chapter.contentKey,
        },
        { folderArtwork }
      );
      if (uri) {
        return uri;
      }
    } catch (error) {
      logError('audiobook-artwork', 'resolve-chapter', error);
    }
  }
  return null;
}

export async function reconcileAudiobookArtwork(
  options: ReconcileAudiobookArtworkOptions = {}
): Promise<AudiobookArtworkReport> {
  const startedAt = Date.now();
  const { dirtyMediaIds = [], force = false } = options;

  if (dirtyMediaIds.length > 0) {
    try {
      await audiobookRepository.markArtworkDirtyByMediaIds(dirtyMediaIds);
    } catch (error) {
      logError('audiobook-artwork', 'mark-dirty', error);
    }
  }

  const targets = await audiobookRepository.listArtworkTargets();
  if (targets.length === 0) {
    return {
      targeted: 0,
      updated: 0,
      cleared: 0,
      unchanged: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  const folders = sharedFolderMap(targets);
  const artworkCounts = artworkUriCounts(targets);
  const isShared = (uri: string | null): boolean =>
    uri !== null && (artworkCounts.get(uri) ?? 0) > 1;

  const pending = targets.filter(
    (target) =>
      !target.artworkManual &&
      (force ||
        target.artworkCheckedAt === null ||
        isShared(target.artwork) ||
        needsRepair(target.artwork))
  );

  // Resolver puede leer varios archivos: se hace con concurrencia acotada.
  const resolutions = await mapLimit(
    pending,
    AUDIOBOOK_ARTWORK_CONCURRENCY,
    async (target) => {
      try {
        return { target, artwork: await resolveBookArtwork(target, folders) };
      } catch (error) {
        logError('audiobook-artwork', 'resolve-book', error);
        return null;
      }
    }
  );

  let updated = 0;
  let cleared = 0;
  let unchanged = 0;
  const checkedAt = Date.now();

  // Escritura secuencial: SQLite no admite transacciones concurrentes.
  for (const resolution of resolutions) {
    if (!resolution) {
      continue;
    }
    const { target, artwork } = resolution;
    try {
      await audiobookRepository.applyArtwork(target.id, artwork, checkedAt);
      if (artwork === target.artwork) {
        unchanged += 1;
      } else if (artwork === null) {
        cleared += 1;
      } else {
        updated += 1;
      }
    } catch (error) {
      logError('audiobook-artwork', 'persist', error);
    }
  }

  return {
    targeted: pending.length,
    updated,
    cleared,
    unchanged,
    durationMs: Date.now() - startedAt,
  };
}
