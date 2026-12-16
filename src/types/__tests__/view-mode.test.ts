import {
  DEFAULT_VIEW_MODES,
  isIconGrid,
  normalizeViewMode,
  VIEW_MODE_COLUMNS,
  VIEW_MODES,
} from '@/types/view-mode';

describe('normalizeViewMode', () => {
  it('respeta los valores actuales', () => {
    for (const mode of VIEW_MODES) {
      expect(normalizeViewMode(mode)).toBe(mode);
    }
  });

  // Los modos antiguos/eliminados deben mapear a un modo válido.
  it('normaliza modos eliminados/antiguos a un modo válido', () => {
    expect(normalizeViewMode('icons')).toBe('compact');
    expect(normalizeViewMode('largeIcons')).toBe('smallIcons');
    expect(normalizeViewMode('blocks')).toBe('smallIcons');
    expect(normalizeViewMode('mediumIcons')).toBe('smallIcons');
  });

  it('descarta valores desconocidos', () => {
    expect(normalizeViewMode('carrusel')).toBeUndefined();
    expect(normalizeViewMode(null)).toBeUndefined();
  });

  it('asigna a cada estilo sus columnas', () => {
    expect(VIEW_MODE_COLUMNS).toEqual({
      list: 1,
      cards: 2,
      smallIcons: 3,
      compact: 4,
      denseIcons: 5,
      microIcons: 6,
    });
  });

  it('usa tarjetas solo por debajo de 3 columnas', () => {
    expect(isIconGrid('list')).toBe(false);
    expect(isIconGrid('cards')).toBe(false);
    expect(isIconGrid('smallIcons')).toBe(true);
    expect(isIconGrid('compact')).toBe(true);
    expect(isIconGrid('denseIcons')).toBe(true);
    expect(isIconGrid('microIcons')).toBe(true);
  });

  it('usa defaults válidos por pestaña', () => {
    expect(DEFAULT_VIEW_MODES.albums).toBe('smallIcons');
    expect(DEFAULT_VIEW_MODES.songs).toBe('list');
  });
});
