import type {
  AlbumSortKey,
  ArtistSortKey,
  PlaylistSortKey,
  SongSortKey,
} from '@/types/filters';
import type { Playlist } from '@/types/playlist';
import type { Album, Artist, Song } from '@/types/song';

export type SortDirection = 'asc' | 'desc';

export function sortDirectionOf(key: string): SortDirection {
  return key.endsWith('-asc') ? 'asc' : 'desc';
}

export function sortFieldOf(key: string): string {
  return key.slice(0, sortDirectionOf(key) === 'asc' ? -4 : -5);
}

export function toggleSortDirection<K extends string>(key: K): K {
  const field = sortFieldOf(key);
  return (sortDirectionOf(key) === 'asc' ? `${field}-desc` : `${field}-asc`) as K;
}

const collator = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

function compareText(a: string, b: string): number {
  return collator.compare(a, b);
}

function compareNumber(a: number, b: number): number {
  return a - b;
}

function compareNullableNumber(a: number | null, b: number | null, direction: 'asc' | 'desc'): number {
  const left = a ?? 0;
  const right = b ?? 0;
  return direction === 'asc' ? left - right : right - left;
}

type SongSortEntry = {
  song: Song;
  title: string;
  artist: string;
  album: string;
};

/** Precalcula claves de texto una vez por canción para evitar trabajo repetido en el comparador. */
function decorateSongs(songs: Song[]): SongSortEntry[] {
  return songs.map((song) => ({
    song,
    title: song.title,
    artist: song.artist,
    album: song.album,
  }));
}

function undecorateSongs(entries: SongSortEntry[]): Song[] {
  return entries.map((entry) => entry.song);
}

export function sortSongs(songs: Song[], key: SongSortKey): Song[] {
  const entries = decorateSongs(songs);
  entries.sort((a, b) => {
    switch (key) {
      case 'title-asc':
        return compareText(a.title, b.title);
      case 'title-desc':
        return compareText(b.title, a.title);
      case 'artist-asc':
        return compareText(a.artist, b.artist) || compareText(a.title, b.title);
      case 'artist-desc':
        return compareText(b.artist, a.artist) || compareText(a.title, b.title);
      case 'album-asc':
        return compareText(a.album, b.album) || compareText(a.title, b.title);
      case 'album-desc':
        return compareText(b.album, a.album) || compareText(a.title, b.title);
      case 'duration-asc':
        return compareNumber(a.song.duration, b.song.duration);
      case 'duration-desc':
        return compareNumber(b.song.duration, a.song.duration);
      case 'added-asc':
        return compareNumber(a.song.addedAt, b.song.addedAt);
      case 'added-desc':
        return compareNumber(b.song.addedAt, a.song.addedAt);
      case 'plays-asc':
        return compareNumber(a.song.playCount, b.song.playCount);
      case 'plays-desc':
        return compareNumber(b.song.playCount, a.song.playCount);
      case 'lastPlayed-asc':
        return compareNullableNumber(a.song.lastPlayedAt, b.song.lastPlayedAt, 'asc');
      case 'lastPlayed-desc':
        return compareNullableNumber(a.song.lastPlayedAt, b.song.lastPlayedAt, 'desc');
      default:
        return 0;
    }
  });
  return undecorateSongs(entries);
}

export function sortAlbums(albums: Album[], key: AlbumSortKey): Album[] {
  const copy = [...albums];
  copy.sort((a, b) => {
    switch (key) {
      case 'title-asc':
        return compareText(a.title, b.title);
      case 'title-desc':
        return compareText(b.title, a.title);
      case 'artist-asc':
        return compareText(a.artist, b.artist) || compareText(a.title, b.title);
      case 'artist-desc':
        return compareText(b.artist, a.artist) || compareText(a.title, b.title);
      case 'added-asc':
        return compareNumber(a.createdAt, b.createdAt);
      case 'added-desc':
        return compareNumber(b.createdAt, a.createdAt);
      case 'songs-asc':
        return compareNumber(a.songCount, b.songCount);
      case 'songs-desc':
        return compareNumber(b.songCount, a.songCount);
      case 'duration-asc':
        return compareNumber(a.totalDuration, b.totalDuration);
      case 'duration-desc':
        return compareNumber(b.totalDuration, a.totalDuration);
      default:
        return 0;
    }
  });
  return copy;
}

export function sortArtists(artists: Artist[], key: ArtistSortKey): Artist[] {
  const copy = [...artists];
  copy.sort((a, b) => {
    switch (key) {
      case 'name-asc':
        return compareText(a.name, b.name);
      case 'name-desc':
        return compareText(b.name, a.name);
      case 'songs-asc':
        return compareNumber(a.songCount, b.songCount);
      case 'songs-desc':
        return compareNumber(b.songCount, a.songCount);
      case 'albums-asc':
        return compareNumber(a.albumCount, b.albumCount);
      case 'albums-desc':
        return compareNumber(b.albumCount, a.albumCount);
      case 'lastPlayed-asc':
        return compareNullableNumber(a.lastPlayedAt, b.lastPlayedAt, 'asc');
      case 'lastPlayed-desc':
        return compareNullableNumber(a.lastPlayedAt, b.lastPlayedAt, 'desc');
      default:
        return 0;
    }
  });
  return copy;
}

export function sortPlaylists(playlists: Playlist[], key: PlaylistSortKey): Playlist[] {
  const copy = [...playlists];
  copy.sort((a, b) => {
    switch (key) {
      case 'name-asc':
        return compareText(a.name, b.name);
      case 'name-desc':
        return compareText(b.name, a.name);
      case 'created-asc':
        return compareNumber(a.createdAt, b.createdAt);
      case 'created-desc':
        return compareNumber(b.createdAt, a.createdAt);
      case 'songs-asc':
        return compareNumber(a.songIds.length, b.songIds.length);
      case 'songs-desc':
        return compareNumber(b.songIds.length, a.songIds.length);
      default:
        return 0;
    }
  });
  return copy;
}
