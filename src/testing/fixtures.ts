import type { Song } from '@/types/song';

export function makeSong(overrides: Partial<Song> = {}): Song {
  return {
    id: 1,
    albumId: 1,
    audiobookId: null,
    mediaId: 'media-1',
    uri: 'file:///music/song-1.mp3',
    title: 'Canción',
    artist: 'Artista',
    album: 'Álbum',
    track: null,
    folder: null,
    duration: 180,
    fileFormat: 'mp3',
    bitDepth: null,
    sampleRate: null,
    bitrate: null,
hasLyrics: false,
lyrics: null,
    artwork: null,
    addedAt: 1_000,
    isAvailable: true,
    isAudiobook: false,
    playCount: 0,
    lastPlayedAt: null,
    ...overrides,
  };
}
