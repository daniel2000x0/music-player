import type { SQLiteDatabase } from 'expo-sqlite';

import { DATABASE_VERSION, migrateDatabase } from '@/data/db/migrations';

/**
 * Pruebas de la migración v6 con un SQLite falso.
 *
 * LÓGICA: se controla el esquema visible (`sqlite_master` y `PRAGMA
 * table_info`) para verificar que la columna y los índices del escaneo
 * incremental se crean una sola vez y que la migración es idempotente.
 */
const mockExecLog: string[] = [];
const mockRunLog: string[] = [];
const mockTables = new Set<string>();
const mockColumns = new Set<string>();
const mockAudiobookColumns = new Set<string>();

const mockDb = {
  execAsync: jest.fn(async (sql: string) => {
    mockExecLog.push(sql);
  }),
  runAsync: jest.fn(async (sql: string) => {
    mockRunLog.push(sql);
  }),
  getFirstAsync: jest.fn(async (sql: string, ...params: unknown[]) => {
    if (sql.includes('sqlite_master')) {
      const name = String(params[0]);
      return mockTables.has(name) ? { name } : null;
    }
    return null;
  }),
  getAllAsync: jest.fn(async (sql: string) => {
    const match = /PRAGMA table_info\((\w+)\)/.exec(sql);
    if (match?.[1] === 'songs') {
      return [...mockColumns].map((name) => ({ name }));
    }
    if (match?.[1] === 'audiobooks') {
      return [...mockAudiobookColumns].map((name) => ({ name }));
    }
    return [];
  }),
};

const db = mockDb as unknown as SQLiteDatabase;

const SONG_COLUMNS = [
  'is_audiobook',
  'audiobook_manual',
  'audiobook_id',
  'track_number',
  'folder_name',
  'modification_time',
  'artwork_checked_at',
  'metadata_manual',
  'file_format',
  'bit_depth',
  'sample_rate',
  'bitrate',
  'has_lyrics',
  'lyrics',
  'content_key',
  'content_key_checked_at',
];

const AUDIOBOOK_COLUMNS = [
  'description',
  'audiobook_type',
  'total_duration',
  'source_type',
  'source_uri',
  'detection_method',
  'detection_confidence',
  'manually_classified',
  'last_played_at',
  'artwork_manual',
  'artwork_checked_at',
];

beforeEach(() => {
  jest.clearAllMocks();
  mockExecLog.length = 0;
  mockRunLog.length = 0;
  mockTables.clear();
  mockColumns.clear();
  mockAudiobookColumns.clear();
});

describe('migrateDatabase: base nueva', () => {
  it('crea las tablas base y la columna del escaneo incremental', async () => {
    await migrateDatabase(db);

    expect(mockExecLog.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS songs'))).toBe(
      true
    );
    expect(mockExecLog.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS error_logs'))).toBe(
      true
    );
    expect(
      mockExecLog.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS playback_sessions'))
    ).toBe(true);
    expect(mockRunLog).toContain(
      'ALTER TABLE songs ADD COLUMN modification_time INTEGER'
    );
    expect(mockRunLog).toContain(
      'ALTER TABLE songs ADD COLUMN artwork_checked_at INTEGER'
    );
    expect(mockRunLog).toContain(
      'ALTER TABLE songs ADD COLUMN metadata_manual INTEGER NOT NULL DEFAULT 0'
    );
    expect(mockRunLog).toContain('ALTER TABLE songs ADD COLUMN file_format TEXT');
    expect(mockRunLog).toContain('ALTER TABLE songs ADD COLUMN bit_depth INTEGER');
    expect(mockRunLog).toContain('ALTER TABLE songs ADD COLUMN sample_rate INTEGER');
    expect(mockRunLog).toContain('ALTER TABLE songs ADD COLUMN bitrate INTEGER');
    expect(mockRunLog).toContain('ALTER TABLE songs ADD COLUMN has_lyrics INTEGER NOT NULL DEFAULT 0');
    expect(mockRunLog).toContain('ALTER TABLE songs ADD COLUMN lyrics TEXT');
    expect(mockRunLog).toContain('ALTER TABLE songs ADD COLUMN content_key TEXT');
    expect(mockRunLog).toContain(
      'ALTER TABLE songs ADD COLUMN content_key_checked_at INTEGER'
    );
  });

  it('crea la tabla de pistas quitadas de la biblioteca (V8)', async () => {
    await migrateDatabase(db);

    expect(
      mockExecLog.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS ignored_media'))
    ).toBe(true);
  });

  it('crea la biblioteca de audiolibros y su progreso (V15)', async () => {
    await migrateDatabase(db);

    expect(
      mockExecLog.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS audiobooks'))
    ).toBe(true);
    expect(
      mockExecLog.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS audiobook_progress'))
    ).toBe(true);
    expect(mockRunLog).toContain(
      'ALTER TABLE songs ADD COLUMN audiobook_id INTEGER REFERENCES audiobooks(id) ON DELETE SET NULL'
    );
    expect(mockExecLog.some((sql) => sql.includes('idx_songs_audiobook_id'))).toBe(true);
  });

  it('crea los índices de fecha y disponibilidad', async () => {
    await migrateDatabase(db);

    expect(
      mockExecLog.some((sql) => sql.includes('idx_songs_modification'))
    ).toBe(true);
    expect(mockExecLog.some((sql) => sql.includes('idx_songs_available'))).toBe(true);
    expect(
      mockRunLog.every((sql) => !sql.includes('modification_time INTEGER NOT NULL'))
    ).toBe(true);
  });

  it('deja PRAGMA user_version en la versión actual', async () => {
    await migrateDatabase(db);

    expect(DATABASE_VERSION).toBe(17);
    expect(mockExecLog).toContain(`PRAGMA user_version = ${DATABASE_VERSION}`);
  });

  it('añade la portada propia por audiolibro (V17)', async () => {
    await migrateDatabase(db);

    expect(mockRunLog).toContain(
      'ALTER TABLE audiobooks ADD COLUMN artwork_manual INTEGER NOT NULL DEFAULT 0'
    );
    expect(mockRunLog).toContain('ALTER TABLE audiobooks ADD COLUMN artwork_checked_at INTEGER');
    expect(
      mockExecLog.some((sql) => sql.includes('idx_audiobooks_artwork'))
    ).toBe(true);
  });

  it('normaliza las portadas vacías de canciones y álbumes (V14)', async () => {
    await migrateDatabase(db);

    expect(mockRunLog).toContain("UPDATE songs SET artwork_uri = NULL WHERE artwork_uri = ''");
    expect(mockRunLog).toContain("UPDATE albums SET artwork_uri = NULL WHERE artwork_uri = ''");
  });
});

describe('migrateDatabase: esquema ya migrado', () => {
  it('no repite ALTER ni CREATE cuando el esquema ya está completo', async () => {
    mockTables.add('songs');
    mockTables.add('error_logs');
    mockTables.add('playback_sessions');
    mockTables.add('ignored_media');
    mockTables.add('audiobooks');
    mockTables.add('audiobook_progress');
    mockTables.add('audiobook_files');
    for (const column of SONG_COLUMNS) {
      mockColumns.add(column);
    }
    for (const column of AUDIOBOOK_COLUMNS) {
      mockAudiobookColumns.add(column);
    }

    await migrateDatabase(db);

    expect(mockRunLog.filter((sql) => sql.startsWith('ALTER'))).toEqual([]);
    expect(mockRunLog).toContain(
      "UPDATE songs SET artwork_uri = NULL WHERE artwork_uri = ''"
    );
    expect(
      mockExecLog.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS ignored_media'))
    ).toBe(false);
    expect(mockExecLog).toContain(`PRAGMA user_version = ${DATABASE_VERSION}`);
  });

  it('añade solo la columna faltante en una BD de la versión anterior', async () => {
    mockTables.add('songs');
    mockTables.add('error_logs');
    mockTables.add('audiobooks');
    for (const column of SONG_COLUMNS.filter(
      (name) => name !== 'has_lyrics' && name !== 'lyrics'
    )) {
      mockColumns.add(column);
    }
    for (const column of AUDIOBOOK_COLUMNS) {
      mockAudiobookColumns.add(column);
    }

    await migrateDatabase(db);

    expect(mockRunLog.filter((sql) => sql.startsWith('ALTER'))).toEqual([
      'ALTER TABLE songs ADD COLUMN has_lyrics INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE songs ADD COLUMN lyrics TEXT',
    ]);
    expect(mockRunLog).toContain(
      "UPDATE songs SET artwork_uri = NULL WHERE artwork_uri = ''"
    );
  });
});
