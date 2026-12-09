/**
 * Diferencia entre la mediateca del dispositivo y la copia en SQLite.
 *
 * LÓGICA: el escaneo incremental (`M-04`) evita releer etiquetas y portadas
 * de todas las pistas cuando solo cambió una parte de la biblioteca. La
 * decisión es pura (sin I/O) para poder probarla con bibliotecas grandes:
 *
 * - `added`: pistas nuevas o guardadas como no disponibles que reaparecen.
 *   Se releen y se reactivan conservando favoritos, historial y playlists.
 * - `updated`: pistas cuyo `modificationTime` cambió (o cuya fecha aún no se
 *   había guardado tras la migración). Si el proveedor omite la fecha de una
 *   pista concreta, solo esa pista se relee: no se degrada toda la biblioteca.
 * - `unchanged`: pistas con la misma fecha y el mismo nombre; no se vuelven a
 *   leer.
 * - `missing`: pistas guardadas que la mediateca ya no anuncia. No se borran:
 *   se marcan como no disponibles para conservar los datos del usuario.
 *
 * `mode` cae a `full` (solo informativo, para el resumen) cuando el proveedor
 * no expone `modificationTime` (`null` o `0`) en alguna pista; la decisión de
 * releer se toma pista por pista.
 */

/** Pista tal como la anuncia la consulta liviana de la mediateca. */
export type DeviceTrack = {
  mediaId: string;
  /** Última modificación en milisegundos; `null` si el proveedor no la da. */
  modificationTime: number | null;
  /** Nombre del asset (barato de obtener en `exeForMetadata`). */
  filename?: string | null;
  /** Duración en milisegundos, para detectar renombrados con el mismo id. */
  durationMs?: number;
};

/** Pista tal como está guardada en SQLite. */
export type StoredTrack = {
  mediaId: string;
  modificationTime: number | null;
  isAvailable: boolean;
  /** URI reproducible; se compara con el archivo real para detectar movimientos. */
  uri?: string;
  filename?: string | null;
  /** Último segmento de carpeta, para el apareamiento de reubicaciones. */
  folder?: string | null;
  durationMs?: number;
  artworkUri?: string | null;
  contentKey?: string | null;
};

export type ScanMode = 'incremental' | 'full';

export type ScanDiff = {
  mode: ScanMode;
  added: string[];
  updated: string[];
  unchanged: string[];
  missing: string[];
};

/** `true` si la fecha de modificación sirve para comparar (no nula ni vacía). */
function hasUsableModificationTime(value: number | null | undefined): value is number {
  return typeof value === 'number' && value > 0;
}

/**
 * Normaliza el nombre para comparar.
 *
 * LÓGICA: la mediateca entrega `displayName` con su grafía original, mientras
 * que la ruta guardada se deduce con `filenameFromUri`, que la pasa a
 * minúsculas. Sin normalizar ambos lados, cualquier pista con mayúsculas se
 * marcaría como renombrada en cada escaneo y se releería toda la biblioteca.
 */
function normalizeFilename(name: string | null | undefined): string | null {
  return name ? name.toLowerCase() : null;
}

/** `true` si todas las pistas traen una fecha de modificación utilizable. */
export function supportsIncrementalScan(tracks: Iterable<DeviceTrack>): boolean {
  for (const track of tracks) {
    if (!hasUsableModificationTime(track.modificationTime)) {
      return false;
    }
  }
  return true;
}

/** Deduplica por `mediaId` conservando el orden de la mediateca. */
function uniqueTracks(device: readonly DeviceTrack[]): DeviceTrack[] {
  const byId = new Map<string, DeviceTrack>();
  for (const track of device) {
    if (!byId.has(track.mediaId)) {
      byId.set(track.mediaId, track);
    }
  }
  return [...byId.values()];
}

export function diffScan(
  device: readonly DeviceTrack[],
  stored: readonly StoredTrack[]
): ScanDiff {
  const tracks = uniqueTracks(device);
  const mode: ScanMode = supportsIncrementalScan(tracks) ? 'incremental' : 'full';
  const storedById = new Map(stored.map((track) => [track.mediaId, track]));

  const added: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];

  for (const track of tracks) {
    const previous = storedById.get(track.mediaId);
    if (!previous || !previous.isAvailable) {
      // Nueva o reaparecida: hay que releerla para refrescar metadatos.
      added.push(track.mediaId);
      continue;
    }
    // Sin fecha comparable en algún lado (BD migrada o proveedor que la omite):
    // se relee SOLO esta pista. Antes, una sola pista sin fecha degradaba toda
    // la biblioteca a `full` y se releía todo en cada arranque.
    if (
      !hasUsableModificationTime(track.modificationTime) ||
      !hasUsableModificationTime(previous.modificationTime)
    ) {
      updated.push(track.mediaId);
      continue;
    }
    if (previous.modificationTime !== track.modificationTime) {
      updated.push(track.mediaId);
      continue;
    }
    // Un renombrado con el mismo `mediaId` NO cambia la fecha de modificación.
    // Comparar el nombre que da la mediateca permite refrescar la URI sin
    // leer el archivo de todas las pistas en cada arranque. Ambos lados se
    // normalizan: el guardado ya viene en minúsculas desde `filenameFromUri`.
    const deviceFilename = normalizeFilename(track.filename);
    const storedFilename = normalizeFilename(previous.filename);
    if (deviceFilename && storedFilename && deviceFilename !== storedFilename) {
      updated.push(track.mediaId);
      continue;
    }
    unchanged.push(track.mediaId);
  }

  const deviceIds = new Set(tracks.map((track) => track.mediaId));
  const missing = stored
    .filter((track) => track.isAvailable && !deviceIds.has(track.mediaId))
    .map((track) => track.mediaId);

  return { mode, added, updated, unchanged, missing };
}
