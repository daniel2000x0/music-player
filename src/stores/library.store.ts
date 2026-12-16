import { create } from 'zustand';

import { albumRepository } from '@/data/repositories/album.repository';
import { artistRepository } from '@/data/repositories/artist.repository';
import { audiobookRepository } from '@/data/repositories/audiobook.repository';
import { favoriteRepository } from '@/data/repositories/favorite.repository';
import { historyRepository } from '@/data/repositories/history.repository';
import { maintenanceRepository } from '@/data/repositories/maintenance.repository';
import { playlistRepository } from '@/data/repositories/playlist.repository';
import { songRepository } from '@/data/repositories/song.repository';
import {
  resolveSongsByIds,
  songsOfAlbum,
  songsOfArtist,
} from '@/domain/library/selection';
import { buildAudiobooks } from '@/domain/library/audiobook-library';
import type { DeviceTrack } from '@/domain/library/scan-diff';
import type { ScanProgress } from '@/domain/library/scan-progress';
import { scanReportHasChanges, type ScanReport } from '@/domain/library/scan-report';
import { tr } from '@/i18n';
import { getCurrentLanguage } from '@/i18n/current-language';
import { migrateLegacyLibrary } from '@/services/legacy-migration.service';
import { logError } from '@/services/error-log.service';
import { runArtworkBackfill, type ArtworkBackfillReport } from '@/services/artwork-backfill.service';
import { reconcileAudiobookArtwork } from '@/services/audiobook-artwork.service';
import { ingestNewDeviceTracks, runLibraryScan } from '@/services/library-scan.service';
import type { MediaChangeHints } from '@/services/media-library-observer.service';
import {
  deleteDeviceAssets,
  enumerateNewDeviceAudioSince,
  getAudioCreationWatermark,
  hasAudioPermission,
  requestAudioAccess,
  type DeleteDeviceAssetsResult,
} from '@/services/media.service';
import { setPermissionSnapshot } from '@/services/capabilities';
import { useNoticeStore } from '@/stores/notice.store';
import { useSettingsStore } from '@/stores/settings.store';
import type { Audiobook, AudiobookProgress } from '@/types/audiobook';
import type { Playlist } from '@/types/playlist';
import type { Album, Artist, Song } from '@/types/song';

type LibraryState = {
  songs: Song[];
  artists: Artist[];
  albums: Album[];
  audiobooks: Audiobook[];
  playlists: Playlist[];
  favoriteIds: number[];
  recentIds: number[];
  /** Pistas quitadas de la biblioteca sin borrar el archivo (`FASE 5.2`). */
  hiddenCount: number;
  hasPermission: boolean;
  isLoading: boolean;
  isScanning: boolean;
  /** Sincronización automática en segundo plano (sin spinners de usuario). */
  isSyncing: boolean;
  /** Barrido manual de carátulas ausentes en curso. */
  isBackfilling: boolean;
  /** Progreso del escaneo en curso; `null` cuando no hay ninguno. */
  scanProgress: ScanProgress | null;
  /** Resumen del último escaneo terminado en esta sesión. */
  lastScanReport: ScanReport | null;
  hydrated: boolean;
  error: string | null;

  hydrate: () => Promise<void>;
  refresh: () => Promise<void>;
  /**
   * Sincroniza el observador; sin pistas usa el escaneo completo de siempre.
   * Acepta `null` porque `consumePending()` lo devuelve cuando no hay nada
   * pendiente: normalizarlo aquí evita leer `insertedIds` de `null`.
   */
  sync: (hints?: MediaChangeHints | null) => Promise<void>;
  /**
   * Ejecuta (o comparte) el pipeline de escaneo; `null` si la mediateca falló.
   * En modo `silent` solo publica progreso cuando hay trabajo real, para que un
   * arranque sin cambios no muestre el banner.
   */
  scanOnce: (options?: { silent?: boolean }) => Promise<ScanReport | null>;
  /** Relee la portada de las canciones que no la muestran (`FASE 5.1`). */
  backfillArtwork: () => Promise<ArtworkBackfillReport>;
  requestAccess: () => Promise<void>;
  toggleFavorite: (songId: number) => Promise<void>;
  isFavorite: (songId: number) => boolean;
  createPlaylist: (name: string) => Promise<Playlist>;
  renamePlaylist: (id: number, name: string) => Promise<void>;
  deletePlaylist: (id: number) => Promise<void>;
  addToPlaylist: (playlistId: number, songId: number) => Promise<void>;
  removeFromPlaylist: (playlistId: number, songId: number) => Promise<void>;
  movePlaylistSong: (playlistId: number, songId: number, direction: 'up' | 'down') => Promise<void>;
  clearHistory: () => Promise<void>;
  clearAdministrativeData: () => Promise<void>;
  /** Marca/desmarca canciones como audiolibro (decisión manual del usuario). */
  setAudiobook: (songIds: number[], isAudiobook: boolean) => Promise<void>;
  /** Vuelve a ejecutar la detección conservando las decisiones manuales. */
  reevaluateAudiobooks: () => Promise<void>;
  /** Edita título, autor, narrador o serie de un libro. */
  updateAudiobookMetadata: (
    id: number,
    patch: { title?: string; author?: string; narrator?: string | null; series?: string | null }
  ) => Promise<void>;
  /** Refleja en memoria el progreso recién guardado (sin releer SQLite). */
  recordAudiobookProgress: (progress: AudiobookProgress) => void;
  /** Corrige título, artista y álbum de una pista (`FASE 5.2`). */
  updateSongMetadata: (
    songId: number,
    patch: { title?: string; artist?: string; album?: string }
  ) => Promise<void>;
  /** Renombra un álbum completo (aplica a todas sus pistas). */
  renameAlbum: (albumId: number, title: string) => Promise<void>;
  /** Quita pistas de la biblioteca sin borrar el archivo del dispositivo. */
  removeSongs: (songIds: number[]) => Promise<void>;
  /** Borra los archivos del dispositivo y las quita de la biblioteca. */
  deleteSongsFromDevice: (songIds: number[]) => Promise<DeleteDeviceAssetsResult>;
  /** Recupera las pistas quitadas (limpia el olvido y reescanea). */
  restoreHiddenSongs: () => Promise<void>;
  getSongById: (id: number) => Song | undefined;
  getSongByIdOrMedia: (id: number | string) => Song | undefined;
  getSongsByIds: (ids: number[]) => Song[];
  getSongsByAlbum: (albumId: number) => Song[];
  getSongsByArtist: (artistName: string) => Song[];
  recordPlayLocal: (songId: number, playedAt: number) => void;
};

let hydratePromise: Promise<void> | null = null;

/**
 * Traduce la pista del observador a pistas candidatas a hidratar.
 *
 * iOS entrega ids directos; Android solo avisa, entonces se consulta lo creado
 * desde la última enumeración completa. Sin marca de agua devuelve `null` para
 * que el store use el pipeline completo.
 */
async function collectFastPathTracks(insertedIds: string[]): Promise<DeviceTrack[] | null> {
  if (insertedIds.length > 0) {
    return insertedIds.map((mediaId) => ({ mediaId, modificationTime: null }));
  }
  const since = getAudioCreationWatermark();
  if (since === null) {
    return null;
  }
  return enumerateNewDeviceAudioSince(since);
}

async function loadLocal(): Promise<
  Pick<
    LibraryState,
    | 'songs'
    | 'artists'
    | 'albums'
    | 'audiobooks'
    | 'playlists'
    | 'favoriteIds'
    | 'recentIds'
    | 'hiddenCount'
  >
> {
  const [songs, artists, albums, playlists, favoriteIds, recent, hiddenCount, bookRecords, bookProgress] =
    await Promise.all([
      songRepository.getAll(),
      artistRepository.getAll(),
      albumRepository.getAll(),
      playlistRepository.getAll(),
      favoriteRepository.getIds(),
      historyRepository.getRecent(50),
      songRepository.countIgnored(),
      audiobookRepository.getAll(),
      audiobookRepository.getProgressAll(),
    ]);
  const availableSongIds = new Set(songs.map((song) => song.id));
  return {
    songs,
    artists,
    albums,
    audiobooks: buildAudiobooks(bookRecords, songs, bookProgress),
    playlists: playlists.map((playlist) => ({
      ...playlist,
      songIds: playlist.songIds.filter((id) => availableSongIds.has(id)),
    })),
    favoriteIds: favoriteIds.filter((id) => availableSongIds.has(id)),
    recentIds: recent.map((entry) => entry.songId).filter((id) => availableSongIds.has(id)),
    hiddenCount,
  };
}

/**
 * Recarga lo que cambia al editar o borrar pistas (`FASE 5.2`): la lista de
 * canciones y los agregados derivados (álbumes, artistas y libros). No recarga
 * playlists ni historial, que no dependen de los metadatos.
 */
async function reloadAfterEdit(): Promise<
  Pick<LibraryState, 'songs' | 'albums' | 'artists' | 'audiobooks'>
> {
  const [songs, albums, artists, bookRecords, bookProgress] = await Promise.all([
    songRepository.getAll(),
    albumRepository.getAll(),
    artistRepository.getAll(),
    audiobookRepository.getAll(),
    audiobookRepository.getProgressAll(),
  ]);
  return {
    songs,
    albums,
    artists,
    audiobooks: buildAudiobooks(bookRecords, songs, bookProgress),
  };
}

let scanPromise: Promise<ScanReport | null> | null = null;

/** Fases que implican trabajo real sobre la biblioteca guardada. */
const WORK_PHASES: ReadonlySet<ScanProgress['phase']> = new Set([
  'hydrate',
  'persist',
  'prune',
  'backfill',
]);

/**
 * `true` solo cuando la fase tiene elementos pendientes.
 *
 * LÓGICA: una sincronización silenciosa emite `enumerate`/`diff`/`done` y un
 * `hydrate` con `total = 0` aunque no haya nada que hacer. Publicar eso enciende
 * el banner con «Leyendo metadatos (0 de 0)». En modo silencioso solo se pinta
 * el progreso de fases con trabajo real y conteo positivo.
 */
function hasRealScanWork(progress: ScanProgress): boolean {
  return WORK_PHASES.has(progress.phase) && progress.total > 0;
}

/** Publica un fallo en el canal de avisos en vez de dejarlo solo en logs. */
function notifyFailure(
  code: string,
  title: string,
  message: string,
  onRetry?: () => void
): void {
  useNoticeStore.getState().push({
    code,
    severity: 'error',
    title,
    message,
    action: onRetry ? { label: 'Reintentar', onPress: onRetry } : undefined,
  });
}

function clearNotice(code: string): void {
  useNoticeStore.getState().dismiss(code);
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  songs: [],
  artists: [],
  albums: [],
  audiobooks: [],
  playlists: [],
  favoriteIds: [],
  recentIds: [],
  hiddenCount: 0,
  hasPermission: false,
  isLoading: true,
  isScanning: false,
  isSyncing: false,
  isBackfilling: false,
  scanProgress: null,
  lastScanReport: null,
  hydrated: false,
  error: null,

  hydrate: async () => {
    if (get().hydrated) {
      return;
    }
    if (hydratePromise) {
      return hydratePromise;
    }
    hydratePromise = (async () => {
      try {
        // La BD persistida carga primero: la biblioteca de la sesión
        // anterior aparece al instante, sin esperar el escaneo del
        // dispositivo (consulta de mediateca + portadas + upsert).
        const [granted, loaded] = await Promise.all([hasAudioPermission(), loadLocal()]);
        let local = loaded;
        // Actualización desde la versión anterior: había pistas marcadas como
        // audiolibro pero aún no existían libros. Se materializan una vez con
        // la misma regla de agrupación; es idempotente.
        if (
          granted &&
          local.audiobooks.length === 0 &&
          local.songs.some((song) => song.isAudiobook)
        ) {
          try {
            await audiobookRepository.rebuild();
            local = await loadLocal();
          } catch (error) {
            logError('library-store', 'rebuild-audiobooks', error);
          }
        }
        setPermissionSnapshot({ mediaLibrary: granted });
        // Primera ejecución (BD vacía): no hay nada persistido que mostrar,
        // se mantiene el loader hasta que la sincronización inicial termine
        // (`sync` baja `isLoading` al finalizar).
        const keepLoading = granted && local.songs.length === 0;
        set({
          ...local,
          hasPermission: granted,
          hydrated: true,
          isLoading: keepLoading,
          error: null,
        });
        // Sincronización silenciosa en segundo plano: no activa `isScanning`,
        // así el botón y el pull-to-refresh no giran durante el arranque.
        if (granted) {
          void get().sync();
        }
      } catch (error) {
        logError('library-store', 'hydrate', error);
        const language = getCurrentLanguage();
        notifyFailure(
          'library.load-failed',
          tr(language, 'No se pudo cargar la biblioteca'),
          tr(language, 'La copia local no está disponible. Reintenta en unos segundos.'),
          () => void get().refresh()
        );
        set({
          error:
            error instanceof Error
              ? error.message
              : tr(language, 'No se pudo cargar la biblioteca'),
          hydrated: true,
          isLoading: false,
        });
      } finally {
        hydratePromise = null;
      }
    })();
    return hydratePromise;
  },

  /**
   * Pipeline de escaneo compartido.
   *
   * RENDIMIENTO: deduplica ejecuciones simultáneas — el escaneo de arranque
   * corre en segundo plano y un refresh manual durante ese tiempo comparte
   * el mismo trabajo en vuelo en lugar de duplicarlo.
   */
  scanOnce: async (options) => {
    if (scanPromise) {
      return scanPromise;
    }
    const silent = options?.silent ?? false;
    scanPromise = (async () => {
      // En modo silencioso no se enciende el banner con las fases baratas
      // (enumerar/comparar): solo se publica cuando hay pistas o portadas que
      // procesar. Un arranque sin cambios termina sin mostrar nada.
      const publish = (progress: ScanProgress): void => {
        if (silent && !hasRealScanWork(progress)) {
          return;
        }
        set({ scanProgress: progress });
      };
      if (!silent) {
        set({ scanProgress: { phase: 'enumerate', processed: 0, total: 0 } });
      }
      try {
        const { audiobookAutoDetect, audiobookThresholdMinutes } =
          useSettingsStore.getState();
        const report = await runLibraryScan(publish, {
          audiobookAutoDetect,
          audiobookThresholdMinutes,
        });
        if (report) {
          set({ lastScanReport: report });
        }
        return report;
      } finally {
        set({ scanProgress: null });
        scanPromise = null;
      }
    })();
    return scanPromise;
  },

  /**
   * Barrido manual de carátulas ausentes (`FASE 5.1`).
   *
   * LÓGICA: revisa todas las pistas sin portada (no solo las nunca
   * verificadas), útil tras añadir un `cover.jpg` a una carpeta. Se omite si ya
   * hay un escaneo o barrido en curso para no solapar transacciones de SQLite.
   */
  backfillArtwork: async () => {
    const empty: ArtworkBackfillReport = {
      candidates: 0,
      resolved: 0,
      albums: 0,
      albumsRepaired: 0,
      repaired: 0,
      durationMs: 0,
    };
    if (get().isScanning || get().isSyncing || get().isBackfilling) {
      return empty;
    }
    set({ isBackfilling: true, error: null });
    try {
      const report = await runArtworkBackfill({
        force: true,
        onProgress: (scanProgress) => set({ scanProgress }),
      });
      if (report.resolved + report.repaired + report.albumsRepaired > 0) {
        const [songs, albums] = await Promise.all([
          songRepository.getAll(),
          albumRepository.getAll(),
        ]);
        set({ songs, albums });
      }
      return report;
    } catch (error) {
      logError('library-store', 'backfillArtwork', error);
      const language = getCurrentLanguage();
      const message =
        error instanceof Error
          ? error.message
          : tr(language, 'No se pudieron buscar las carátulas');
      notifyFailure(
        'library.artwork-failed',
        tr(language, 'No se pudieron buscar las carátulas'),
        message
      );
      set({ error: message });
      return empty;
    } finally {
      set({ isBackfilling: false, scanProgress: null });
    }
  },

  refresh: async () => {
    if (get().isScanning) {
      return;
    }
    set({ isScanning: true, error: null });
    try {
      const granted = await hasAudioPermission();
      setPermissionSnapshot({ mediaLibrary: granted });
      set({ hasPermission: granted });
      if (granted) {
        const report = await get().scanOnce();
        if (!report) {
          const language = getCurrentLanguage();
          const message = tr(
            language,
            'No se pudo leer la mediateca del dispositivo. Inténtalo de nuevo.'
          );
          set({ error: message });
          notifyFailure(
            'library.scan-failed',
            tr(language, 'No se pudo escanear tu música'),
            message,
            () => void get().refresh()
          );
        } else {
          clearNotice('library.scan-failed');
          await migrateLegacyLibrary();
        }
      }
      const local = await loadLocal();
      set({ ...local, isLoading: false });
    } catch (error) {
      logError('library-store', 'refresh', error);
      const language = getCurrentLanguage();
      const message =
        error instanceof Error
          ? error.message
          : tr(language, 'No se pudo actualizar la biblioteca');
      notifyFailure(
        'library.scan-failed',
        tr(language, 'No se pudo escanear tu música'),
        message,
        () => void get().refresh()
      );
      set({
        error: message,
        isLoading: false,
      });
    } finally {
      set({ isScanning: false });
    }
  },

  /**
   * Sincronización automática: silenciosa (no toca `isScanning`).
   *
   * LÓGICA: el pipeline es incremental por `modificationTime`, así que un
   * arranque sin cambios no relee etiquetas ni portadas. El progreso se publica
   * en modo silencioso: solo aparece el banner cuando hay trabajo real (`UI-06`),
   * de modo que una sincronización sin cambios termina sin mensajes.
   */
  sync: async (hints) => {
    // La firma pública tolera `null` para callers que reenvían el resultado de
    // `consumePending()` sin normalizar. Internamente solo trabajamos con
    // `undefined` o con hints reales.
    const activeHints = hints ?? undefined;
    if (get().isSyncing) {
      return;
    }
    set({ isSyncing: true, error: null });
    try {
      const granted = await hasAudioPermission();
      setPermissionSnapshot({ mediaLibrary: granted });
      set({ hasPermission: granted });
      let changed = false;

      // Publica el reporte y relee SQLite una sola vez por reporte con cambios.
      const applyReport = async (report: ScanReport | null): Promise<boolean> => {
        if (!report) {
          return false;
        }
        const reportChanged = scanReportHasChanges(report);
        let migrated = false;
        if (reportChanged || get().songs.length > 0) {
          // La importación heredada es idempotente y barata tras la primera
          // vez; solo con canciones resueltas para no marcarla como hecha
          // antes de que existan ids de mediateca que mapear.
          migrated = await migrateLegacyLibrary();
        }
        if (reportChanged || migrated) {
          const local = await loadLocal();
          set({ ...local, isLoading: false });
          return true;
        }
        return false;
      };

      let fastReport: ScanReport | null = null;
      if (granted && activeHints) {
        try {
          const tracks = await collectFastPathTracks(activeHints.insertedIds);
          if (tracks) {
            const { audiobookAutoDetect, audiobookThresholdMinutes } =
              useSettingsStore.getState();
            fastReport = await ingestNewDeviceTracks(tracks, undefined, {
              audiobookAutoDetect,
              audiobookThresholdMinutes,
            });
            if (fastReport) {
              set({ lastScanReport: fastReport });
              changed = await applyReport(fastReport);
            }
          }
        } catch (error) {
          // Un fallo de la vía rápida no puede dejar la biblioteca sin refrescar:
          // se registra y cae al pipeline completo de siempre.
          logError('library-store', 'syncFast', error);
        }
      }

      /**
       * Sin pistas utilizables, o con borrados/actualizaciones en el evento,
       * hace falta el diff completo. Si la vía rápida ya mostró el archivo
       * nuevo, esta pasada solo reconcilia lo demás en segundo plano.
       */
      if (granted && (!fastReport || activeHints?.needsReconcile)) {
        const report = await get().scanOnce({ silent: true });
        if (report) {
          set({ lastScanReport: report });
          changed = (await applyReport(report)) || changed;
        }
      }

      clearNotice('library.scan-failed');
      clearNotice('library.sync-failed');
      if (!changed) {
        // Nada cambió: el estado que cargó `hydrate` ya es válido. Se evita
        // repetir las seis consultas de `loadLocal` en cada arranque.
        set({ isLoading: false });
      }
    } catch (error) {
      logError('library-store', 'sync', error);
      const language = getCurrentLanguage();
      const message =
        error instanceof Error
          ? error.message
          : tr(language, 'No se pudo actualizar la biblioteca');
      notifyFailure(
        'library.sync-failed',
        tr(language, 'No se pudo sincronizar tu biblioteca'),
        message,
        () => void get().refresh()
      );
      set({
        error: message,
        isLoading: false,
      });
    } finally {
      set({ isSyncing: false });
    }
  },

  requestAccess: async () => {
    set({ isLoading: true });
    const granted = await requestAudioAccess();
    setPermissionSnapshot({ mediaLibrary: granted });
    set({ hasPermission: granted });
    if (granted) {
      clearNotice('library.permission-denied');
      await get().refresh();
    } else {
      const language = getCurrentLanguage();
      notifyFailure(
        'library.permission-denied',
        tr(language, 'Permiso de audio denegado'),
        tr(
          language,
          'Revisa los permisos de la app en los ajustes del sistema para ver tu música.'
        )
      );
      set({ isLoading: false });
    }
  },

  toggleFavorite: async (songId) => {
    await favoriteRepository.toggle(songId);
    set({ favoriteIds: await favoriteRepository.getIds() });
  },

  isFavorite: (songId) => get().favoriteIds.includes(songId),

  createPlaylist: async (name) => {
    const playlist = await playlistRepository.create(name);
    set({ playlists: await playlistRepository.getAll() });
    return playlist;
  },

  renamePlaylist: async (id, name) => {
    await playlistRepository.rename(id, name);
    set({ playlists: await playlistRepository.getAll() });
  },

  deletePlaylist: async (id) => {
    await playlistRepository.remove(id);
    set({ playlists: await playlistRepository.getAll() });
  },

  addToPlaylist: async (playlistId, songId) => {
    await playlistRepository.addSong(playlistId, songId);
    set({ playlists: await playlistRepository.getAll() });
  },

  removeFromPlaylist: async (playlistId, songId) => {
    await playlistRepository.removeSong(playlistId, songId);
    set({ playlists: await playlistRepository.getAll() });
  },

  movePlaylistSong: async (playlistId, songId, direction) => {
    await playlistRepository.moveSong(playlistId, songId, direction);
    set({ playlists: await playlistRepository.getAll() });
  },

  clearHistory: async () => {
    await historyRepository.clear();
    set({ recentIds: [] });
    const songs = await songRepository.getAll();
    set({ songs });
  },

  clearAdministrativeData: async () => {
    await maintenanceRepository.clearAdministrativeData();
    const local = await loadLocal();
    set(local);
  },

  setAudiobook: async (songIds, isAudiobook) => {
    await songRepository.setAudiobook(songIds, isAudiobook);
    if (isAudiobook) {
      // Los libros recién marcados heredan la portada de sus capítulos hasta
      // que la reconciliación resuelve una propia por libro.
      try {
        await reconcileAudiobookArtwork();
      } catch (error) {
        logError('library-store', 'audiobook-artwork', error);
      }
    }
    set(await reloadAfterEdit());
  },

  reevaluateAudiobooks: async () => {
    const { audiobookThresholdMinutes } = useSettingsStore.getState();
    await songRepository.reclassifyAudiobooks({
      force: true,
      thresholdMinutes: audiobookThresholdMinutes,
    });
    set(await reloadAfterEdit());
  },

  updateAudiobookMetadata: async (id, patch) => {
    await audiobookRepository.updateMetadata(id, patch);
    // Recarga capítulos y libros: una portada manual se replica en las pistas
    // del libro y debe verse igual en lista, detalle y reproducción.
    set(await reloadAfterEdit());
  },

  recordAudiobookProgress: (progress) => {
    set((state) => ({
      audiobooks: state.audiobooks.map((book) =>
        book.id === progress.audiobookId ? { ...book, progress } : book
      ),
    }));
  },

  updateSongMetadata: async (songId, patch) => {
    await songRepository.updateSongMetadata(songId, patch);
    set(await reloadAfterEdit());
  },

  renameAlbum: async (albumId, title) => {
    await songRepository.renameAlbum(albumId, title);
    set(await reloadAfterEdit());
  },

  removeSongs: async (songIds) => {
    if (songIds.length === 0) {
      return;
    }
    await songRepository.removeFromLibrary(songIds);
    set(await loadLocal());
  },

  deleteSongsFromDevice: async (songIds) => {
    const selected = new Set(songIds);
    const mediaIds = get()
      .songs.filter((song) => selected.has(song.id))
      .map((song) => song.mediaId);
    if (mediaIds.length === 0) {
      return { deleted: 0 };
    }
    const result = await deleteDeviceAssets(mediaIds);
    // Solo se retiran de la biblioteca las pistas que el sistema confirmó
    // borrar: si el usuario canceló el diálogo, todo queda igual.
    if (result.deleted > 0) {
      await songRepository.markUnavailable(songIds);
      set(await loadLocal());
    }
    return result;
  },

  restoreHiddenSongs: async () => {
    await songRepository.restoreIgnored();
    // Refresco inmediato del conteo; el escaneo posterior reactiva las pistas
    // que sigan en el dispositivo.
    set(await loadLocal());
    await get().refresh();
  },

  getSongById: (id) => get().songs.find((song) => song.id === id),

  getSongByIdOrMedia: (id) => {
    if (typeof id === 'number') {
      return get().songs.find((song) => song.id === id);
    }
    return get().songs.find((song) => song.mediaId === id);
  },

  getSongsByIds: (ids) => resolveSongsByIds(get().songs, ids),

  getSongsByAlbum: (albumId) => {
    const album = get().albums.find((item) => item.id === albumId);
    return album ? songsOfAlbum(get().songs, album) : [];
  },

  getSongsByArtist: (artistName) => songsOfArtist(get().songs, artistName),

  recordPlayLocal: (songId, playedAt) => {
    set({
      songs: get().songs.map((song) =>
        song.id === songId
          ? { ...song, playCount: song.playCount + 1, lastPlayedAt: playedAt }
          : song
      ),
      recentIds: [songId, ...get().recentIds.filter((id) => id !== songId)].slice(0, 50),
    });
  },
}));
