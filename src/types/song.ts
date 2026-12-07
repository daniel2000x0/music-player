/**
 * Modelos de la biblioteca musical.
 *
 * LÓGICA: `Song` es la entidad que fluye por toda la app. Los campos
 * administrativos (`playCount`, `lastPlayedAt`, `addedAt`, `isAvailable`)
 * viven en SQLite y se hidratan junto con los metadatos del archivo.
 */

export type Song = {
  /** Id interno en SQLite. */
  id: number;
  /** Id del álbum en SQLite; identidad real aunque el artista de la pista varíe. */
  albumId: number;
  /** Id del libro en `audiobooks`; `null` cuando la pista no es un audiolibro. */
  audiobookId: number | null;
  /** Id estable del asset en la mediateca del dispositivo. */
  mediaId: string;
  /** URI reproducible (file:// o content://). */
  uri: string;
  title: string;
  artist: string;
  album: string;
  /** Número de pista del tag (`TRCK`/`trkn`); `null` si no existe. */
  track: number | null;
  /** Carpeta contenedora del archivo; `null` si el URI no la expone. */
  folder: string | null;
  /** Duración en segundos. */
  duration: number;
  /** Extensión/formato normalizado (`flac`, `mp3`...); `null` si no se conoce. */
  fileFormat: string | null;
  /** Profundidad de bits (ej. 16, 24); `null` si no se conoce. */
  bitDepth: number | null;
  /** Frecuencia de muestreo en Hz (ej. 44100); `null` si no se conoce. */
  sampleRate: number | null;
  /** Bitrate aproximado en kbps; `null` si no se conoce. */
  bitrate: number | null;
  /** `true` cuando los metadatos del archivo indican letras disponibles. */
  hasLyrics: boolean;
  /** Texto de la letra incrustada en el archivo; `null` si no se pudo leer. */
  lyrics: string | null;
  artwork: string | null;
  /** Fecha de incorporación a la biblioteca (ms). */
  addedAt: number;
  /** `false` si el archivo ya no está en el dispositivo. */
  isAvailable: boolean;
  /** `true` → se oculta de Canciones y se agrupa en Audiolibros. */
  isAudiobook: boolean;
  playCount: number;
  lastPlayedAt: number | null;
};

/** Álbum derivado, con agregados calculados en SQLite. */
export type Album = {
  id: number;
  title: string;
  artist: string;
  artwork: string | null;
  songCount: number;
  totalDuration: number;
  createdAt: number;
};

/** Artista derivado, con agregados calculados en SQLite. */
export type Artist = {
  id: number;
  name: string;
  songCount: number;
  albumCount: number;
  lastPlayedAt: number | null;
};

/** Resultado del escaneo de la mediateca antes de persistirse. */
export type ScannedSong = {
  mediaId: string;
  uri: string;
  title: string;
  artist: string;
  album: string;
  track: number | null;
  folder: string | null;
  duration: number;
  artwork: string | null;
  /** Extensión/formato normalizado, derivado de la URI/nombre de archivo. */
  fileFormat: string | null;
  /** Profundidad de bits; `null` si no se conoce. */
  bitDepth: number | null;
  /** Frecuencia de muestreo en Hz; `null` si no se conoce. */
  sampleRate: number | null;
  /** Bitrate aproximado en kbps; `null` si no se conoce. */
  bitrate: number | null;
  /** `true` cuando los metadatos del archivo indican letras disponibles. */
  hasLyrics: boolean;
  /** Texto de la letra incrustada en el archivo; `null` si no se pudo leer. */
  lyrics: string | null;
  /** Fecha de modificación del asset (ms); `null` si el proveedor no la da. */
  modificationTime: number | null;
  /** Huella del contenido (independiente de ruta); `null` si no se pudo calcular. */
  contentKey?: string | null;
};
