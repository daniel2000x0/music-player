import {
  activeLyricIndex,
  activeLyricLine,
  lyricWindow,
  parseLyricLines,
  stripLyricMarkers,
} from '@/utils/lyrics-sync';

describe('parseLyricLines', () => {
  it('normaliza CRLF, recorta espacios y descarta líneas vacías', () => {
    expect(parseLyricLines('  Primera  \r\n\r\n Segunda \n Tercera ')).toEqual([
      'Primera',
      'Segunda',
      'Tercera',
    ]);
  });

  it('devuelve una lista vacía cuando no hay letra', () => {
    expect(parseLyricLines(null)).toEqual([]);
    expect(parseLyricLines(undefined)).toEqual([]);
    expect(parseLyricLines('   \n  ')).toEqual([]);
  });

  it('no expone códigos de tiempo en las líneas visibles', () => {
    expect(parseLyricLines('[00:10.00]Uno\n[00:20.00]Dos')).toEqual([
      'Uno',
      'Dos',
    ]);
  });
});

describe('stripLyricMarkers', () => {
  it('oculta códigos de tiempo LRC al inicio de cada línea', () => {
    expect(stripLyricMarkers('[00:12.00]Primera\r\n[00:15.50]Segunda')).toBe(
      'Primera\nSegunda'
    );
  });

  it('oculta marcas repetidas e inline sin borrar la letra', () => {
    expect(
      stripLyricMarkers('[00:01][00:02]Hola <00:03.20>mundo')
    ).toBe('Hola mundo');
  });

  it('oculta cabeceras LRC y etiquetas de sección entre corchetes', () => {
    expect(
      stripLyricMarkers(
        '[ar:Artista]\n[ti:Título]\n[Estribillo]\nLetra\n[Verso 2]\nOtra'
      )
    ).toBe('Letra\n\nOtra');
  });

  it('oculta etiquetas de sección con prefijo como v1: o Coro:', () => {
    expect(
      stripLyricMarkers('v1: Primera línea\nCoro: Estribillo\nv2: Segunda')
    ).toBe('Primera línea\nEstribillo\nSegunda');
  });

  it('no toca la letra cuando no hay marcas', () => {
    expect(stripLyricMarkers('Verso uno\n\nVerso dos')).toBe(
      'Verso uno\n\nVerso dos'
    );
  });
});

describe('activeLyricIndex', () => {
  it('muestra la primera línea con posición inicial o duración inválida', () => {
    expect(activeLyricIndex(0, 200, 4)).toBe(0);
    expect(activeLyricIndex(10, 0, 4)).toBe(0);
    expect(activeLyricIndex(Number.NaN, 200, 4)).toBe(0);
  });

  it('avanza una línea por cada tramo de duración', () => {
    expect(activeLyricIndex(49, 200, 4)).toBe(0);
    expect(activeLyricIndex(50, 200, 4)).toBe(1);
    expect(activeLyricIndex(100, 200, 4)).toBe(2);
    expect(activeLyricIndex(150, 200, 4)).toBe(3);
  });

  it('se queda en la última línea aunque la posición se pase de la duración', () => {
    expect(activeLyricIndex(500, 200, 4)).toBe(3);
    expect(activeLyricIndex(-5, 200, 4)).toBe(0);
  });

  it('reparte más tiempo a frases largas que a frases cortas', () => {
    const lines = ['Sí', 'Esta frase es mucho más larga y necesita más tiempo'];
    // La frase corta tiene un mínimo legible, pero la larga debe ocupar la mayor
    // parte del tiempo total y quedarse como última hasta el final.
    expect(activeLyricIndex(2, 200, lines)).toBe(0);
    expect(activeLyricIndex(40, 200, lines)).toBe(1);
    expect(activeLyricIndex(199, 200, lines)).toBe(1);
  });

  it('usa un mínimo por línea para evitar cambios demasiado rápidos', () => {
    const lines = ['a', 'b', 'c', 'd'];
    expect(activeLyricIndex(0.3, 8, lines)).toBe(0);
  });

  it('anticipa un poco el cambio para compensar el tick del reproductor', () => {
    const lines = ['Primera', 'Segunda'];
    // Sin lead, 49.8/100 seguiría en la primera con reparto uniforme.
    expect(activeLyricIndex(49.8, 100, lines)).toBe(1);
  });
});

describe('lyricWindow', () => {
  const lyrics = 'Uno\nDos\nTres\nCuatro';

  it('muestra la activa y la siguiente al inicio', () => {
    expect(lyricWindow(lyrics, 0, 200)).toEqual({
      activeIndex: 0,
      lines: [
        { text: 'Uno', active: true },
        { text: 'Dos', active: false },
      ],
    });
  });

  it('muestra la anterior y la activa al final', () => {
    expect(lyricWindow(lyrics, 200, 200)).toEqual({
      activeIndex: 3,
      lines: [
        { text: 'Tres', active: false },
        { text: 'Cuatro', active: true },
      ],
    });
  });

  it('respeta ventanas de una sola línea en pantallas compactas', () => {
    expect(lyricWindow(lyrics, 75, 200, 1)).toEqual({
      activeIndex: 1,
      lines: [{ text: 'Dos', active: true }],
    });
  });

  it('no inventa líneas cuando la letra es corta', () => {
    expect(lyricWindow('Única', 10, 100)).toEqual({
      activeIndex: 0,
      lines: [{ text: 'Única', active: true }],
    });
  });

  it('devuelve una ventana vacía si no hay letra', () => {
    expect(lyricWindow(null, 10, 100)).toEqual({
      activeIndex: 0,
      lines: [],
    });
  });
});

describe('activeLyricLine', () => {
  const lyrics = 'Uno\nDos\nTres';

  it('devuelve solo la frase activa', () => {
    expect(activeLyricLine(lyrics, 0, 300)).toEqual({ text: 'Uno', active: true });
    expect(activeLyricLine(lyrics, 100, 300)).toEqual({
      text: 'Dos',
      active: true,
    });
    expect(activeLyricLine(lyrics, 299, 300)).toEqual({
      text: 'Tres',
      active: true,
    });
  });

  it('cambia de frase al terminar el tramo anterior', () => {
    expect(activeLyricLine(lyrics, 99, 300)?.text).toBe('Uno');
    expect(activeLyricLine(lyrics, 100, 300)?.text).toBe('Dos');
  });

  it('no se queda pegada al pasar el límite por el lead de sincronización', () => {
    expect(activeLyricLine(lyrics, 100.1, 300)?.text).toBe('Dos');
  });

  it('devuelve null cuando no hay letra', () => {
    expect(activeLyricLine(null, 10, 100)).toBeNull();
  });
});
