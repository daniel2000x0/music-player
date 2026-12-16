import { MaxContentWidth, Spacing } from '@/constants/theme';
import { VIEW_MODES } from '@/types/view-mode';
import { getGridMetrics } from '@/utils/grid-layout';

// `constants/theme` importa el CSS global, que transforma Metro pero no Jest.
jest.mock('@/global.css', () => ({}));

describe('getGridMetrics', () => {
  it.each([
    ['list', 1, false, 'block'],
    ['cards', 2, true, 'block'],
    ['smallIcons', 3, true, 'icon'],
    ['compact', 4, true, 'icon'],
    ['denseIcons', 5, true, 'icon'],
    ['microIcons', 6, true, 'icon'],
  ] as const)('%s usa %i columnas', (mode, columns, isGrid, variant) => {
    const metrics = getGridMetrics(mode, 390);

    expect(metrics.columns).toBe(columns);
    expect(metrics.isGrid).toBe(isGrid);
    expect(metrics.variant).toBe(variant);
  });

  // Regresión del "sobran píxeles de un lado a otro": el ancho de celda se
  // redondea hacia abajo y el resto se reparte entre ambos lados.
  it('reparte el residuo con una diferencia máxima de 1 px', () => {
    const widths = [320, 360, 375, 390, 414, 768, 900, 1200];

    for (const width of widths) {
      for (const mode of VIEW_MODES) {
        const metrics = getGridMetrics(mode, width);
        const frame = Math.min(width, MaxContentWidth);
        const used =
          metrics.columns * metrics.tileWidth + metrics.gap * (metrics.columns - 1);

        expect(metrics.paddingLeft).toBeGreaterThanOrEqual(Spacing.xl);
        expect(metrics.paddingRight).toBeGreaterThanOrEqual(Spacing.xl);
        expect(Math.abs(metrics.paddingLeft - metrics.paddingRight)).toBeLessThanOrEqual(1);
        expect(metrics.paddingLeft + used + metrics.paddingRight).toBe(frame);
      }
    }
  });

  it('mantiene 3 columnas a 320 dp reduciendo el hueco', () => {
    const metrics = getGridMetrics('smallIcons', 320);

    expect(metrics.columns).toBe(3);
    expect(metrics.gap).toBe(Spacing.sm);
    expect(metrics.paddingLeft + metrics.columns * metrics.tileWidth + metrics.gap * 2 + metrics.paddingRight).toBe(320);
  });

  it('añade columnas al crecer el ancho en lugar de estirar las celdas', () => {
    const phone = getGridMetrics('smallIcons', 393);
    const largePhone = getGridMetrics('smallIcons', 480);
    const tablet = getGridMetrics('smallIcons', 800);

    expect(phone.columns).toBe(3);
    expect(largePhone.columns).toBe(4);
    expect(tablet.columns).toBe(6);
    // La celda crece algo, pero nunca hasta volverse una portada gigante.
    expect(tablet.tileWidth).toBeLessThanOrEqual(160);
  });

  it('mantiene las tarjetas en dos columnas con celdas anchas', () => {
    const phone = getGridMetrics('cards', 390);
    const narrow = getGridMetrics('cards', 320);

    expect(phone.columns).toBe(2);
    expect(phone.variant).toBe('block');
    expect(phone.tileWidth).toBeGreaterThan(120);
    expect(narrow.columns).toBe(2);
  });

  it('densa la rejilla a cinco columnas sin bajar del tamaño táctil', () => {
    const narrow = getGridMetrics('denseIcons', 320);
    const phone = getGridMetrics('denseIcons', 390);
    const tablet = getGridMetrics('denseIcons', 800);

    expect(narrow.columns).toBe(5);
    expect(narrow.tileWidth).toBeGreaterThanOrEqual(48);
    expect(phone.columns).toBe(5);
    expect(tablet.columns).toBe(9);
  });

  it('densifica la cuadrícula compacta en tablets sin pasar del máximo', () => {
    const phone = getGridMetrics('compact', 393);
    const tablet = getGridMetrics('compact', 800);

    expect(phone.columns).toBe(4);
    expect(tablet.columns).toBe(7);
    // Una celda nunca queda desproporcionada aunque sobre mucho ancho.
    expect(tablet.tileWidth).toBeLessThanOrEqual(160);
  });

  it('respeta el ancho máximo de contenido en pantallas anchas', () => {
    const metrics = getGridMetrics('list', 1200);

    expect(metrics.tileWidth).toBe(MaxContentWidth - Spacing.xl * 2);
  });

  it('permite rejillas de audiolibros con celdas más anchas', () => {
    const catalog = getGridMetrics('compact', 390, {
      minColumns: 3,
      maxColumns: 5,
      targetTile: 120,
      maxTile: 180,
    });
    const collection = getGridMetrics('smallIcons', 390, {
      minColumns: 2,
      maxColumns: 4,
      targetTile: 190,
      maxTile: 230,
    });

    expect(catalog.columns).toBe(3);
    expect(collection.columns).toBe(2);
    expect(collection.tileWidth).toBeGreaterThan(catalog.tileWidth);
  });
});
