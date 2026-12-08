import {
  AUDIOBOOK_TYPES,
  classifyAudiobookFiles,
  classifyAudiobookLibrary,
  groupAudiobookFiles,
  isStandaloneAudiobookFile,
  UNTITLED_AUDIOBOOK,
  type AudiobookClassificationFile,
} from '@/domain/library/audiobook-classification';
import { UNKNOWN_ALBUM, UNKNOWN_ARTIST, UNKNOWN_AUTHOR } from '@/domain/metadata';

/**
 * Pruebas deterministas de la clasificación híbrida (A–F).
 *
 * LÓGICA: el clasificador no toca la base de datos ni el sistema de archivos,
 * así que cada caso es una entrada explícita y una expectativa estable. Se
 * verifican los dos tipos soportados y, sobre todo, que NUNCA se fusionen
 * archivos sin evidencia suficiente.
 */

function file(overrides: Partial<AudiobookClassificationFile> = {}): AudiobookClassificationFile {
  const uri = overrides.uri ?? 'file:///libros/libro/01.mp3';
  const fileName = overrides.fileName ?? '01 - Capítulo.mp3';
  return {
    uri,
    fileName,
    folderPath: '/libros/libro',
    folder: 'libro',
    title: 'Capítulo 1',
    album: null,
    author: null,
    narrator: null,
    track: null,
    duration: 300,
    artworkKey: null,
    format: 'mp3',
    fileSize: 1024,
    mimeType: 'audio/mpeg',
    ...overrides,
  };
}

describe('A. MP3 grande en un solo archivo', () => {
  it('lo clasifica como single_file y no lo divide en capítulos', () => {
    const result = classifyAudiobookFiles([
      file({
        uri: 'file:///libros/el-hobbit.mp3',
        fileName: 'El Hobbit.mp3',
        folderPath: '/libros',
        folder: 'libros',
        title: 'El Hobbit',
        album: 'El Hobbit',
        author: 'J. R. R. Tolkien',
        duration: 11 * 3600 + 20 * 60,
        format: 'mp3',
      }),
    ]);

    expect(result.detectedType).toBe('single_file');
    expect(result.detectedChapterCount).toBe(1);
    expect(result.detectedFiles).toHaveLength(1);
    expect(result.bookTitle).toBe('El Hobbit');
    expect(result.requiresUserConfirmation).toBe(false);
    expect(result.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it('un MP3 largo no se agrupa con otro archivo del mismo autor', () => {
    const groups = groupAudiobookFiles([
      file({
        uri: 'file:///libros/a.mp3',
        fileName: 'Libro A.mp3',
        title: 'Libro A',
        author: 'Autora',
        duration: 10 * 3600,
      }),
      file({
        uri: 'file:///libros/b.mp3',
        fileName: 'Libro B.mp3',
        title: 'Libro B',
        author: 'Autora',
        duration: 9 * 3600,
      }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.files.length === 1)).toBe(true);
  });

  it('un MP3 corto suelto no se declara audiolibro sin evidencia', () => {
    const result = classifyAudiobookFiles([
      file({
        uri: 'file:///musica/cancion.mp3',
        fileName: 'Canción.mp3',
        folderPath: '/musica',
        folder: 'musica',
        title: 'Canción',
        album: 'Éxitos',
        author: 'Banda',
        duration: 210,
      }),
    ]);

    expect(result.detectedType).toBe('unknown');
    expect(result.requiresUserConfirmation).toBe(true);
  });
});

describe('B. M4B', () => {
  it('un .m4b se reconoce como libro completo aunque sea corto', () => {
    const result = classifyAudiobookFiles([
      file({
        uri: 'file:///libros/corto.m4b',
        fileName: 'Cuento corto.m4b',
        title: 'Cuento corto',
        album: 'Cuento corto',
        author: 'Autor',
        duration: 600,
        format: 'm4b',
        mimeType: 'audio/mp4',
      }),
    ]);

    expect(result.detectedType).toBe('single_file');
    expect(result.confidence).toBeGreaterThanOrEqual(0.9);
    expect(result.requiresUserConfirmation).toBe(false);
  });
});

describe('C. Doce archivos numerados', () => {
  const chapters = Array.from({ length: 12 }, (_, index) => {
    const number = index + 1;
    return file({
      uri: `file:///libros/el-hobbit/${String(number).padStart(2, '0')}.mp3`,
      fileName: `${String(number).padStart(2, '0')} - Capítulo ${number}.mp3`,
      folderPath: '/libros/el-hobbit',
      folder: 'el-hobbit',
      title: `Capítulo ${number}`,
      album: 'El Hobbit',
      author: 'J. R. R. Tolkien',
      track: number,
      duration: 3600,
    });
  });

  it('los agrupa en un único libro multi_chapter ordenado', () => {
    const groups = groupAudiobookFiles(chapters);
    expect(groups).toHaveLength(1);
    expect(groups[0].files).toHaveLength(12);

    const result = classifyAudiobookFiles(groups[0].files);
    expect(result.detectedType).toBe('multi_chapter');
    expect(result.detectedChapterCount).toBe(12);
    expect(result.bookTitle).toBe('El Hobbit');
    expect(result.requiresUserConfirmation).toBe(false);
    expect(result.confidence).toBeGreaterThanOrEqual(0.7);
  });

  it('clasifica la biblioteca completa sin duplicar libros', () => {
    const library = classifyAudiobookLibrary(chapters);
    expect(library).toHaveLength(1);
    expect(library[0].detectedFiles).toHaveLength(12);
  });
});

describe('D. Dos libros del mismo autor', () => {
  function book(folder: string, album: string, numbers: number[]) {
    return numbers.map((number) =>
      file({
        uri: `file:///libros/${folder}/${number}.mp3`,
        fileName: `${number} - Capítulo ${number}.mp3`,
        folderPath: `/libros/${folder}`,
        folder,
        title: `Capítulo ${number}`,
        album,
        author: 'Misma Autora',
        track: number,
        duration: 600,
      })
    );
  }

  it('no fusiona dos carpetas distintas aunque compartan autor', () => {
    const groups = groupAudiobookFiles([...book('libro-a', 'Libro A', [1, 2, 3]), ...book('libro-b', 'Libro B', [1, 2, 3])]);

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.files.length)).toEqual([3, 3]);

    const results = groups.map((group) => classifyAudiobookFiles(group.files));
    expect(results.every((result) => result.detectedType === 'multi_chapter')).toBe(true);
    expect(results.map((result) => result.bookTitle).sort()).toEqual(['Libro A', 'Libro B']);
  });

  it('separa por álbum dentro de una carpeta que contiene dos libros', () => {
    const groups = groupAudiobookFiles([
      ...book('misma-carpeta', 'Libro A', [1, 2]),
      ...book('misma-carpeta', 'Libro B', [11, 12]),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.files.length === 2)).toBe(true);
  });
});

describe('E. Autor y carátula iguales no bastan para agrupar', () => {
  it('no agrupa archivos sueltos en carpetas genéricas solo por autor', () => {
    const groups = groupAudiobookFiles([
      file({
        uri: 'file:///download/a.mp3',
        fileName: 'Introducción.mp3',
        folderPath: '/download',
        folder: 'download',
        title: 'Introducción',
        album: null,
        author: 'Autora',
        artworkKey: 'misma-portada',
        duration: 120,
      }),
      file({
        uri: 'file:///download/b.mp3',
        fileName: 'Desenlace.mp3',
        folderPath: '/download',
        folder: 'download',
        title: 'Desenlace',
        album: null,
        author: 'Autora',
        artworkKey: 'misma-portada',
        duration: 120,
      }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.every((group) => group.files.length === 1)).toBe(true);
  });

  it('sí agrupa fuera de carpeta si hay secuencia numerada y autor común', () => {
    const groups = groupAudiobookFiles([
      file({
        uri: 'file:///download/01.mp3',
        fileName: '01.mp3',
        folderPath: '/download',
        folder: 'download',
        title: 'Capítulo 1',
        album: null,
        author: 'Autora',
        duration: 120,
      }),
      file({
        uri: 'file:///download/02.mp3',
        fileName: '02.mp3',
        folderPath: '/download',
        folder: 'download',
        title: 'Capítulo 2',
        album: null,
        author: 'Autora',
        duration: 120,
      }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].files).toHaveLength(2);
  });

  it('marca unknown si los metadatos se contradicen', () => {
    const result = classifyAudiobookFiles([
      file({ album: 'Libro A', author: 'Autora', title: 'Capítulo 1' }),
      file({
        uri: 'file:///libros/libro/02.mp3',
        fileName: '02 - Capítulo 2.mp3',
        album: 'Libro B',
        author: 'Autora',
        title: 'Capítulo 2',
        track: 2,
      }),
    ]);

    expect(result.detectedType).toBe('unknown');
    expect(result.requiresUserConfirmation).toBe(true);
    expect(result.reason).toMatch(/contradicen/i);
  });
});

describe('F. Archivos sin evidencia suficiente', () => {
  it('una lista vacía queda en unknown sin confirmación automática', () => {
    const result = classifyAudiobookFiles([]);
    expect(result.detectedType).toBe('unknown');
    expect(result.detectedChapterCount).toBe(0);
    expect(result.requiresUserConfirmation).toBe(true);
    expect(result.confidence).toBe(0);
  });

  it('un archivo corto sin metadatos útiles queda en unknown', () => {
    const result = classifyAudiobookFiles([
      file({
        uri: 'content://media/123',
        fileName: 'audio_123.mp3',
        folderPath: null,
        folder: null,
        title: null,
        album: UNKNOWN_ALBUM,
        author: UNKNOWN_ARTIST,
        duration: 90,
      }),
    ]);

    expect(result.detectedType).toBe('unknown');
    expect(result.bookTitle).toBe(UNTITLED_AUDIOBOOK);
    expect(result.author).toBe(UNKNOWN_AUTHOR);
    expect(result.requiresUserConfirmation).toBe(true);
  });

  it('no declara libro completo un archivo titulado como capítulo', () => {
    const candidate = file({
      uri: 'file:///libros/capitulo-3.mp3',
      fileName: 'Capitulo 3.mp3',
      title: 'Capítulo 3',
      duration: 2 * 3600,
    });

    expect(isStandaloneAudiobookFile(candidate)).toBe(false);
    expect(classifyAudiobookFiles([candidate]).detectedType).toBe('unknown');
  });

  it('respeta el umbral configurable de duración', () => {
    const candidate = file({ duration: 30 * 60, title: 'Documental' });
    expect(isStandaloneAudiobookFile(candidate)).toBe(false);
    expect(
      isStandaloneAudiobookFile(candidate, { standaloneDurationSeconds: 20 * 60 })
    ).toBe(true);
  });
});

describe('contrato de tipos', () => {
  it('expone exactamente los tres tipos soportados', () => {
    expect(AUDIOBOOK_TYPES).toEqual(['single_file', 'multi_chapter', 'unknown']);
  });
});
